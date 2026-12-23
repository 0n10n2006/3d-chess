import { beforeEach, expect, test, vi } from 'vitest';
import { mateCp, parseInfo } from '../src/client/engine.ts';

/** Just enough Stockfish: remembers what it was sent and answers `stop` a little later, as the real one does. */
class FakeWorker {
  static made: FakeWorker[] = [];
  static broken: string | null = null;
  sent: string[] = [];
  onmessage: (e: { data: string }) => void = () => {};
  onerror: (e: { message: string }) => void = () => {};
  dead = false;
  constructor() { FakeWorker.made.push(this); }
  say(s: string) { if (!this.dead) this.onmessage({ data: s }); }
  terminate() { this.dead = true; }
  postMessage(s: string) {
    this.sent.push(s);
    if (s === 'uci') setTimeout(() => (FakeWorker.broken ? this.onerror({ message: FakeWorker.broken }) : this.say('uciok')), 1);
    if (s === 'stop') setTimeout(() => this.say('bestmove a2a3'), 5);
  }
  get gos() { return this.sent.filter((x) => x.startsWith('go')).length; }
}
beforeEach(() => { FakeWorker.made = []; FakeWorker.broken = null; vi.resetModules(); vi.stubGlobal('Worker', FakeWorker); });
const load = () => import('../src/client/engine.ts');

test('reads exact scores only', () => {
  expect(parseInfo('info depth 9 seldepth 12 multipv 2 score cp -31 nodes 5 nps 5 hashfull 0 time 1 pv e7e5 g1f3')).toEqual({ index: 1, line: { cp: -31, depth: 9, pv: ['e7e5', 'g1f3'] } });
  expect(parseInfo('info depth 9 seldepth 12 multipv 1 score mate -2 nodes 5 pv e7e5')!.line).toMatchObject({ mate: -2, cp: -9998 });
  expect(parseInfo('info depth 9 seldepth 12 multipv 1 score cp 40 lowerbound nodes 5 pv e7e5')).toBeNull();
  expect(mateCp(1)).toBeGreaterThan(mateCp(3));
});
test('a cancelled search rejects at once, and the next one waits for the engine to stop', async () => {
  const { search } = await load(), a = new AbortController(), first = search({ movetime: 1000, signal: a.signal });
  await vi.waitFor(() => expect(FakeWorker.made[0]?.gos).toBe(1));
  const w = FakeWorker.made[0]!, second = search({ movetime: 1000, elo: 1320 });
  a.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(w.gos).toBe(1);
  await vi.waitFor(() => expect(w.gos).toBe(2));
  w.say('info depth 3 seldepth 3 multipv 1 score cp 12 nodes 5 pv e2e4');
  w.say('bestmove e2e4');
  expect(await second).toEqual({ best: 'e2e4', lines: [{ cp: 12, depth: 3, pv: ['e2e4'] }] });
  expect(w.sent).toContain('setoption name UCI_Elo value 1320');
  expect(FakeWorker.made).toHaveLength(1);
});
test('a search cancelled while queued never starts', async () => {
  const { search } = await load(), a = new AbortController();
  void search({ movetime: 1000 }).catch(() => {});
  const queued = search({ movetime: 1000, signal: a.signal });
  a.abort();
  await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(FakeWorker.made[0]?.gos).toBe(1));
  FakeWorker.made[0]!.say('bestmove e2e4');
  await new Promise((r) => setTimeout(r, 10));
  expect(FakeWorker.made[0]!.gos).toBe(1);
});
test('failures are explained, and a retry starts a new engine', async () => {
  const { search } = await load();
  FakeWorker.broken = 'RangeError: WebAssembly.Memory(): could not allocate memory';
  await expect(search({ movetime: 10 })).rejects.toMatchObject({ name: 'EngineError', retry: true, message: expect.stringContaining('memory') });
  expect(FakeWorker.made[0]!.dead).toBe(true);
  FakeWorker.broken = null;
  const again = search({ movetime: 1000 });
  await vi.waitFor(() => expect(FakeWorker.made[1]?.gos).toBe(1));
  FakeWorker.made[1]!.say('bestmove e2e4');
  expect((await again).best).toBe('e2e4');
});
test('a failed download is reported without waiting for the time limit', async () => {
  const { search } = await load(), s = search({ movetime: 10 });
  await vi.waitFor(() => expect(FakeWorker.made).toHaveLength(1));
  FakeWorker.made[0]!.say('failed TypeError: Load failed');
  await expect(s).rejects.toMatchObject({ retry: true, message: expect.stringContaining('connection') });
});
test('no WebAssembly means a clear answer that is not worth retrying', async () => {
  vi.stubGlobal('Worker', undefined);
  await expect((await load()).search({ movetime: 10 })).rejects.toMatchObject({ retry: false });
});
