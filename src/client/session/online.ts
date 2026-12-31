import type { ClientMsg, GameSnapshot, MoveInput, OfferKind, ServerMsg } from '../../shared/protocol.ts';
import { applyMove, replay } from '../../shared/rules.ts';
import { net } from '../net.ts';
import type { GameSession, SessionEvent } from './types.ts';

export interface Local {
  id: string;
  game: GameSnapshot | null;
  /** Ply of our own move that is on screen but not confirmed, or 0. */
  pending: number;
  /** We asked for a snapshot because the connection dropped, so a missing move was lost, not rejected. */
  resync: boolean;
  /** Our premoves changed since the server last spoke of the game, so they may not have reached it. */
  unsure?: boolean;
}
export interface Effects { events: SessionEvent[]; send: ClientMsg[] }

const same = (a?: MoveInput, b?: MoveInput) => !!a && !!b && a.from === b.from && a.to === b.to && (a.promotion ?? '') === (b.promotion ?? '');
const starts = (long: MoveInput[], short: MoveInput[]) => short.every((m, i) => same(m, long[i]));
const turnAt = (plies: number) => (plies % 2 ? 'b' : 'w');

/** Shows our own move before the server has seen it. */
export function playLocal(s: Local, move: MoveInput, now: number): Effects {
  const g = s.game;
  if (!g || g.result || s.pending || !g.you || turnAt(g.moves.length) !== g.you) return { events: [], send: [] };
  const you = g.you, clock = { ...g.clock };
  if (clock.running === you) {
    clock[you] = Math.max(0, clock[you] - Math.max(0, now - clock.at)) + g.tc.inc;
    clock.running = you === 'w' ? 'b' : 'w';
    clock.at = now;
  }
  const game = (s.game = { ...g, moves: [...g.moves, move], clock, premoves: [] });
  s.pending = game.moves.length;
  return { events: [{ t: 'move', move, game }], send: [{ t: 'move', gameId: s.id, ply: s.pending, ...move }] };
}

/** Folds one server message into the local game. Each move is reported exactly once, whoever made it. */
export function reduce(s: Local, m: ServerMsg): Effects {
  const events: SessionEvent[] = [], send: ClientMsg[] = [], cur = s.game;
  const done = () => ({ events, send });
  const change = (patch: Partial<GameSnapshot>) => { if (cur) events.push({ t: 'change', game: (s.game = { ...cur, ...patch }) }); return done(); };
  const reload = () => { send.push({ t: 'open', gameId: s.id }); return done(); };

  if (m.t === 'game') {
    if (m.game.id !== s.id) return done();
    let g = m.game;
    const lost = s.resync, unsure = lost && !!s.unsure && !g.result && !!g.you;
    s.resync = s.unsure = false;
    /** Repeats the queue as it is on screen, on top of `plies` moves. */
    const requeue = (plies: number) => { s.unsure = true; send.push({ t: 'premoves', gameId: s.id, ply: plies + (turnAt(plies) === g.you ? 1 : 2), moves: cur!.premoves }); return cur!.premoves; };
    if (!cur) { s.game = g; events.push({ t: 'sync', game: g }); return done(); }
    if (s.pending) {
      const mine = cur.moves[s.pending - 1]!;
      if (lost && !g.result && g.moves.length === s.pending - 1 && starts(cur.moves, g.moves)) {
        send.push({ t: 'move', gameId: s.id, ply: s.pending, ...mine });
        events.push({ t: 'change', game: (s.game = { ...g, moves: cur.moves, clock: cur.clock, premoves: unsure ? requeue(s.pending) : [] }) });
        return done();
      }
      s.pending = 0;
    }
    const extra = g.moves.length - cur.moves.length, follows = (extra === 0 || extra === 1) && starts(g.moves, cur.moves);
    if (unsure && follows) g = { ...g, premoves: requeue(g.moves.length) };
    s.game = g;
    if (follows) events.push(extra ? { t: 'move', move: g.moves.at(-1)!, game: g } : { t: 'change', game: g });
    else events.push({ t: 'sync', game: g });
    if (g.result && !cur.result) events.push({ t: 'end', game: g });
    return done();
  }
  // Before the game has arrived, these belong to something pressed earlier. Any other means that it will not come.
  if (m.t === 'error' && !cur && ['busy', 'seek-gone', 'own-seek', 'opponent-gone', 'unavailable', 'client'].includes(m.code)) return done();
  if (m.t === 'error') { events.push({ t: 'error', message: m.message }); return done(); }
  if (m.t === 'start') { if (m.gameId !== s.id && cur?.result) events.push({ t: 'goto', gameId: m.gameId }); return done(); }
  if (!cur || !('gameId' in m) || m.gameId !== s.id) return done();

  if (m.t === 'moved') {
    s.unsure = false;
    const n = cur.moves.length;
    if (m.ply <= n) {
      if (!same(cur.moves[m.ply - 1], m.move)) return reload();
      if (m.ply === s.pending) s.pending = 0;
      return m.ply === n ? change({ clock: m.clock }) : done();
    }
    if (m.ply > n + 1) return reload();
    let { chess } = replay(cur.moves);
    if (!applyMove(chess, m.move)) return reload();
    s.pending = 0;
    // The server plays our premoves. Mirror its queue: used, dropped as illegal, or still waiting.
    let premoves = cur.premoves;
    if (premoves.length) {
      if (turnAt(n) === cur.you) premoves = same(premoves[0], m.move) ? premoves.slice(1) : [];
      else if (!applyMove(chess, premoves[0]!)) premoves = [];
    }
    const game = (s.game = { ...cur, moves: [...cur.moves, m.move], clock: m.clock, premoves });
    events.push({ t: 'move', move: m.move, game });
    return done();
  }
  if (m.t === 'ended') {
    const game = (s.game = { ...cur, result: m.result, clock: m.clock, premoves: [] });
    if (s.pending) { send.push({ t: 'open', gameId: s.id }); s.pending = 0; } // our last move may have come too late
    if (!cur.result) events.push({ t: 'end', game });
    return done();
  }
  if (m.t === 'offers') return change({ offers: m.offers });
  if (m.t === 'presence') return change({ online: m.online, watchers: m.watchers });
  if (m.t === 'chat') return change({ chat: [...cur.chat, m.line] });
  return done();
}

export class OnlineSession implements GameSession {
  readonly kind = 'online';
  #s: Local;
  #subs = new Set<(e: SessionEvent) => void>();
  #off: (() => void)[];
  #retry: ReturnType<typeof setTimeout> | undefined;
  constructor(id: string) {
    this.#s = { id, game: null, pending: 0, resync: false };
    this.#off = [
      net.on((m) => {
        // The refused message is gone and no snapshot follows, so ask for one once the limit has eased.
        if (m.t === 'error' && m.code === 'rate-limit') { clearTimeout(this.#retry); this.#retry = setTimeout(this.#open, 1500); if (!this.#s.game) return; }
        this.#run(reduce(this.#s, m));
      }),
      net.onReady(this.#open),
      () => clearTimeout(this.#retry),
    ];
  }
  #open = () => { this.#s.resync = !!this.#s.game; net.send({ t: 'open', gameId: this.#s.id }); };
  get game() { return this.#s.game; }
  now() { return net.now(); }
  on(fn: (e: SessionEvent) => void) { this.#subs.add(fn); return () => void this.#subs.delete(fn); }
  #run(e: Effects) {
    for (const m of e.send) net.send(m);
    for (const ev of e.events) for (const f of [...this.#subs]) f(ev);
  }
  move(m: MoveInput) { this.#run(playLocal(this.#s, m, net.now())); }
  setPremoves(moves: MoveInput[]) {
    const g = this.#s.game;
    if (!g || g.result || !g.you) return;
    const game = (this.#s.game = { ...g, premoves: moves });
    this.#s.unsure = true;
    net.send({ t: 'premoves', gameId: g.id, ply: g.moves.length + (turnAt(g.moves.length) === g.you ? 1 : 2), moves });
    this.#run({ events: [{ t: 'change', game }], send: [] });
  }
  offer(kind: OfferKind, action: 'offer' | 'accept' | 'decline') { net.send({ t: 'offer', gameId: this.#s.id, kind, action }); }
  resign() { net.send({ t: 'resign', gameId: this.#s.id }); }
  abort() { net.send({ t: 'abort', gameId: this.#s.id }); }
  chat(text: string) { return net.send({ t: 'chat', gameId: this.#s.id, text }); }
  close() {
    net.send({ t: 'leave', gameId: this.#s.id });
    for (const f of this.#off) f();
    this.#subs.clear();
  }
}
