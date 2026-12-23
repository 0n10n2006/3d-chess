import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MoveInput } from '../src/shared/protocol.ts';
import type { GameSession, SessionEvent } from '../src/client/session/types.ts';

const engine = vi.hoisted(() => ({ reply: [] as string[], cp: 0, searches: 0 }));
vi.mock('../src/client/engine.ts', async (real) => ({
  ...(await real<object>()),
  engineSupported: () => true,
  search: ({ signal, movetime }: { signal: AbortSignal; movetime: number }) => new Promise((resolve, reject) => {
    engine.searches++;
    signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
    setTimeout(() => { const best = engine.reply.shift()!; resolve({ best, lines: [{ cp: engine.cp, depth: 5, pv: [best] }] }); }, Math.min(100, movetime));
  }),
}));
const { acceptsDraw, budgets, createBotSession, GameTime, pickHuman } = await import('../src/client/session/bot.ts');

const me = { id: 'me', name: 'Ann', rating: 1200 }, blitz = { base: 60_000, inc: 1000 }, untimed = { base: 0, inc: 0 };
const mv = (s: string) => ({ from: s.slice(0, 2), to: s.slice(2, 4) }) as MoveInput;
let events: SessionEvent[] = [], open: GameSession[] = [];
function begin(color: 'w' | 'b', tc = blitz) {
  const s = createBotSession({ level: 8, color, tc, me });
  open.push(s);
  events = [];
  s.on((e) => events.push(e));
  return s;
}
const line = (s: GameSession) => s.game!.moves.map((m) => m.from + m.to).join(' ');
beforeEach(() => {
  vi.useFakeTimers();
  const box = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => box.set(k, v), removeItem: (k: string) => box.delete(k) });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('document', { hidden: false, addEventListener() {} });
  Object.assign(engine, { reply: ['e7e5', 'b8c6', 'g8f6', 'f8c5', 'd7d6'], cp: 0, searches: 0 });
});
afterEach(() => { for (const s of open) s.close(); open = []; vi.useRealTimers(); });

test('replies once, and clocks start after each side has moved', async () => {
  const s = begin('w');
  await vi.advanceTimersByTimeAsync(50_000); // reading the board costs nothing
  s.move(mv('e2e4'));
  await vi.advanceTimersByTimeAsync(4000);
  expect(line(s)).toBe('e2e4 e7e5');
  expect(events.filter((e) => e.t === 'move')).toHaveLength(2);
  expect(s.game!.clock).toMatchObject({ running: 'w', b: 60_000 });
  await vi.advanceTimersByTimeAsync(5000);
  s.move(mv('g1f3'));
  expect(s.game!.clock.w).toBeLessThan(57_100);
  expect(s.game!.clock.w).toBeGreaterThan(50_000);
});
test('the player can run out of time', async () => {
  const s = begin('w');
  s.move(mv('e2e4'));
  await vi.advanceTimersByTimeAsync(70_000);
  expect(s.game!.result).toEqual({ winner: 'b', reason: 'timeout' });
  expect(events.at(-1)!.t).toBe('end');
});
test('takeback while it thinks undoes one move and drops the reply; afterwards it undoes two', async () => {
  const s = begin('w');
  s.move(mv('e2e4'));
  s.offer('takeback', 'offer');
  await vi.advanceTimersByTimeAsync(5000);
  expect(line(s)).toBe('');
  s.move(mv('d2d4'));
  await vi.advanceTimersByTimeAsync(5000);
  expect(line(s)).toMatch(/^d2d4 \w+$/);
  s.offer('takeback', 'offer');
  expect(line(s)).toBe('');
  expect(events.at(-1)!.t).toBe('sync');
});
test('premoves are played at once, and an impossible one is dropped', async () => {
  const s = begin('w');
  s.move(mv('e2e4'));
  s.setPremoves([mv('g1f3'), mv('a1a5')]);
  await vi.advanceTimersByTimeAsync(9000);
  expect(line(s)).toBe('e2e4 e7e5 g1f3 b8c6');
  expect(s.game!.premoves).toEqual([]);
});
test('survives a refresh with colour, moves and clocks; a finished game does not come back', async () => {
  const a = begin('b');
  engine.reply = ['e2e4', 'g1f3', 'f1c4'];
  await vi.advanceTimersByTimeAsync(4000);
  a.move(mv('e7e5'));
  await vi.advanceTimersByTimeAsync(9000);
  const id = a.game!.id, left = a.game!.clock.b;
  a.close();
  await vi.advanceTimersByTimeAsync(3_600_000);
  const b = begin('b');
  expect(b.game).toMatchObject({ id, you: 'b' });
  expect(line(b)).toBe('e2e4 e7e5 g1f3');
  expect(Math.abs(b.game!.clock.b - left)).toBeLessThan(50);
  b.resign();
  expect(b.game!.result).toEqual({ winner: 'w', reason: 'resign' });
  b.close();
  expect(begin('b').game!.id).not.toBe(id);
});
test('rematch swaps colours', async () => {
  const s = begin('w');
  s.move(mv('e2e4'));
  await vi.advanceTimersByTimeAsync(4000);
  s.resign();
  engine.reply = ['d2d4'];
  s.offer('rematch', 'offer');
  expect(s.game).toMatchObject({ you: 'b', result: null, moves: [] });
  await vi.advanceTimersByTimeAsync(4000);
  expect(line(s)).toBe('d2d4');
});
test('answers draw offers by its own judgement', async () => {
  const s = begin('w', untimed);
  engine.cp = 300;
  s.move(mv('e2e4'));
  await vi.advanceTimersByTimeAsync(4000);
  s.offer('draw', 'offer');
  await vi.advanceTimersByTimeAsync(1000);
  expect(s.game!.offers.draw).toBeUndefined();
  expect(events.at(-1)).toMatchObject({ t: 'error', message: expect.stringContaining('play on') });
  engine.cp = -400;
  s.move(mv('g1f3'));
  s.offer('draw', 'offer');
  await vi.advanceTimersByTimeAsync(4000);
  expect(s.game!.result).toEqual({ winner: null, reason: 'agreement' });
  expect([acceptsDraw(null, 80), acceptsDraw(10, 20), acceptsDraw(10, 70)]).toEqual([false, false, true]);
});
test('thinking can never use up the clock', () => {
  let left = 60_000;
  for (let i = 0; i < 400; i++) { const b = budgets(left, { base: 60_000, inc: 0 }, i + 10); expect(b.total).toBeLessThan(left); left -= b.total; }
  expect(left).toBeGreaterThan(0);
  let real = 0;
  const t = new GameTime(1000, () => real);
  t.allow(500);
  real = 90_000;
  expect(t.now()).toBe(1500);
  t.allow(Infinity);
  real += 10;
  expect(t.now()).toBe(1510);
});
test('weak levels choose sensible moves, never the terrible one', () => {
  const lines = [['a', 50], ['b', 20], ['c', -90], ['d', -900]].map(([m, cp]) => ({ cp: cp as number, depth: 5, pv: [m as string] })), h = { width: 4, slip: 100, worst: 300, seesMate: 1 }, seen: Record<string, number> = {};
  for (let i = 0; i < 1000; i++) { const m = pickHuman(lines, h, () => i / 1000); seen[m] = (seen[m] ?? 0) + 1; }
  expect(seen.d).toBeUndefined();
  expect(seen.a).toBeGreaterThan(seen.c!);
  expect(seen.c).toBeGreaterThan(50);
});
