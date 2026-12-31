import { createHash, randomBytes, randomInt } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMsg, Color, GameResult, Player, Seek, ServerMsg, TimeControl } from '../src/shared/protocol.ts';
import { eloDelta, Game, other, type GameHost } from './game.ts';
import { Bucket, clientIp } from './net.ts';
import { staticHandler } from './static.ts';
import { errorText, HISTORY_LIMIT, toHistory, Writer, type Store, type StoredPlayer } from './store.ts';
import { realTime, type Time } from './time.ts';
import { cleanName, cleanText, parseMessage } from './validate.ts';

export interface Options {
  store: Store;
  dist: string;
  time?: Time;
  /** Fixed lag compensation in ms, instead of measuring it. For tests. */
  lag?: number;
  pingMs?: number;
  /** Message rate limits: burst size and refill per second. */
  rate?: { size: number; perSec: number };
  connsPerIp?: number;
  /** Serve pages but refuse players until start() is called. */
  standby?: boolean;
  /** Runs when a player is refused for that reason. */
  onKnock?: () => void;
}

const MAX_LAG = 250, LOBBY_MS = 500, INVITE_MS = 30 * 60_000, SEARCH_MS = 60_000, REMATCH_MS = 15_000, KEEP_GAME_MS = 10 * 60_000, KEEP_USER_MS = 3_600_000;
const NEW_RATING = { rating: 1200, ratedGames: 0 };
const MAX_CONNS = 5000, MAX_BUFFERED = 1_000_000, MAX_OPEN_GAMES = 8;

const ERRORS: Record<string, string> = {
  'bad-message': 'That message was not understood.',
  'hello-first': 'Say hello first.',
  'rate-limit': 'Slow down a little.',
  'unavailable': 'The server is having trouble. Reconnecting.',
  'internal': 'Something went wrong.',
  'bad-name': 'Names need 2 to 20 letters or numbers.',
  'busy': 'Finish your current game first.',
  'seek-gone': 'That challenge is no longer open.',
  'own-seek': 'That is your own challenge. Send the link to a friend.',
  'no-game': 'Game not found.',
  'not-player': 'You are watching this game.',
  'not-open': 'Open the game first.',
  'game-over': 'The game is over.',
  'stale-move': 'The position changed before that move arrived.',
  'not-your-turn': 'It is not your turn.',
  'illegal-move': 'That move is not legal.',
  'too-late': 'It is too late to abort. You can resign.',
  'too-early': 'You cannot do that yet.',
  'rated-game': 'Takebacks are only for casual games.',
  'no-offer': 'That offer is no longer there.',
  'offer-limit': 'You already offered a draw this move.',
  'opponent-gone': 'Your opponent has left.',
};

interface User extends StoredPlayer { conns: Set<Conn>; game: string | null; seek: string | null; seenAt: number }
interface Conn {
  ws: WebSocket; ip: string | null; user: User | null; greeting: boolean; backlog: ClientMsg[]; rooms: Set<Room>;
  lag: number | null; pingAt: number | null; missed: number; rounds: number;
  rate: Bucket; heavy: Bucket; chat: Bucket; warnedAt: number; dropped: number;
}
interface Room { game: Game; conns: Set<Conn>; cancelTimer: (() => void) | null; presenceDue: boolean }
interface OpenSeek { id: string; owner: User; tc: TimeControl; rated: boolean; color: Color | 'random'; private: boolean; cancelExpiry: (() => void) | null }

const publicPlayer = (u: Player): Player => ({ id: u.id, name: u.name, rating: u.rating });
const newId = (bytes: number) => randomBytes(bytes).toString('base64url');
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const pick = (list: string) => { const all = list.split(' '); return all[randomInt(all.length)]!; };
const guestName = () =>
  `${pick('Bold Sly Royal Swift Iron Lucky Mystic Silent Grand Fierce Cosmic Velvet Golden Clever Stormy Daring')} ${
    pick('Knight Rook Bishop Gambit Castle Pawn Queen King Dragon Falcon Wizard Tactic Zugzwang Comet')} ${randomInt(10, 1000)}`;

export async function createApp(opts: Options) {
  const { store } = opts, time = opts.time ?? realTime, rate = opts.rate ?? { size: 60, perSec: 20 };
  const writer = new Writer(time);
  const conns = new Set<Conn>(), lobby = new Set<Conn>();
  const usersById = new Map<string, User>(), usersByHash = new Map<string, User>();
  const rooms = new Map<string, Room>(), seeks = new Map<string, OpenSeek>();
  const perIp = new Map<string, number>(), guestsPerIp = new Map<string, Bucket>();
  let closing = false;

  // --- sending ---

  const raw = (c: Conn, text: string) => {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (c.ws.bufferedAmount > MAX_BUFFERED) c.ws.terminate();
    else c.ws.send(text);
  };
  const send = (c: Conn, msg: ServerMsg) => raw(c, JSON.stringify(msg));
  const sendAll = (to: Iterable<Conn>, msg: ServerMsg) => { const text = JSON.stringify(msg); for (const c of to) raw(c, text); };
  const fail = (c: Conn, code: string) => send(c, { t: 'error', code, message: ERRORS[code] ?? ERRORS.internal! });
  const watchers = (r: Room) => { let n = 0; for (const c of r.conns) if (!r.game.colorOf(c.user!.id)) n++; return n; };
  const sendGame = (c: Conn, r: Room) =>
    send(c, { t: 'game', game: r.game.snapshot(r.game.colorOf(c.user!.id), watchers(r), time.now()) });
  const presence = (r: Room) => {
    const { game } = r;
    sendAll(r.conns, { t: 'presence', gameId: game.id, online: { w: game.isOnline('w'), b: game.isOnline('b') }, watchers: watchers(r) });
  };
  const presenceSoon = (r: Room) => {
    if (r.presenceDue) return;
    r.presenceDue = true;
    time.after(LOBBY_MS, () => { r.presenceDue = false; presence(r); });
  };

  // --- lobby ---

  let lobbyTimer = false, lobbySentAt = -Infinity, lobbyText = '';
  const seekView = (s: OpenSeek): Seek => ({ id: s.id, by: publicPlayer(s.owner), tc: s.tc, rated: s.rated, color: s.color });
  const lobbyState = () => {
    const live = [...rooms.values()].filter((r) => !r.game.result);
    const strength = (r: Room) => r.game.white.rating + r.game.black.rating;
    const games = live.sort((a, b) => strength(b) - strength(a)).slice(0, 50).map((r) => {
      const { id, white, black, tc, rated, ply, chess } = r.game;
      return { id, white, black, tc, rated, ply, fen: chess.fen(), watchers: watchers(r) };
    });
    let online = 0;
    for (const u of usersById.values()) if (u.conns.size) online++;
    return JSON.stringify({ t: 'lobby', seeks: [...seeks.values()].filter((s) => !s.private && s.owner.conns.size).slice(-100).map(seekView), games, online } satisfies ServerMsg);
  };
  const lobbyChanged = () => {
    if (lobbyTimer || closing) return;
    lobbyTimer = true;
    time.after(Math.max(0, lobbySentAt + LOBBY_MS - time.now()), () => {
      lobbyTimer = false;
      if (!lobby.size) return;
      const text = lobbyState();
      if (text === lobbyText) return;
      lobbyText = text;
      lobbySentAt = time.now();
      for (const c of lobby) raw(c, text);
    });
  };

  // --- games ---

  const host: GameHost = {
    send: (g, msg) => sendAll(rooms.get(g.id)?.conns ?? [], msg),
    resync(g, only) {
      const r = rooms.get(g.id);
      if (r) for (const c of r.conns) if (!only || g.colorOf(c.user!.id) === only) sendGame(c, r);
    },
    lag(g, color) {
      const u = usersById.get(color === 'w' ? g.white.id : g.black.id);
      if (!u?.conns.size) return 0;
      return Math.min(MAX_LAG, opts.lag ?? Math.max(...[...u.conns].map((c) => c.lag ?? 0)));
    },
    rate(g, winner) {
      const w = usersById.get(g.white.id), b = usersById.get(g.black.id);
      if (!w || !b) return undefined;
      const score = winner === 'w' ? 1 : winner === 'b' ? 0 : 0.5;
      const delta: NonNullable<GameResult['ratingDelta']> = {
        w: Math.max(100 - w.rating, eloDelta(w.rating, b.rating, score, w.ratedGames)),
        b: Math.max(100 - b.rating, eloDelta(b.rating, w.rating, 1 - score, b.ratedGames)),
      };
      for (const [u, d] of [[w, delta.w], [b, delta.b]] as const) {
        u.rating += d;
        u.ratedGames++;
        sendAll(u.conns, { t: 'me', me: publicPlayer(u) });
      }
      return delta;
    },
  };

  const addRoom = (game: Game): Room => {
    const r: Room = { game, conns: new Set(), cancelTimer: null, presenceDue: false };
    rooms.set(game.id, r);
    return r;
  };

  /** Runs after anything that may have changed a game: saves it and sets the next deadline. */
  function settle(r: Room) {
    const { game } = r;
    if (game.dirty) {
      game.dirty = false;
      const stored = game.toStored(time.now());
      const players = [game.white, game.black].map((p) => usersById.get(p.id));
      writer.put(`game:${game.id}`, async () => {
        // Rating changes are added to existing rows, so after an outage the rows must come first.
        if (stored.result?.ratingDelta) for (const u of players) if (u) await savePerson(u);
        await store.saveGame(stored);
      });
      lobbyChanged();
    }
    r.cancelTimer?.();
    r.cancelTimer = null;
    if (game.result) {
      for (const p of [game.white, game.black]) {
        const u = usersById.get(p.id);
        if (u?.game === game.id) u.game = null;
      }
      return;
    }
    const at = game.nextDeadline();
    if (at !== null) r.cancelTimer = time.after(Math.max(0, at - time.now()), () => { game.tick(time.now()); settle(r); });
  }

  function startGame(w: User, b: User, tc: TimeControl, rated: boolean, id = newId(8), invite = false) {
    dropSeek(w, false);
    dropSeek(b, false);
    const now = time.now();
    const game = new Game(host, now, { id, white: publicPlayer(w), black: publicPlayer(b), tc, rated, startedAt: now },
      { w: w.conns.size > 0, b: b.conns.size > 0 }, invite);
    const r = addRoom(game);
    w.game = b.game = game.id;
    settle(r);
    for (const u of [w, b]) sendAll(u.conns, { t: 'start', gameId: game.id });
    return game;
  }

  // --- seeks ---

  function dropSeek(u: User, tell: boolean) {
    const s = u.seek && seeks.get(u.seek);
    if (!s) return;
    s.cancelExpiry?.();
    seeks.delete(s.id);
    if (s.private) writer.put(`seek:${s.id}`, () => store.dropInvite(s.id));
    u.seek = null;
    if (tell) sendAll(u.conns, { t: 'unseeked', id: s.id });
    lobbyChanged();
  }
  function addSeek(owner: User, tc: TimeControl, rated: boolean, color: Color | 'random', isPrivate: boolean) {
    dropSeek(owner, false);
    const s: OpenSeek = { id: newId(isPrivate ? 12 : 8), owner, tc, rated, color, private: isPrivate, cancelExpiry: null };
    seeks.set(s.id, s);
    if (isPrivate) writer.put(`seek:${s.id}`, () => store.saveInvite({ id: s.id, owner: owner.id, tc, rated, color }));
    owner.seek = s.id;
    sendAll(owner.conns, { t: 'seeking', seek: seekView(s), private: isPrivate });
    lobbyChanged();
  }
  /** The open challenge that suits `u` best. Those whose owner is cut off are paused. */
  function findSeek(u: User, tc: TimeControl, rated: boolean): OpenSeek | undefined {
    const gap = (s: OpenSeek) => Math.abs(s.owner.rating - u.rating);
    return [...seeks.values()].filter((s) => !s.private && s.owner !== u && s.owner.conns.size && s.tc.base === tc.base && s.tc.inc === tc.inc && s.rated === rated)
      .sort((a, b) => gap(a) - gap(b))[0]; // stable, so the longest wait wins ties
  }
  function takeSeek(s: OpenSeek, joiner: User) {
    const ownerColor = s.color === 'random' ? (randomInt(2) ? 'w' : 'b') : s.color;
    const [w, b] = ownerColor === 'w' ? [s.owner, joiner] : [joiner, s.owner];
    startGame(w, b, s.tc, s.rated, s.id, s.private); // the same id, so a second tap or an old link finds the game
  }

  // --- people ---

  /** Rows start at the starting rating, whatever has been played since: saveGame adds the changes. */
  const savePerson = (u: User) => store.savePlayer({ id: u.id, hash: u.hash, name: u.name, ...NEW_RATING });

  function addUser(p: StoredPlayer): User {
    const known = usersById.get(p.id);
    if (known) return known;
    const u: User = { ...p, conns: new Set(), game: null, seek: null, seenAt: time.now() };
    usersById.set(u.id, u);
    usersByHash.set(u.hash, u);
    return u;
  }

  function setPresence(u: User) {
    for (const r of rooms.values()) {
      const color = r.game.colorOf(u.id);
      if (!color || r.game.isOnline(color) === u.conns.size > 0) continue;
      r.game.setOnline(color, u.conns.size > 0, time.now());
      settle(r);
      presence(r);
    }
  }

  async function hello(c: Conn, given?: string) {
    let token = given && /^[\w-]{43}$/.test(given) ? given : null, user: User | null = null;
    if (token) {
      const hash = hashOf(token);
      user = usersByHash.get(hash) ?? null;
      if (!user) {
        let row: StoredPlayer | null;
        // Never fall back to a new guest here: the browser would overwrite its real identity.
        try { row = await store.player({ hash }); } catch (e) {
          console.error('player lookup failed:', errorText(e));
          fail(c, 'unavailable');
          c.ws.close(1013);
          return;
        }
        if (row) user = addUser(row);
      }
    }
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (!user) {
      if (c.ip) {
        let bucket = guestsPerIp.get(c.ip);
        if (!bucket) guestsPerIp.set(c.ip, bucket = new Bucket(time, 100, 0.5));
        if (!bucket.take()) { fail(c, 'rate-limit'); c.ws.close(1013); return; }
      }
      token = newId(32);
      const fresh = user = addUser({ id: newId(9), hash: hashOf(token), name: guestName(), ...NEW_RATING });
      writer.put(`player:${fresh.id}`, () => savePerson(fresh));
    }
    c.user = user;
    user.conns.add(c);
    user.seenAt = time.now();
    send(c, { t: 'welcome', token: token!, me: publicPlayer(user), now: time.now(), ...(user.game && { activeGame: user.game }) });
    const s = user.seek && seeks.get(user.seek);
    if (s) {
      // Somebody may have started the same search meanwhile. Wait a moment: a cancel pressed while cut off comes first.
      if (s.cancelExpiry && !s.private && s.color === 'random') time.after(1000, () => {
        const best = seeks.get(s.id) === s && user.conns.size && findSeek(user, s.tc, s.rated);
        if (best) takeSeek(best, user);
      });
      s.cancelExpiry?.();
      s.cancelExpiry = null;
      send(c, { t: 'seeking', seek: seekView(s), private: s.private });
    }
    setPresence(user);
    lobbyChanged();
  }

  function disconnected(c: Conn) {
    conns.delete(c);
    lobby.delete(c);
    if (c.ip) {
      const n = perIp.get(c.ip)! - 1;
      if (n) perIp.set(c.ip, n); else perIp.delete(c.ip);
    }
    const u = c.user;
    if (!u || closing) return;
    u.conns.delete(c);
    u.seenAt = time.now();
    for (const r of c.rooms) {
      r.conns.delete(c);
      presenceSoon(r);
      const color = r.game.colorOf(u.id);
      if (color && r.game.result) time.after(REMATCH_MS, () => endRematch(r, color));
    }
    if (u.conns.size) return;
    const s = u.seek && seeks.get(u.seek);
    if (s) s.cancelExpiry = time.after(s.private ? INVITE_MS : SEARCH_MS, () => dropSeek(u, true));
    setPresence(u);
    lobbyChanged();
  }

  // --- messages ---

  async function openGame(c: Conn, id: string) {
    let r = rooms.get(id);
    if (!r) {
      const stored = await store.game(id);
      r = rooms.get(id);
      if (!r && stored?.result) {
        r = addRoom(Game.restore(host, time.now(), stored));
        for (const p of [stored.white, stored.black]) if (usersById.get(p.id)?.conns.size) r.game.setOnline(r.game.colorOf(p.id)!, true, time.now());
      }
      if (!r) return fail(c, 'no-game');
      if (!conns.has(c)) return;
    }
    r.game.tick(time.now());
    settle(r);
    const isNew = !r.conns.has(c);
    r.conns.add(c);
    c.rooms.add(r);
    if (c.rooms.size > MAX_OPEN_GAMES) leave(c, [...c.rooms][0]!);
    sendGame(c, r);
    if (isNew && !r.game.colorOf(c.user!.id)) { presenceSoon(r); lobbyChanged(); }
  }

  function leave(c: Conn, r: Room) {
    if (!r.conns.delete(c)) return;
    c.rooms.delete(r);
    const color = r.game.colorOf(c.user!.id);
    if (color) endRematch(r, color); else { presenceSoon(r); lobbyChanged(); }
  }
  const atBoard = (r: Room, color: Color) => [...r.conns].some((c) => r.game.colorOf(c.user!.id) === color);
  /** Withdraws a rematch offer if this side is no longer there to make or answer it. */
  function endRematch(r: Room, color: Color) {
    const { game } = r;
    if (closing || !game.offers.rematch || atBoard(r, color)) return;
    if (game.offers.rematch !== color) for (const x of r.conns) if (game.colorOf(x.user!.id)) fail(x, 'opponent-gone');
    game.offers = {};
    sendAll(r.conns, { t: 'offers', gameId: game.id, offers: {} });
  }

  async function history(c: Conn, u: User) {
    const saved = await store.history(u.id), ids = new Set(saved.map((g) => g.id));
    // Games that just ended may still be on their way to the database.
    const recent = [...rooms.values()].filter((r) => r.game.result && r.game.colorOf(u.id) && !ids.has(r.game.id)).map((r) => r.game.toStored(time.now()));
    const items = [...recent, ...saved].sort((a, b) => b.endedAt! - a.endedAt!).slice(0, HISTORY_LIMIT).map(toHistory);
    send(c, { t: 'history', items });
  }

  function rematch(c: Conn, r: Room, color: Color) {
    const { game } = r, w = usersById.get(game.white.id), b = usersById.get(game.black.id);
    if (!w || !b || !(color === 'w' ? b : w).conns.size) return fail(c, 'opponent-gone');
    if (w.game || b.game) return fail(c, 'busy');
    game.offers = {};
    sendAll(r.conns, { t: 'offers', gameId: game.id, offers: {} });
    game.rematchId = startGame(b, w, game.tc, game.rated).id;
  }

  function inGame(c: Conn, u: User, m: Extract<ClientMsg, { gameId: string }>) {
    const r = rooms.get(m.gameId), now = time.now();
    if (!r) return fail(c, 'no-game');
    if (m.t === 'leave') return leave(c, r);
    if (m.t === 'chat') {
      const text = cleanText(m.text);
      if (!c.rooms.has(r)) return fail(c, 'not-open');
      if (!text) return;
      if (!c.chat.take()) return fail(c, 'rate-limit');
      const line = { from: u.id, name: u.name, text, at: now };
      r.game.chat.push(line);
      if (r.game.chat.length > 50) r.game.chat.shift();
      return sendAll(r.conns, { t: 'chat', gameId: r.game.id, line });
    }
    const { game } = r, color = game.colorOf(u.id);
    if (!color) { fail(c, 'not-player'); if (c.rooms.has(r)) sendGame(c, r); return; }
    let err: string | null = null;
    switch (m.t) {
      case 'move': err = game.move(color, m.ply, m, now); break;
      case 'premoves': err = game.setPremoves(color, m.ply, m.moves, now); break;
      case 'resign': err = game.resign(color, now); break;
      case 'abort': err = game.abort(now); break;
      case 'offer':
        if (m.kind === 'rematch' && game.rematchId) return send(c, { t: 'start', gameId: game.rematchId });
        // Only the finished board shows a rematch offer, so nobody would ever see this one.
        if (m.kind === 'rematch' && m.action === 'offer' && game.result && !game.offers.rematch && !atBoard(r, other(color))) return fail(c, 'opponent-gone');
        err = game.offer(color, m.kind, m.action, now);
        if (err === 'rematch') { rematch(c, r, color); err = null; }
    }
    settle(r);
    if (err) fail(c, err);
    if (err && (m.t === 'move' || m.t === 'premoves')) sendGame(c, r);
    else if (m.t === 'premoves') for (const o of u.conns) if (o !== c && r.conns.has(o)) sendGame(o, r); // other tabs
  }

  async function handle(c: Conn, m: ClientMsg): Promise<void> {
    if (m.t === 'ping') return send(c, { t: 'pong', c: m.c, now: time.now() });
    if (m.t === 'hello') {
      if (c.user) return fail(c, 'bad-message');
      c.greeting = true;
      await hello(c, m.token);
      c.greeting = false;
      for (const later of c.backlog.splice(0)) if (c.user) dispatch(c, later);
      return;
    }
    const u = c.user;
    if (!u) return fail(c, 'hello-first');
    if (['open', 'history', 'rename', 'quick', 'seek', 'join'].includes(m.t) && !c.heavy.take()) return fail(c, 'rate-limit');
    switch (m.t) {
      case 'rename': {
        const name = cleanName(m.name);
        if (!name) return fail(c, 'bad-name');
        u.name = name;
        writer.put(`player:${u.id}`, () => savePerson(u));
        sendAll(u.conns, { t: 'me', me: publicPlayer(u) });
        return lobbyChanged();
      }
      case 'lobby':
        if (m.on) { lobby.add(c); lobbyText = ''; raw(c, lobbyState()); } else lobby.delete(c);
        return;
      case 'quick': {
        if (u.game) return fail(c, 'busy');
        const best = findSeek(u, m.tc, m.rated);
        return best ? takeSeek(best, u) : addSeek(u, m.tc, m.rated, 'random', false);
      }
      case 'seek': return u.game ? fail(c, 'busy') : addSeek(u, m.tc, m.rated, m.color, m.private);
      case 'unseek': return u.seek && (!m.id || m.id === u.seek) ? dropSeek(u, true) : send(c, { t: 'unseeked', id: m.id }); // always answered: the client repeats it until then
      case 'join': {
        const s = seeks.get(m.id);
        if (rooms.get(m.id)?.game.colorOf(u.id)) return send(c, { t: 'start', gameId: m.id });
        if (!s || (!s.private && !s.owner.conns.size)) return fail(c, 'seek-gone');
        if (s.owner === u) return fail(c, 'own-seek');
        return u.game ? fail(c, 'busy') : takeSeek(s, u);
      }
      case 'history': return history(c, u);
      case 'open': return openGame(c, m.gameId);
      default: return inGame(c, u, m);
    }
  }

  function dispatch(c: Conn, m: ClientMsg) {
    handle(c, m).catch((e) => {
      console.error(`${m.t} failed:`, errorText(e));
      c.greeting = false;
      fail(c, 'internal');
    });
  }

  function received(c: Conn, data: unknown, binary: boolean) {
    if (closing) return;
    if (!c.rate.take()) {
      if (++c.dropped > 500) c.ws.close(1008);
      else if (time.now() - c.warnedAt >= 1000 || c.dropped === 1) { c.warnedAt = time.now(); fail(c, 'rate-limit'); }
      return;
    }
    const m = binary ? null : parseMessage(String(data));
    if (!m) return fail(c, 'bad-message');
    if (!c.greeting || m.t === 'ping') return dispatch(c, m);
    if (m.t !== 'hello' && c.backlog.length < 20) c.backlog.push(m);
  }

  // --- sockets ---

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  wss.on('connection', (ws: WebSocket, _req: IncomingMessage, ip: string | null) => {
    const c: Conn = {
      ws, ip, user: null, greeting: false, backlog: [], rooms: new Set(), lag: null, pingAt: null, missed: 0, rounds: 0,
      rate: new Bucket(time, rate.size, rate.perSec), heavy: new Bucket(time, rate.size / 2, rate.perSec / 10), chat: new Bucket(time, 6, 0.5),
      warnedAt: 0, dropped: 0,
    };
    conns.add(c);
    if (ip) perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    ws.on('error', () => {}); // a close event always follows
    ws.on('close', () => disconnected(c));
    ws.on('message', (data, binary) => received(c, data, binary));
    ws.on('pong', () => {
      if (c.pingAt === null) return;
      const rtt = performance.now() - c.pingAt;
      c.lag = Math.round(c.lag === null ? rtt : c.lag * 0.7 + rtt * 0.3);
      c.pingAt = null;
      c.missed = 0;
    });
    ping(c);
  });
  const ping = (c: Conn) => { c.pingAt = performance.now(); c.ws.ping(); };

  // Heartbeats use real time on purpose: they measure the network, not the game.
  const heartbeat = setInterval(() => {
    for (const c of conns) {
      if (!c.user && ++c.rounds > 2) c.ws.terminate();
      else if (c.pingAt === null) ping(c);
      else if (++c.missed >= 2) c.ws.terminate();
    }
  }, opts.pingMs ?? 8000);

  const serve = staticHandler(opts.dist);
  const http = createServer((req, res) => {
    if (req.url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('ok'); return; }
    serve(req, res).catch((e) => {
      console.error('static failed:', errorText(e));
      if (res.headersSent) res.destroy(); else res.writeHead(500).end();
    });
  });
  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refuse = (status: string) => { socket.on('error', () => {}); socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    if (req.url?.split('?')[0] !== '/ws') return refuse('404 Not Found');
    // Origin is not checked: the host's proxy hides our public address, and the guest token is no cookie, so other sites cannot use it.
    const ip = clientIp(req);
    if (!started) opts.onKnock?.();
    if (!started || closing || conns.size >= MAX_CONNS) return refuse('503 Service Unavailable');
    if (ip && (perIp.get(ip) ?? 0) >= (opts.connsPerIp ?? 200)) return refuse('429 Too Many Requests');
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, ip));
  });

  // --- housekeeping ---

  let cancelSweep = () => {};
  const sweep = () => {
    const now = time.now();
    for (const [id, r] of rooms) if (r.game.result && !r.conns.size && now - r.game.endedAt > KEEP_GAME_MS) rooms.delete(id);
    for (const [ip, b] of guestsPerIp) if (b.full) guestsPerIp.delete(ip);
    // Memory is ahead of the database while writes are pending, so nobody is forgotten until it catches up.
    if (writer.idle) for (const u of usersById.values()) {
      if (u.conns.size || u.game || u.seek || now - u.seenAt < KEEP_USER_MS) continue;
      usersById.delete(u.id);
      usersByHash.delete(u.hash);
    }
    cancelSweep = time.after(60_000, sweep);
  };

  /** Loads the unfinished games and lets players in. Only one server may do this at a time: see turn.ts. */
  let started = false;
  const start = async () => {
    for (const g of await store.liveGames()) {
      try {
        const people = await Promise.all([g.white.id, g.black.id].map((id) => store.player({ id })));
        const users = people.filter((p) => p !== null).map(addUser);
        const r = addRoom(Game.restore(host, time.now(), g));
        for (const u of users) u.game = g.id;
        settle(r);
      } catch (e) {
        rooms.delete(g.id);
        console.error(`could not restore game ${g.id}:`, errorText(e));
      }
    }
    for (const i of await store.invites()) {
      const row = await store.player({ id: i.owner }), owner = row && addUser(row);
      if (!owner || owner.game || owner.seek || await store.game(i.id)) { writer.put(`seek:${i.id}`, () => store.dropInvite(i.id)); continue; }
      seeks.set(i.id, { ...i, owner, private: true, cancelExpiry: time.after(INVITE_MS, () => dropSeek(owner, true)) });
      owner.seek = i.id;
    }
    sweep();
    started = true;
  };
  if (!opts.standby) await start();

  return {
    start,
    listen: (port: number, hostName = '0.0.0.0') => new Promise<number>((ok, no) => {
      http.once('error', no);
      http.listen(port, hostName, () => ok((http.address() as AddressInfo).port));
    }),
    /** Saves live games with their clocks as they stand, then hangs up. */
    async close(timeoutMs = 8000) {
      if (closing) return;
      closing = true;
      clearInterval(heartbeat);
      cancelSweep();
      for (const r of rooms.values()) {
        r.cancelTimer?.();
        if (r.game.result) continue;
        const stored = r.game.toStored(time.now());
        writer.put(`game:${r.game.id}`, () => store.saveGame(stored));
      }
      for (const c of conns) c.ws.close(1012);
      const stopped = new Promise((ok) => http.close(ok));
      http.closeIdleConnections();
      const until = performance.now() + timeoutMs;
      while (!writer.idle && performance.now() < until) await new Promise((ok) => setTimeout(ok, 20));
      const kill = setTimeout(() => { for (const c of conns) c.ws.terminate(); http.closeAllConnections(); }, 1000);
      await stopped;
      clearTimeout(kill);
    },
  };
}
