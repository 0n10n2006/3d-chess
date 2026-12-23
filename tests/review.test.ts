import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { judge, playerAccuracy, scoreText, winPct, type Eval } from '../src/client/review/analysis.ts';
import { importText, readFen, toPgn } from '../src/client/review/notation.ts';
import { applyMove, replay } from '../src/shared/rules.ts';
vi.mock('../src/client/review/board.ts', () => ({ MarkedStage: class {}, other: (c: string) => (c === 'w' ? 'b' : 'w') }));
const { choose, fresh, isRight, score } = await import('../src/client/review/puzzles.ts');
import type { Puzzle } from '../src/client/review/puzzles.ts';

const ev = (cp: number, best = 'a2a3', extra: Partial<Eval> = {}): Eval => ({ cp, depth: 10, pv: [best], ...extra });
const white = { color: 'w', from: 'e2', to: 'e4', mate: false } as const, black = { color: 'b', from: 'e7', to: 'e5', mate: false } as const;

test('labels follow the loss in winning chances, for both sides', () => {
  expect(winPct(0)).toBe(50);
  expect(judge(ev(0, 'e2e4'), ev(-500), white)).toMatchObject({ label: 'best', loss: 0 });
  expect(judge(ev(0), ev(0), white).label).toBe('excellent');
  expect(judge(ev(0), ev(-300), white).label).toBe('blunder');
  expect(judge(ev(0), ev(300), black).label).toBe('blunder');
  expect(judge(ev(0), ev(-300), black)).toMatchObject({ label: 'excellent', loss: 0 });
  expect(judge(ev(0), ev(-80), white).label).toBe('inaccuracy');
  expect(judge(ev(1500), ev(1100), white).label).toBe('excellent'); // still completely winning
  expect(judge(ev(300), ev(10_000), { ...white, mate: true }).label).toBe('best');
});
test('accuracy counts only that player, and blunders weigh heavily', () => {
  const events = replay([{ from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' }, { from: 'g1', to: 'f3' }]).events;
  const j = [judge(ev(0, 'e2e4'), ev(0), white), judge(ev(0), ev(900), black), judge(ev(0, 'e2e4'), ev(0), white)];
  expect(playerAccuracy(events, j, 'w')).toBeCloseTo(100, 0);
  expect(playerAccuracy(events, j, 'b')).toBeLessThan(25);
  expect(playerAccuracy([], [], 'w')).toBeNull();
  expect([scoreText(ev(135)), scoreText(ev(-9997, '', { mate: -3 })), scoreText(ev(10_000, '', { over: 'Checkmate' }))]).toEqual(['+1.4', '−M3', '1-0']);
});
test('imports PGN with comments, variations and headers, and writes it back', () => {
  const g = importText('[White "Ann \\"A\\""]\n[Black "Bo"]\n[WhiteElo "1500"]\n\n1. e4 {best} e5 (1... c5 2. Nf3) 2. Nf3 $1 Nc6 3. Bb5 1/2-1/2\n\n[Event "Second"]\n\n1. d4 *');
  expect(g.moves).toHaveLength(5);
  expect(g.white.rating).toBe(1500);
  expect(toPgn(g)).toMatch(/3\. Bb5 1\/2-1\/2$/);
});
test('a position with Black to move survives a round trip', () => {
  const fen = '4k3/4p3/8/8/8/8/4P3/4K3 b - - 0 1', g = importText(fen);
  expect(g.startFen).toBe(fen);
  const back = importText(toPgn({ ...g, moves: [{ from: 'e7', to: 'e5' }] }));
  expect(back).toMatchObject({ startFen: fen, moves: [{ from: 'e7', to: 'e5' }] });
});
test('bad input gets a plain message', () => {
  for (const s of ['', 'hello', '1. e4 e4', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1', '[White "x"]\n\n*']) expect(() => importText(s), s).toThrow(/^[A-Z][^{}]+\.$/);
  expect(() => readFen('4k3/8/8/8/8/8/8/4R1K1 w - - 0 1')).toThrow('still in check');
  expect(() => readFen('4k3/8/8/8/QQQQQQQQ/QQQQQQQQ/8/4K3 w - - 0 1')).toThrow('more pieces');
});

const file = JSON.parse(readFileSync('public/puzzles.json', 'utf8')) as { licence: string; puzzles: Puzzle[] }, all = file.puzzles;
test('every puzzle is legal, starts with the opponent and ends with the solver', () => {
  expect(file.licence).toContain('CC0');
  expect(all).toHaveLength(200);
  expect(new Set(all.map((p) => p.id)).size).toBe(200);
  for (const p of all) {
    const moves = p.moves.split(' ').map((s) => ({ from: s.slice(0, 2), to: s.slice(2, 4), ...(s[4] && { promotion: s[4] }) })) as never[];
    expect(moves.length % 2, p.id).toBe(0);
    const { events } = replay(moves, p.fen);
    if (p.themes.includes('mate')) expect(events.at(-1)!.mate, p.id).toBe(true);
    expect(p.moves.split(' ').some((m, i) => i % 2 && /[rbn]$/.test(m.slice(4))), p.id).toBe(false); // auto-queen must never spoil one
  }
  for (let r = 600; r < 2200; r += 100) expect(all.filter((p) => p.rating >= r && p.rating < r + 100).length).toBeGreaterThan(10);
  expect(new Set(all.flatMap((p) => p.themes)).size).toBeGreaterThan(30);
});
test('any mate solves a puzzle', () => {
  const { chess } = replay([], '6k1/5ppp/8/8/8/8/8/QR4K1 w - - 0 1');
  expect(isRight(applyMove(chess, { from: 'b1', to: 'b8' })!, 'a1a8')).toBe(true);
  expect(isRight(applyMove(replay([]).chess, { from: 'e2', to: 'e4' })!, 'd2d4')).toBe(false);
});
test('puzzle rating, streak and choice', () => {
  const p = all[100]!, won = score(fresh(), p, 'solved'), lost = score(won, all[0]!, 'failed');
  expect(won).toMatchObject({ streak: 1, best: 1, played: 1, seen: [p.id] });
  expect(won.rating).toBeGreaterThan(1000);
  expect(lost).toMatchObject({ streak: 0, best: 1 });
  expect(lost.rating).toBeLessThan(won.rating);
  expect(score(won, p, 'hinted')).toMatchObject({ rating: won.rating, streak: 1 });
  let me = fresh();
  for (let i = 0; i < 450; i++) { const next = choose(all, me); expect(next.id).not.toBe(me.seen.at(-1)); me = score(me, next, 'hinted'); }
  expect(new Set(me.seen).size).toBe(200);
});
