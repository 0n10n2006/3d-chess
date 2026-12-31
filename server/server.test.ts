import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Options } from './app.ts';
import { Client, MIN5, mv, startServer } from './harness.ts';
import { MemoryStore } from './store.ts';

type Server = Awaited<ReturnType<typeof startServer>>;
const running: Server[] = [];
const server = async (extra?: Partial<Options>) => { const s = await startServer(extra); running.push(s); return s; };
afterEach(async () => { for (const s of running.splice(0)) await s.stop(); });

const untimed = { base: 0, inc: 0 };
const shuffle = 'g1f3 g8f6 f3g1 f6g8';

describe('games', () => {
  it('plays a rated game to checkmate, updates ratings and history', async () => {
    const s = await server(), { w, b, id, play } = await s.pair(MIN5, true);
    await play('f2f3 e7e5 g2g4 d8h4');
    const end = await w.next('ended');
    expect(end.result).toEqual({ winner: 'b', reason: 'checkmate', ratingDelta: { w: -16, b: 16 } });
    expect(end.clock.running).toBeNull();
    await b.next('ended');
    b.send({ t: 'history' });
    const [item] = (await b.next('history')).items;
    expect(item).toMatchObject({ id, result: { winner: 'b' }, moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'].map(mv) });
    expect((await (await s.connect(b.token)).me).rating).toBe(1216);
  });

  it('rejects illegal, stale, duplicate, out-of-turn and watcher moves with a fresh snapshot', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    const watcher = await s.connect();
    expect((await watcher.open(id)).you).toBeNull();
    const refused = async (c: Client, ply: number, m: string, code: string) => {
      c.send({ t: 'move', gameId: id, ply, ...mv(m) });
      expect((await c.next('error')).code).toBe(code);
      return (await c.next('game')).game;
    };
    expect((await refused(w, 1, 'e2e5', 'illegal-move')).moves).toEqual([]);
    await refused(b, 1, 'e7e5', 'not-your-turn');
    await refused(b, 1, 'e2e4', 'not-your-turn');
    await refused(watcher, 1, 'e2e4', 'not-player');
    await play('e2e4');
    await refused(w, 1, 'e2e4', 'stale-move');
    await refused(w, 2, 'e7e5', 'not-your-turn');
    expect((await refused(b, 4, 'e7e5', 'stale-move')).moves).toEqual([mv('e2e4')]);
  });

  it('applies only the first of many simultaneous messages', async () => {
    const s = await server(), { w, b, id } = await s.pair(), tab = await s.connect(w.token);
    await tab.open(id);
    for (let i = 0; i < 10; i++) for (const c of [w, tab]) c.send({ t: 'move', gameId: id, ply: 1, ...mv(i % 2 ? 'd2d4' : 'e2e4') });
    const seen = [...await w.sync(), ...await tab.sync()].filter((m) => m.t === 'error');
    expect(seen).toHaveLength(19);
    expect((await b.sync()).filter((m) => m.t === 'moved')).toHaveLength(1);
  });

  it('drops a promotion piece from a move that is not a promotion', async () => {
    const s = await server(), { w, b, id } = await s.pair();
    w.send({ t: 'move', gameId: id, ply: 1, ...mv('e2e4q') });
    expect((await b.next('moved')).move).toEqual(mv('e2e4'));
  });

  it('draws by repetition', async () => {
    const s = await server(), { w, play } = await s.pair();
    await play(`${shuffle} ${shuffle}`);
    expect((await w.next('ended')).result).toEqual({ winner: null, reason: 'repetition' });
  });

  it('handles draw offers, cancelling them when the recipient moves', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    const offer = (c: Client, action: 'offer' | 'accept' | 'decline') => c.send({ t: 'offer', gameId: id, kind: 'draw', action });
    await play('e2e4 e7e5 g1f3');
    offer(w, 'offer');
    expect((await b.next('offers')).offers).toEqual({ draw: 'w' });
    await play('b8c6');
    expect((await b.next('offers')).offers).toEqual({});
    offer(b, 'accept');
    expect((await b.next('error')).code).toBe('no-offer');
    offer(w, 'offer');
    await b.next('offers');
    offer(b, 'accept');
    expect((await w.next('ended')).result).toEqual({ winner: null, reason: 'agreement' });
  });

  it('takes back moves in casual games only, restoring the clock', async () => {
    const s = await server(), { w, b, id, play, setPly } = await s.pair();
    await play('e2e4 e7e5');
    s.time.advance(10_000);
    await play('g1f3');
    s.time.advance(20_000);
    w.send({ t: 'offer', gameId: id, kind: 'takeback', action: 'offer' });
    await b.next('offers');
    b.send({ t: 'offer', gameId: id, kind: 'takeback', action: 'accept' });
    const { game } = await w.next('game');
    expect(game.moves).toHaveLength(2);
    expect(game.clock).toMatchObject({ w: 300_000, b: 300_000, running: 'w' });
    expect(game.offers).toEqual({});
    setPly(2);
    await play('f1c4 g8f6');
    b.send({ t: 'offer', gameId: id, kind: 'takeback', action: 'offer' });
    w.send({ t: 'offer', gameId: id, kind: 'takeback', action: 'accept' });
    const rated = await s.pair(MIN5, true);
    await rated.play('e2e4');
    rated.w.send({ t: 'offer', gameId: rated.id, kind: 'takeback', action: 'offer' });
    expect((await rated.w.next('error')).code).toBe('rated-game');
  });

  it('starts one rematch with colours swapped, even when both ask at once', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    await play('e2e4 e7e5');
    w.send({ t: 'resign', gameId: id });
    expect((await b.next('ended')).result).toEqual({ winner: 'b', reason: 'resign' });
    for (const c of [w, b, w, b]) c.send({ t: 'offer', gameId: id, kind: 'rematch', action: 'offer' });
    const next = (await w.next('start')).gameId;
    expect((await b.next('start')).gameId).toBe(next);
    expect((await w.open(next)).you).toBe('b');
    expect((await b.open(next)).you).toBe('w');
    expect([...await w.sync(), ...await b.sync()].filter((m) => m.t === 'start' && m.gameId !== next)).toEqual([]);
  });

  it('aborts early, by hand or after 30 s without a first move, and never rates it', async () => {
    const s = await server(), one = await s.pair(MIN5, true);
    one.b.send({ t: 'abort', gameId: one.id });
    expect((await one.w.next('ended')).result).toEqual({ winner: null, reason: 'aborted' });
    const two = await s.pair(MIN5, true);
    s.time.advance(29_000);
    await two.play('e2e4');
    s.time.advance(29_999);
    expect((await two.w.sync()).some((m) => m.t === 'ended')).toBe(false);
    s.time.advance(1);
    expect((await two.w.next('ended')).result).toEqual({ winner: null, reason: 'aborted' });
    const three = await s.pair();
    await three.play('e2e4 e7e5');
    three.w.send({ t: 'abort', gameId: three.id });
    expect((await three.w.next('error')).code).toBe('too-late');
  });
});

describe('clocks', () => {
  it('starts after each first move, adds the increment, and flags exactly on time', async () => {
    const s = await server(), { w, b, id, play } = await s.pair({ base: 60_000, inc: 2000 });
    s.time.advance(5000);
    await play('e2e4');
    s.time.advance(5000);
    await play('e7e5');
    s.time.advance(10_000);
    w.send({ t: 'move', gameId: id, ply: 3, ...mv('g1f3') });
    expect((await b.next('moved')).clock).toEqual({ w: 52_000, b: 60_000, running: 'b', at: s.time.now() });
    s.time.advance(59_999);
    expect((await b.sync()).some((m) => m.t === 'ended')).toBe(false);
    s.time.advance(1);
    const end = await b.next('ended');
    expect(end.result).toEqual({ winner: 'w', reason: 'timeout' });
    expect(end.clock).toMatchObject({ w: 52_000, b: 0, running: null });
  });

  it('flags White too', async () => {
    const s = await server(), { b, play } = await s.pair({ base: 60_000, inc: 0 });
    await play('e2e4 e7e5');
    s.time.advance(60_000);
    expect((await b.next('ended')).result).toEqual({ winner: 'b', reason: 'timeout' });
  });

  it('gives back up to 250 ms of lag per move', async () => {
    const s = await server({ lag: 400 }), { w, b, id, play } = await s.pair({ base: 60_000, inc: 0 });
    await play('e2e4 e7e5');
    s.time.advance(1000);
    w.send({ t: 'move', gameId: id, ply: 3, ...mv('g1f3') });
    expect((await b.next('moved')).clock.w).toBe(59_250);
  });

  it('draws when time runs out but the other side cannot mate', async () => {
    // White strips Black to a bare king, then runs out of time.
    const line = 'e2e4 e7e5 d1h5 a7a5 h5e5 f8e7 e5g7 a5a4 g7h8 a4a3 h8g8 e7f8 g8f8 e8f8 b1a3 a8a3 b2a3 d8g5 d2d4 g5c1 a1c1 b8c6 f1b5 c6d4 '
      + 'g1f3 d4f3 g2f3 b7b6 b5d7 c8d7 c1d1 d7h3 d1d3 h3g2 e1e2 g2h1 d3d7 h1f3 e2f3 f7f6 d7c7 f6f5 e4f5 h7h6 c7c6 f8f7 c6b6 h6h5 b6h6 f7g7 h6h5 g7f6';
    const store = new MemoryStore(), s = await server({ store }), g = await s.pair({ base: 60_000, inc: 0 });
    await g.play(line);
    s.time.advance(60_000);
    expect((await g.w.next('ended')).result).toEqual({ winner: null, reason: 'timeout-material' });
  });

  it('never runs a clock in untimed games', async () => {
    const s = await server(), { w, id, play } = await s.pair(untimed);
    await play('e2e4 e7e5');
    s.time.advance(48 * 3_600_000);
    const g = await w.open(id);
    expect(g.result).toBeNull();
    expect(g.clock.running).toBeNull();
  });
});

describe('premoves', () => {
  it('plays a queue instantly at 100 ms each and never shows it to anyone else', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    await play('e2e4 e7e5 g1f3');
    w.send({ t: 'premoves', gameId: id, ply: 5, moves: [mv('f1c4'), mv('e1g1')] });
    await w.sync();
    expect((await w.open(id)).premoves).toHaveLength(2);
    expect((await b.open(id)).premoves).toEqual([]);
    expect((await (await s.connect()).open(id)).premoves).toEqual([]);
    b.send({ t: 'move', gameId: id, ply: 4, ...mv('b8c6') });
    const reply = await b.next('moved', (m) => m.ply === 5);
    expect(reply).toMatchObject({ move: mv('f1c4'), clock: { w: 299_900, running: 'b' } });
    b.send({ t: 'move', gameId: id, ply: 6, ...mv('g8f6') });
    expect((await b.next('moved', (m) => m.ply === 7)).move).toEqual(mv('e1g1'));
    expect(b.raw.join()).not.toMatch(/"premoves":\[\{/);
  });

  it('clears the whole queue when the next one is illegal', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    await play('e2e4 e7e5');
    b.send({ t: 'premoves', gameId: id, ply: 4, moves: [mv('e5d4'), mv('b8c6')] });
    await b.sync();
    w.send({ t: 'move', gameId: id, ply: 3, ...mv('g1f3') });
    expect((await b.next('game')).game).toMatchObject({ premoves: [], moves: { length: 3 } });
    expect((await w.sync()).filter((m) => m.t === 'moved' || m.t === 'game')).toHaveLength(1);
  });

  it('copes with a queue that crossed the opponent’s move, and refuses a stale one', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    await play('e2e4 e7e5 g1f3 b8c6');
    w.send({ t: 'premoves', gameId: id, ply: 5, moves: [mv('f1c4')] }); // Black had already moved
    await b.next('moved', (m) => m.ply === 5);
    w.send({ t: 'premoves', gameId: id, ply: 5, moves: [mv('f1c4'), mv('e1g1')] }); // first one already played
    expect((await w.open(id)).premoves).toEqual([mv('e1g1')]);
    w.send({ t: 'premoves', gameId: id, ply: 5, moves: [mv('f1b5'), mv('e1g1')] });
    expect((await w.next('error')).code).toBe('stale-move');
    await w.next('game');
    w.send({ t: 'premoves', gameId: id, ply: 1, moves: [] });
    expect((await w.open(id)).premoves).toEqual([]);
  });

  it('lets two queues play each other out', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    await play('e2e4');
    w.send({ t: 'premoves', gameId: id, ply: 3, moves: ['g1f3', 'f1c4', 'e1g1'].map(mv) });
    await w.sync();
    b.send({ t: 'premoves', gameId: id, ply: 2, moves: ['e7e5', 'b8c6', 'g8f6'].map(mv) });
    await b.next('moved', (m) => m.ply === 7);
    expect((await w.open(id)).moves).toHaveLength(7);
  });
});

describe('connections', () => {
  it('reconnects mid-game with the same identity and several tabs', async () => {
    const s = await server(), { w, b, id, play } = await s.pair();
    await play('e2e4 e7e5');
    const tab = await s.connect(w.token);
    expect(tab.me).toEqual(w.me);
    w.ws.terminate();
    await w.closed();
    tab.ws.terminate();
    expect((await b.next('presence', (m) => !m.online.w)).online).toEqual({ w: false, b: true });
    const again = await s.connect(w.token);
    expect(again.activeGame).toBe(id);
    expect(await again.open(id)).toMatchObject({ you: 'w', moves: { length: 2 }, online: { w: true, b: true } });
    again.send({ t: 'move', gameId: id, ply: 3, ...mv('g1f3') });
    await b.next('moved', (m) => m.ply === 3);
  });

  it('ends an abandoned game after 60 s, or 24 h untimed', async () => {
    const s = await server();
    for (const [tc, grace] of [[MIN5, 60_000], [untimed, 24 * 3_600_000]] as const) {
      const { w, b, play } = await s.pair(tc);
      await play('e2e4 e7e5 g1f3');
      w.ws.terminate();
      await b.next('presence', (m) => !m.online.w);
      s.time.advance(grace - 1);
      expect((await b.sync()).some((m) => m.t === 'ended')).toBe(false);
      s.time.advance(1);
      expect((await b.next('ended')).result).toEqual({ winner: 'b', reason: 'abandoned' });
    }
  });

  it('restores games after a restart without charging anyone for the downtime', async () => {
    const store = new MemoryStore(), one = await server({ store }), { w, b, id, play } = await one.pair(MIN5, true);
    await play(`${shuffle} e2e4 e7e5`);
    one.time.advance(4000);
    await one.stop();
    const two = await server({ store });
    two.time.advance(20_000);
    const b2 = await two.connect(b.token);
    expect(b2.me).toEqual(b.me);
    expect(await b2.open(id)).toMatchObject({ moves: { length: 6 }, clock: { w: 296_000, running: null } });
    const w2 = await two.connect(w.token);
    expect(w2.activeGame).toBe(id);
    expect((await b2.next('game')).game.clock).toMatchObject({ w: 296_000, running: 'w' });
    w2.send({ t: 'move', gameId: id, ply: 7, ...mv('g1f3') });
    await b2.next('moved');
    b2.send({ t: 'resign', gameId: id });
    await b2.next('ended');
    await two.stop();
    const three = await server({ store }), w3 = await three.connect(w.token);
    expect(w3.me.rating).toBe(1216);
    expect(w3.activeGame).toBeUndefined();
    expect((await w3.open(id)).result).toMatchObject({ winner: 'w', reason: 'resign' }); // finished games reopen from the store
  });

  it('keeps playing while every write fails, and saves everything once they work', async () => {
    const store = new MemoryStore(), log = console.error;
    const saveGame = store.saveGame.bind(store), savePlayer = store.savePlayer.bind(store);
    let broken = true;
    store.saveGame = async (g) => { if (broken) throw new Error('database down'); return saveGame(g); };
    store.savePlayer = async (p) => { if (broken) throw new Error('database down'); return savePlayer(p); };
    console.error = () => {};
    const s = await server({ store }), { w, b, id, play } = await s.pair(MIN5, true);
    await play('f2f3 e7e5 g2g4 d8h4');
    await w.next('ended');
    console.error = log;
    expect(await store.game(id)).toBeNull();
    broken = false;
    for (let i = 0; i < 3; i++) { s.time.advance(60_000); await w.sync(); }
    expect((await store.game(id))?.result?.reason).toBe('checkmate');
    expect(await store.player({ id: w.me.id })).toMatchObject({ rating: 1184, ratedGames: 1 });
    expect(await store.player({ id: b.me.id })).toMatchObject({ rating: 1216, ratedGames: 1 });
  });

  it('does not replace an identity when the database cannot be read', async () => {
    const store = new MemoryStore(), log = console.error;
    store.player = async () => { throw new Error('database down'); };
    const s = await server({ store }), c = new Client(`ws://127.0.0.1:${s.port}/ws`);
    await c.opened();
    console.error = () => {};
    c.send({ t: 'hello', token: 'a'.repeat(43) });
    expect((await c.next('error')).code).toBe('unavailable');
    await c.closed();
    console.error = log;
    expect(c.raw.join()).not.toContain('welcome');
  });

  it('drops dead sockets', async () => {
    const s = await server({ pingMs: 20 }), c = await s.connect();
    c.ws.pause();
    const watcher = await s.connect();
    watcher.send({ t: 'lobby', on: true });
    await expect.poll(async () => { s.time.advance(500); await watcher.sync(); return JSON.parse(watcher.raw.findLast((m) => m.includes('"lobby"'))!).online; }, { timeout: 3000 }).toBe(1);
  });
});

describe('lobby', () => {
  it('pairs by time control, rated flag and nearest rating, never with yourself', async () => {
    const s = await server(), low = await s.pair(MIN5, true);
    await low.play('f2f3 e7e5 g2g4 d8h4'); // White 1184, Black 1216
    const plain = await s.connect(), quick = (c: Client, rated = true, tc = MIN5) => c.send({ t: 'quick', tc, rated });
    quick(low.w);
    await low.w.next('seeking');
    quick(low.w);
    await low.w.next('seeking');
    quick(plain, false);
    await plain.next('seeking');
    quick(plain, true, { base: 60_000, inc: 0 });
    await plain.next('seeking');
    quick(plain); // meets the only seek that fits
    const { gameId } = await plain.next('start');
    expect((await low.w.next('start')).gameId).toBe(gameId);
    quick(plain);
    expect((await plain.next('error')).code).toBe('busy');
  });

  it('lists open seeks and live games, hides private ones, and batches updates', async () => {
    const s = await server(), a = await s.connect(), b = await s.connect(), viewer = await s.connect();
    s.time.advance(1000);
    viewer.send({ t: 'lobby', on: true });
    expect(await viewer.next('lobby')).toMatchObject({ seeks: [], games: [], online: 3 });
    a.send({ t: 'seek', tc: MIN5, rated: false, color: 'w', private: false });
    b.send({ t: 'seek', tc: MIN5, rated: false, color: 'w', private: true });
    const secret = (await b.next('seeking')).seek.id;
    await a.next('seeking');
    s.time.advance(500);
    expect((await viewer.next('lobby')).seeks.map((x) => x.by.id)).toEqual([a.me.id]);
    a.ws.terminate(); // an open seek is hidden once its owner is cut off
    await a.closed();
    await expect.poll(async () => { s.time.advance(500); await viewer.sync(); return viewer.raw.at(-2); }).toContain('"seeks":[]');
    for (let i = 0; i < 20; i++) b.send({ t: 'rename', name: `Name ${i}` });
    await b.sync();
    s.time.advance(500);
    await viewer.sync();
    expect(viewer.raw.join()).not.toContain(secret); // whoever knows it can take the seat; afterwards it is only the game's id
    const before = viewer.raw.length;
    viewer.send({ t: 'join', id: secret });
    const { gameId } = await viewer.next('start');
    s.time.advance(500);
    expect((await viewer.next('lobby')).games.map((g) => g.id)).toEqual([gameId]);
    expect(viewer.raw.slice(before).filter((m) => m.startsWith('{"t":"lobby"'))).toHaveLength(1);
  });

  it('updates someone who rejoined the lobby even if it looks as it did before they left', async () => {
    const s = await server(), viewer = await s.connect(), { w, id } = await s.pair();
    w.send({ t: 'abort', gameId: id });
    await w.next('ended');
    s.time.advance(1000);
    viewer.send({ t: 'lobby', on: true });
    await viewer.next('lobby');
    const listed = async () => { s.time.advance(500); return (await viewer.next('lobby')).games.length; };
    w.send({ t: 'seek', tc: MIN5, rated: false, color: 'w', private: false });
    await w.next('seeking');
    await listed();
    w.send({ t: 'unseek' });
    await w.next('unseeked');
    expect(await listed()).toBe(0); // the last broadcast: an empty lobby
    viewer.send({ t: 'lobby', on: false });
    await viewer.sync();
    w.send({ t: 'offer', gameId: id, kind: 'rematch', action: 'offer' });
    await w.sync();
    s.clients[2]!.send({ t: 'offer', gameId: id, kind: 'rematch', action: 'accept' });
    const next = (await w.next('start')).gameId;
    s.time.advance(1000);
    viewer.send({ t: 'lobby', on: true });
    expect((await viewer.next('lobby')).games).toHaveLength(1);
    w.send({ t: 'abort', gameId: next });
    await w.sync();
    expect(await listed()).toBe(0);
  });

  it('keeps a private seek while its owner is away sharing the link', async () => {
    const s = await server(), owner = await s.connect(), friend = await s.connect();
    owner.send({ t: 'seek', tc: MIN5, rated: false, color: 'w', private: true });
    const id = (await owner.next('seeking')).seek.id;
    owner.send({ t: 'join', id });
    expect((await owner.next('error')).code).toBe('own-seek');
    owner.ws.terminate();
    await owner.closed();
    await friend.sync();
    s.time.advance(29 * 60_000);
    friend.send({ t: 'join', id });
    const { gameId } = await friend.next('start');
    await friend.open(gameId);
    s.time.advance(100_000); // the owner is still away: no 30 s abort yet
    const back = await s.connect(owner.token);
    expect(back.activeGame).toBe(gameId);
    s.time.advance(29_000);
    back.send({ t: 'move', gameId, ply: 1, ...mv('e2e4') });
    await friend.next('moved');
    const other = await s.connect();
    other.send({ t: 'join', id });
    expect((await other.next('error')).code).toBe('seek-gone');
  });

  it('waits for an inviter whose phone went silent, even if that shows only after the friend joined', async () => {
    for (const color of ['w', 'b'] as const) {
      const s = await server(), owner = await s.connect(), friend = await s.connect();
      owner.send({ t: 'seek', tc: MIN5, rated: false, color, private: true });
      friend.send({ t: 'join', id: (await owner.next('seeking')).seek.id });
      const { gameId } = await friend.next('start');
      await friend.open(gameId);
      if (color === 'b') { friend.send({ t: 'move', gameId, ply: 1, ...mv('e2e4') }); await friend.next('moved'); }
      s.time.advance(22_000);
      owner.ws.terminate();
      await friend.next('presence', (m) => !m.online[color]);
      s.time.advance(150_000);
      const back = await s.connect(owner.token);
      expect(back.activeGame).toBe(gameId);
      s.time.advance(100_000); // and time to look at the board
      expect((await back.open(gameId)).result).toBeNull();
      s.time.advance(90_000);
      expect((await friend.next('ended')).result.reason).toBe('aborted');
    }
  });

  it('answers a second tap on a challenge with the game it started', async () => {
    const s = await server(), owner = await s.connect(), friend = await s.connect();
    owner.send({ t: 'seek', tc: MIN5, rated: true, color: 'w', private: false });
    const { id } = (await owner.next('seeking')).seek;
    friend.send({ t: 'join', id });
    friend.send({ t: 'join', id });
    const first = await friend.next('start');
    expect(await friend.next('start')).toEqual(first);
    expect((await friend.sync()).filter((m) => m.t === 'error')).toEqual([]);
  });

  it('gives a game the id of its challenge, so an old link finds only its own game, even after a restart', async () => {
    const store = new MemoryStore(), one = await server({ store }), owner = await one.connect(), friend = await one.connect();
    owner.send({ t: 'seek', tc: untimed, rated: false, color: 'w', private: true });
    const { id } = (await owner.next('seeking')).seek;
    friend.send({ t: 'join', id });
    expect((await friend.next('start')).gameId).toBe(id);
    await one.app.close();
    const two = await server({ store }), back = await two.connect(friend.token), y = await two.connect(), stranger = await two.connect();
    back.send({ t: 'join', id });
    expect((await back.next('start')).gameId).toBe(id);
    stranger.send({ t: 'join', id });
    expect((await stranger.next('error')).code).toBe('seek-gone');
    y.send({ t: 'seek', tc: MIN5, rated: false, color: 'w', private: true });
    back.send({ t: 'join', id: (await y.next('seeking')).seek.id });
    expect((await back.next('error')).code).toBe('busy');
  });

  it('pauses a search while its owner is cut off: hidden, resumed on return, and never after a cancel', async () => {
    const s = await server(), a = await s.connect(), b = await s.connect(), quick = { t: 'quick', tc: MIN5, rated: true } as const;
    const drop = async (c: Client) => { c.ws.terminate(); await c.closed(); await b.sync(); };
    a.send(quick);
    const { id } = (await a.next('seeking')).seek;
    await drop(a);
    b.send({ t: 'join', id });
    expect((await b.next('error')).code).toBe('seek-gone');
    b.send(quick); // nobody to play yet, so both are waiting now
    await b.next('seeking');
    const again = await s.connect(a.token);
    expect((await again.next('seeking')).seek.id).toBe(id);
    s.time.advance(1000);
    const { gameId } = await b.next('start');
    expect((await again.next('start')).gameId).toBe(gameId);
    again.send({ t: 'abort', gameId });
    await again.sync();
    await b.sync();

    again.send(quick);
    await again.next('seeking');
    await drop(again);
    b.send(quick);
    await b.next('seeking');
    const third = await s.connect(a.token);
    third.send({ t: 'unseek' }); // pressed while cut off
    await third.next('unseeked');
    s.time.advance(5000);
    expect((await b.sync()).filter((m) => m.t === 'start')).toEqual([]);

    third.send({ t: 'unseek' }); // nothing left to cancel, but still confirmed
    await third.next('unseeked');

    third.send({ t: 'seek', tc: untimed, rated: true, color: 'w', private: false });
    await third.next('seeking');
    await drop(third);
    s.time.advance(60_000);
    const late = await s.connect(a.token);
    expect((await late.sync()).filter((m) => m.t === 'seeking')).toEqual([]);
  });

  it('cancels only the challenge that was meant', async () => {
    const s = await server(), a = await s.connect(), seek = { t: 'seek', tc: MIN5, rated: false, color: 'w', private: true } as const;
    a.send(seek);
    const first = (await a.next('seeking')).seek.id;
    a.send(seek);
    const second = (await a.next('seeking')).seek.id;
    a.send({ t: 'unseek', id: first });
    expect(await a.next('unseeked')).toEqual({ t: 'unseeked', id: first });
    const friend = await s.connect();
    friend.send({ t: 'join', id: second });
    expect((await friend.next('start')).gameId).toBe(second);
  });

  it('ends a rematch offer when the opponent closes the page, but not for a short loss of signal', async () => {
    const s = await server(), { w, b, id } = await s.pair();
    w.send({ t: 'resign', gameId: id });
    await b.next('ended');
    w.send({ t: 'offer', gameId: id, kind: 'rematch', action: 'offer' });
    await w.next('offers');
    b.ws.terminate();
    await b.closed();
    await w.sync();
    s.time.advance(10_000);
    const back = await s.connect(b.token);
    expect((await back.open(id)).offers).toEqual({ rematch: 'w' });
    s.time.advance(10_000);
    expect((await w.sync()).filter((m) => m.t === 'offers')).toEqual([]);
    back.ws.terminate();
    await back.closed();
    await w.sync();
    s.time.advance(15_000);
    expect((await w.next('offers')).offers).toEqual({});
  });

  it('keeps invites across a restart, until they are used or cancelled', async () => {
    const store = new MemoryStore(), one = await server({ store });
    const invite = async (color: 'w' | 'b') => {
      const c = await one.connect();
      c.send({ t: 'seek', tc: MIN5, rated: true, color, private: true });
      return { c, id: (await c.next('seeking')).seek.id };
    };
    const kept = await invite('b'), used = await invite('w'), cancelled = await invite('w');
    (await one.connect()).send({ t: 'join', id: used.id });
    await used.c.next('start');
    cancelled.c.send({ t: 'unseek' });
    await cancelled.c.next('unseeked');
    await one.app.close();
    const two = await server({ store }), friend = await two.connect();
    for (const x of [used, cancelled]) { friend.send({ t: 'join', id: x.id }); expect((await friend.next('error')).code).toBe('seek-gone'); }
    const back = await two.connect(kept.c.token);
    expect(await back.next('seeking')).toMatchObject({ private: true, seek: { id: kept.id, tc: MIN5, rated: true, color: 'b' } });
    friend.send({ t: 'join', id: kept.id });
    const { gameId } = await back.next('start');
    expect((await back.open(gameId)).you).toBe('b');
  });

  it('does not leave a rematch offer hanging when the opponent has left the board', async () => {
    const s = await server(), { w, b, id } = await s.pair();
    w.send({ t: 'resign', gameId: id });
    await b.next('ended');
    w.send({ t: 'offer', gameId: id, kind: 'rematch', action: 'offer' });
    await w.next('offers', (m) => m.offers.rematch === 'w');
    b.send({ t: 'leave', gameId: id });
    expect((await w.next('error')).code).toBe('opponent-gone');
    expect((await w.next('offers')).offers).toEqual({});
    w.send({ t: 'offer', gameId: id, kind: 'rematch', action: 'offer' });
    expect((await w.next('error')).code).toBe('opponent-gone');
  });

  it('expires a private seek after 30 minutes away', async () => {
    const s = await server(), owner = await s.connect(), friend = await s.connect();
    owner.send({ t: 'seek', tc: MIN5, rated: false, color: 'w', private: true });
    const id = (await owner.next('seeking')).seek.id;
    owner.ws.terminate();
    await owner.closed();
    await friend.sync();
    s.time.advance(30 * 60_000);
    friend.send({ t: 'join', id });
    expect((await friend.next('error')).code).toBe('seek-gone');
  });
});

describe('safety', () => {
  it('survives malformed input', async () => {
    const s = await server(), { w, b, id } = await s.pair(), c = await s.connect();
    const junk: unknown[] = [null, 0, 'x', [], {}, { t: 'nope' }, { t: '__proto__' }, { t: 'hello', token: 5 }, { t: 'ping', c: 'x' }];
    const odd = [null, -1, 1e999, NaN, 1.5, '', 'x'.repeat(5000), [], {}, true, '__proto__', { base: 1, inc: 0 }, { base: 0, inc: 5 }, { base: 1e12, inc: 0 }];
    for (const v of odd) junk.push(
      { t: 'rename', name: v }, { t: 'lobby', on: v === true ? 'x' : v }, { t: 'quick', tc: v, rated: true }, { t: 'quick', tc: MIN5, rated: 1 },
      { t: 'seek', tc: v, rated: true, color: 'w', private: true }, { t: 'seek', tc: MIN5, rated: true, color: v, private: true },
      { t: 'join', id: v }, { t: 'open', gameId: v }, { t: 'move', gameId: id, ply: v, from: 'e2', to: 'e4' },
      { t: 'move', gameId: id, ply: 1, from: v, to: 'e4' }, { t: 'move', gameId: id, ply: 1, from: 'e2', to: 'e4', promotion: v ?? 'k' },
      { t: 'premoves', gameId: id, ply: 1, moves: v }, { t: 'premoves', gameId: id, ply: 1, moves: Array(9).fill(mv('e2e4')) },
      { t: 'premoves', gameId: id, ply: 1, moves: [v] }, { t: 'offer', gameId: id, kind: v, action: 'offer' },
      { t: 'offer', gameId: id, kind: 'draw', action: v }, { t: 'chat', gameId: id, text: v === '' ? 1 : v }, { t: 'resign', gameId: v });
    for (const from of [w, c]) {
      from.ws.send('{"t":');
      from.ws.send(Buffer.from([1, 2, 3]));
      for (const j of junk) from.ws.send(JSON.stringify(j));
      const got = await from.sync();
      // '__proto__' is a harmless name and chat line; nothing else here may have an effect.
      expect(got.filter((m) => !['error', 'game', 'me', 'chat'].includes(m.t))).toEqual([]);
      expect(from.raw.join()).not.toContain('"internal"');
    }
    expect((await b.open(id)).moves).toEqual([]);
    c.ws.send('x'.repeat(17_000));
    await c.closed();
  });

  it('never leaks a token', async () => {
    const s = await server(), { w, b, id, play } = await s.pair(MIN5, true), viewer = await s.connect();
    viewer.send({ t: 'lobby', on: true });
    await viewer.open(id);
    w.send({ t: 'chat', gameId: id, text: ' hi\u202e  there\n' });
    expect((await viewer.next('chat')).line).toMatchObject({ from: w.me.id, text: 'hi there' });
    await play('f2f3 e7e5 g2g4 d8h4');
    await viewer.next('ended');
    s.time.advance(1000);
    for (const c of [w, b, viewer]) { c.send({ t: 'history' }); await c.next('history'); }
    for (const c of [w, b, viewer]) for (const o of [w, b, viewer]) {
      expect(c.raw.filter((m) => m.includes(o.token))).toHaveLength(c === o ? 1 : 0);
    }
    expect(JSON.stringify(await s.store.player({ id: w.me.id }))).not.toContain(w.token);
  });

  it('keeps the last 50 chat lines and limits floods', async () => {
    const s = await server(), { w, b, id } = await s.pair();
    for (let i = 0; i < 60; i++) { w.send({ t: 'chat', gameId: id, text: `m${i}` }); await b.next('chat'); s.time.advance(2000); if (i === 5) await s.connect(); if (i === 0) { w.send({ t: 'move', gameId: id, ply: 1, ...mv('e2e4') }); b.send({ t: 'move', gameId: id, ply: 2, ...mv('e7e5') }); await b.next('moved', (m) => m.ply === 2); } }
    const { chat } = await b.open(id);
    expect(chat).toHaveLength(50);
    expect(chat.at(-1)!.text).toBe('m59');
    for (let i = 0; i < 20; i++) w.send({ t: 'chat', gameId: id, text: 'spam' });
    expect((await w.next('error')).code).toBe('rate-limit');
  });

  it('limits messages per connection', async () => {
    const s = await server({ rate: { size: 10, perSec: 1 } }), c = await s.connect();
    for (let i = 0; i < 50; i++) c.send({ t: 'ping', c: i });
    expect((await c.next('error')).code).toBe('rate-limit');
    s.time.advance(5000);
    await c.sync();
  });

  it('accepts any origin and counts connections per real address', async () => {
    const s = await server({ connsPerIp: 2 });
    const status = (headers: Record<string, string>) => new Promise<number>((ok) => {
      const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`, { headers });
      ws.on('open', () => { ok(101); s.clients.push({ ws } as Client); });
      ws.on('unexpected-response', (_q, r) => { ok(r.statusCode!); ws.terminate(); });
      ws.on('error', () => {});
    });
    // The host's proxy hides the public address from us, so Origin cannot be compared with Host.
    expect(await status({ origin: 'https://chess.example', host: 'internal:8080' })).toBe(101);
    // Forged entries sit to the left of the one our proxy appended.
    expect(await status({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' })).toBe(101);
    expect(await status({ 'x-forwarded-for': '2.2.2.2, 9.9.9.9, 10.0.0.1' })).toBe(101);
    expect(await status({ 'x-forwarded-for': '3.3.3.3, 9.9.9.9' })).toBe(429);
    expect(await status({ 'x-forwarded-for': '9.9.9.9, 3.3.3.3' })).toBe(101);
  });
});

describe('static files', () => {
  it('serves dist with the right headers and nothing outside it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'chess-')), dist = path.join(dir, 'dist');
    mkdirSync(path.join(dist, 'assets'), { recursive: true });
    writeFileSync(path.join(dir, 'secret.txt'), 'secret');
    writeFileSync(path.join(dist, '.env'), 'secret');
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html>home');
    writeFileSync(path.join(dist, 'assets', 'a-1b2c3d4e.js'), 'x'.repeat(5000));
    writeFileSync(path.join(dist, 'k.glb'), 'glb');
    writeFileSync(path.join(dist, 'e.wasm'), 'w'.repeat(3000));
    const s = await server({ dist });
    const get = (url: string, headers = {}) => new Promise<{ status: number; headers: Record<string, any>; body: string }>((ok) =>
      request({ port: s.port, host: '127.0.0.1', path: url, headers }, (r) => {
        let body = '';
        r.on('data', (d) => { body += d; }).on('end', () => ok({ status: r.statusCode!, headers: r.headers, body }));
      }).end());
    expect(await get('/healthz')).toMatchObject({ status: 200, body: 'ok' });
    for (const url of ['/', '/g/abc_-1', '/g/abc/', '/index.html?x=1']) {
      expect(await get(url)).toMatchObject({ status: 200, body: '<!doctype html>home', headers: { 'cache-control': 'no-cache', 'content-type': 'text/html; charset=utf-8' } });
    }
    const js = await get('/assets/a-1b2c3d4e.js', { 'accept-encoding': 'gzip, br' });
    expect(js.headers).toMatchObject({ 'content-encoding': 'br', 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' });
    expect((await get('/e.wasm', { 'accept-encoding': 'gzip' })).headers).toMatchObject({ 'content-encoding': 'gzip', 'content-type': 'application/wasm' });
    const glb = await get('/k.glb');
    expect(glb).toMatchObject({ body: 'glb', headers: { 'content-type': 'model/gltf-binary', 'cache-control': 'no-cache' } });
    expect((await get('/k.glb', { 'if-none-match': glb.headers.etag })).status).toBe(304);
    expect((await get('/missing.js')).status).toBe(404);
    expect((await get('/missing.js')).headers['cache-control']).toBe('no-store'); // or a miss during a deploy sticks for hours
    expect((await get('/%')).status).toBe(400);
    for (const url of ['/../secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt', '/.env', '//../secret.txt', '/index.html::$DATA', '/a%00.js']) {
      const r = await get(url);
      expect([url, r.status, r.body.includes('secret')]).toEqual([url, 404, false]);
    }
  });
});
