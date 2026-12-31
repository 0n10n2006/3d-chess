import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import { applyPremoves, optionsFor, parseMove, piecesOf, premoveTargets, rightsAfter } from '../src/client/board/interaction.ts';
import { playLocal, reduce, type Local } from '../src/client/session/online.ts';
import { fmtClock } from '../src/client/ui/dom.ts';
import type { Clock, GameSnapshot, MoveInput } from '../src/shared/protocol.ts';

const mv = (s: string) => ({ from: s.slice(0, 2), to: s.slice(2, 4), ...(s[4] && { promotion: s[4] }) }) as MoveInput;
const line = (s: string) => (s ? s.split(' ').map(mv) : []);
const all = { k: true, q: true };

describe('premoves', () => {
  const start = piecesOf(new Chess());
  it('ignores blockers, own pieces and turn', () => {
    expect(premoveTargets(start, 'a1', all)).toHaveLength(14);
    expect(premoveTargets(start, 'd1', all)).toContain('d8');
    expect(premoveTargets(start, 'e2', all).sort()).toEqual(['d3', 'e3', 'e4', 'f3']);
    expect(premoveTargets(start, 'e7', all).sort()).toEqual(['d6', 'e5', 'e6', 'f6']);
    expect(premoveTargets(start, 'b1', all).sort()).toEqual(['a3', 'c3', 'd2']);
  });
  it('offers castling only with rights and a rook at home', () => {
    expect(premoveTargets(start, 'e1', all)).toEqual(expect.arrayContaining(['g1', 'c1']));
    expect(premoveTargets(start, 'e1', { k: false, q: true })).not.toContain('g1');
    const noRook = new Map(start); noRook.delete('h1');
    expect(premoveTargets(noRook, 'e1', all)).not.toContain('g1');
    expect(rightsAfter(all, line('h1h3 h3h1'), 'w')).toEqual({ k: false, q: true });
  });
  it('chains from the virtual position, moving the rook and promoting', () => {
    const c = new Chess('4k3/P7/8/8/8/8/8/4K2R b K - 0 1');
    const v = applyPremoves(piecesOf(c), line('e1g1 a7a8n'));
    expect(v.get('f1')?.type).toBe('r'); expect(v.has('h1')).toBe(false); expect(v.get('a8')?.type).toBe('n');
    expect([...optionsFor(c, 'w', line('e1g1 a7a8n'), 'a8').keys()].sort()).toEqual(['b6', 'c7']);
    expect(optionsFor(c, 'w', [], 'a7').get('b8')).toMatchObject({ promotion: true });
  });
});
describe('taps', () => {
  it('castles by king onto rook, but never when castling is illegal', () => {
    const c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(optionsFor(c, 'w', [], 'e1').get('h1')).toMatchObject({ to: 'g1', show: false });
    expect(optionsFor(c, 'w', [], 'e1').get('a1')).toMatchObject({ to: 'c1' });
    expect(optionsFor(new Chess('r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1'), 'w', [], 'e1').has('h1')).toBe(false);
  });
  it('reads typed moves', () => {
    const c = new Chess();
    expect(parseMove(c, 'Nf3')).toMatchObject({ from: 'g1', to: 'f3' });
    expect(parseMove(c, 'nf3')).toMatchObject({ from: 'g1', to: 'f3' });
    expect(parseMove(c, 'e2e4')).toMatchObject({ from: 'e2', to: 'e4' });
    expect(parseMove(c, 'Ke2')).toBeNull();
    expect(parseMove(new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), '0-0')).toMatchObject({ to: 'g1' });
    expect(parseMove(new Chess('4k3/8/8/2p5/1P6/8/8/B3K3 w - - 0 1'), 'bxc5')).toMatchObject({ from: 'b4' });
  });
});

const clock = (at = 0, running: Clock['running'] = null): Clock => ({ w: 60_000, b: 60_000, running, at });
const snap = (moves: string, extra: Partial<GameSnapshot> = {}): GameSnapshot => ({
  id: 'g', white: { id: 'a', name: 'A', rating: 1 }, black: { id: 'b', name: 'B', rating: 1 }, tc: { base: 60_000, inc: 1000 }, rated: false, moves: line(moves),
  clock: clock(), result: null, offers: {}, online: { w: true, b: true }, watchers: 0, chat: [], you: 'w', premoves: [], ...extra,
});
const local = (g: GameSnapshot): Local => ({ id: 'g', game: g, pending: 0, resync: false });
const kinds = (e: { events: { t: string }[] }) => e.events.map((x) => x.t);

describe('optimistic play', () => {
  it('reports our move once and charges the clock', () => {
    const s = local(snap('e2e4 e7e5', { clock: clock(1000, 'w') }));
    const a = playLocal(s, mv('g1f3'), 3000);
    expect(kinds(a)).toEqual(['move']);
    expect(a.send).toEqual([{ t: 'move', gameId: 'g', ply: 3, ...mv('g1f3') }]);
    expect(s.game!.clock).toMatchObject({ w: 59_000, running: 'b', at: 3000 });
    expect(kinds(playLocal(s, mv('d2d4'), 3000))).toEqual([]); // not our turn
    expect(kinds(reduce(s, { t: 'moved', gameId: 'g', ply: 3, move: mv('g1f3'), clock: clock(3100, 'b') }))).toEqual(['change']);
    expect(s.pending).toBe(0);
    expect(kinds(reduce(s, { t: 'moved', gameId: 'g', ply: 4, move: mv('b8c6'), clock: clock(3200, 'w') }))).toEqual(['move']);
    expect(kinds(reduce(s, { t: 'moved', gameId: 'g', ply: 4, move: mv('b8c6'), clock: clock(3200, 'w') }))).toEqual(['change']);
  });
  it('takes a rejected move back', () => {
    const s = local(snap(''));
    playLocal(s, mv('e2e4'), 0);
    expect(kinds(reduce(s, { t: 'game', game: snap('') }))).toEqual(['sync']);
    expect(s.pending).toBe(0);
  });
  it('resends a move lost with the connection, and accepts one that arrived', () => {
    const s = local(snap(''));
    playLocal(s, mv('e2e4'), 0);
    s.resync = true;
    const r = reduce(s, { t: 'game', game: snap('') });
    expect(kinds(r)).toEqual(['change']);
    expect(r.send).toMatchObject([{ t: 'move', ply: 1 }]);
    expect(s.game!.moves).toHaveLength(1);
    s.resync = true;
    expect(kinds(reduce(s, { t: 'game', game: snap('e2e4 e7e5') }))).toEqual(['move']);
    expect(s.pending).toBe(0);
  });
  it('asks again after a gap or a contradiction, and syncs a takeback', () => {
    const s = local(snap('e2e4'));
    expect(reduce(s, { t: 'moved', gameId: 'g', ply: 3, move: mv('d2d4'), clock: clock() }).send).toEqual([{ t: 'open', gameId: 'g' }]);
    expect(reduce(s, { t: 'moved', gameId: 'g', ply: 1, move: mv('d2d4'), clock: clock() }).send).toEqual([{ t: 'open', gameId: 'g' }]);
    expect(kinds(reduce(s, { t: 'game', game: snap('') }))).toEqual(['sync']);
  });
  it('mirrors the premove queue', () => {
    const s = local(snap('e2e4', { premoves: line('d2d4 d4e5') }));
    reduce(s, { t: 'moved', gameId: 'g', ply: 2, move: mv('e7e5'), clock: clock() });
    expect(s.game!.premoves).toHaveLength(2);
    reduce(s, { t: 'moved', gameId: 'g', ply: 3, move: mv('d2d4'), clock: clock() });
    expect(s.game!.premoves).toEqual(line('d4e5'));
    reduce(s, { t: 'moved', gameId: 'g', ply: 4, move: mv('e5d4'), clock: clock() });
    expect(s.game!.premoves).toEqual([]); // d4e5 is now illegal
  });
  it('repeats premoves that may have been lost with the connection', () => {
    const queue = line('d2d4 d4e5'), sent = (r: { send: unknown[] }) => r.send;
    const s: Local = { ...local(snap('e2e4', { you: 'w', premoves: queue })), resync: true, unsure: true };
    expect(sent(reduce(s, { t: 'game', game: snap('e2e4', { you: 'w' }) }))).toEqual([{ t: 'premoves', gameId: 'g', ply: 3, moves: queue }]);
    expect(s.game!.premoves).toEqual(queue);
    s.resync = true; // the opponent moved meanwhile: the first one is due now
    const r = reduce(s, { t: 'game', game: snap('e2e4 e7e5', { you: 'w' }) });
    expect(kinds(r)).toEqual(['move']);
    expect(sent(r)).toEqual([{ t: 'premoves', gameId: 'g', ply: 3, moves: queue }]);
    reduce(s, { t: 'moved', gameId: 'g', ply: 3, move: mv('d2d4'), clock: clock() });
    s.resync = true;
    expect(sent(reduce(s, { t: 'game', game: snap('e2e4 e7e5 d2d4', { you: 'w', premoves: line('d4e5') }) }))).toEqual([]);
  });
  it('is not stopped by an unrelated error while the game is loading', () => {
    const s: Local = { id: 'g', game: null, pending: 0, resync: false };
    expect(kinds(reduce(s, { t: 'error', code: 'seek-gone', message: '' }))).toEqual([]);
    for (const code of ['no-game', 'bad-message', 'internal']) expect(kinds(reduce(s, { t: 'error', code, message: '' }))).toEqual(['error']);
  });
  it('reports the end once', () => {
    const s = local(snap('e2e4')), result = { winner: 'w', reason: 'resign' } as const;
    expect(kinds(reduce(s, { t: 'ended', gameId: 'g', result, clock: clock() }))).toEqual(['end']);
    expect(kinds(reduce(s, { t: 'game', game: snap('e2e4', { result }) }))).toEqual(['change']);
  });
});
it('formats clocks', () => {
  expect([0, 9990, 10_000, 65_000, 3_600_000, -5].map(fmtClock)).toEqual(['0:00.0', '0:09.9', '0:10', '1:05', '1:00:00', '0:00.0']);
});
