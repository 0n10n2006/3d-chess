import type { MoveInput } from '../shared/protocol.ts';

/** One principal variation. `cp` is centipawns for the side to move; mates are folded in near ±10000 so lines can be compared. */
export interface Line { cp: number; mate?: number; depth: number; pv: string[] }
export interface SearchOptions {
  startFen?: string;
  moves?: MoveInput[]; // full history, so the engine sees repetitions
  nodes?: number;
  depth?: number;
  movetime: number; // always bounded, so a search that never answers can be recognised
  multipv?: number;
  /** Play like a human of this rating (1320 to 3190). Leave out for full strength. */
  elo?: number;
  signal?: AbortSignal;
  onInfo?: (lines: Line[]) => void;
}
export interface SearchResult { best: string | null; lines: Line[] }
export class EngineError extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) { super(message); this.name = 'EngineError'; this.retry = retry; }
}

export const engineSupported = () => typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
export const uci = (m: MoveInput) => m.from + m.to + (m.promotion ?? '');
export const fromUci = (s: string) => ({ from: s.slice(0, 2), to: s.slice(2, 4), ...(s[4] && { promotion: s[4] }) }) as MoveInput;
export const mateCp = (n: number) => (n > 0 ? 10_000 - n : -10_000 - n);

/** Reads an "info" line, or null if it holds no exact score. */
export function parseInfo(text: string): { index: number; line: Line } | null {
  const m = /^info depth (\d+) .*?multipv (\d+) score (cp|mate) (-?\d+)( lowerbound| upperbound)?.*? pv (.+)$/.exec(text);
  if (!m || m[5]) return null;
  const n = Number(m[4]), mate = m[3] === 'mate';
  return { index: Number(m[2]) - 1, line: { cp: mate ? mateCp(n) : n, ...(mate && { mate: n }), depth: Number(m[1]), pv: m[6]!.trim().split(' ') } };
}

const START_MS = 60_000, STOP_MS = 5_000, IDLE_MS = 45_000;
let worker: Worker | null = null;
let ready: Promise<Worker> | null = null;
let tail: Promise<unknown> = Promise.resolve(); // searches run strictly one after another
let waiting = 0, idle: ReturnType<typeof setTimeout> | undefined;
let onLine: (text: string) => void = () => {}, onCrash: (e: EngineError) => void = () => {};

function shutDown() {
  clearTimeout(idle);
  worker?.terminate();
  worker = ready = null;
}
function start(): Promise<Worker> {
  return (ready ??= new Promise<Worker>((resolve, reject) => {
    if (!engineSupported()) throw new EngineError('This browser cannot run the chess engine.', false);
    const w = (worker = new Worker(`${import.meta.env.BASE_URL}engine/worker.js#stockfish-19-lite-single.wasm`));
    const fail = (e: EngineError) => { if (worker !== w) return; clearTimeout(timer); shutDown(); reject(e); onCrash(e); };
    const timer = setTimeout(() => fail(new EngineError('The chess engine took too long to load. Check your connection.', true)), START_MS);
    const broken = (why: string) =>
      fail(/memory|RangeError|allocat/i.test(why) ? new EngineError('This device is short of memory for the chess engine. Close other tabs and try again.', true)
        : /WebAssembly|CompileError|LinkError/.test(why) ? new EngineError('This browser cannot run the chess engine.', false)
        : new EngineError('The chess engine stopped or did not load. Check your connection and try again.', true));
    w.onerror = (e) => { e.preventDefault?.(); broken(e.message ?? ''); };
    w.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      if (data.startsWith('failed ')) broken(data); else if (data === 'uciok') { clearTimeout(timer); resolve(w); } else onLine(data);
    };
    w.postMessage('uci');
  }).catch((e) => { ready = null; throw e; }));
}

const aborted = () => new DOMException('Search cancelled', 'AbortError');
export const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';

/** Searches one position. Cancelling through `signal` rejects with AbortError; the next search waits until the engine has really stopped. */
export function search(o: SearchOptions): Promise<SearchResult> {
  waiting++;
  clearTimeout(idle);
  const run = tail.then(() => one(o));
  tail = run.catch(() => {}).then(() => { if (!--waiting) idle = setTimeout(shutDown, IDLE_MS); });
  const { signal } = o;
  if (!signal) return run;
  // The caller hears about a cancel at once, even while an earlier search is still ending.
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    run.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function one(o: SearchOptions): Promise<SearchResult> {
  if (o.signal?.aborted) throw aborted();
  const w = await start();
  if (o.signal?.aborted) throw aborted();
  return new Promise((resolve, reject) => {
    const lines: Line[] = [];
    let timer: ReturnType<typeof setTimeout>;
    /** A sleeping phone wakes timers and worker together, so a silent engine gets one more chance to speak. */
    const watch = (ms: number, again = true) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (again) return watch(3000, false);
        const e = new EngineError('The chess engine stopped answering. Try again.', true);
        shutDown();
        finish(() => reject(e));
      }, ms);
    };
    const stop = () => { w.postMessage('stop'); watch(STOP_MS); };
    const finish = (then: () => void) => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', stop);
      onLine = onCrash = () => {};
      then();
    };
    onCrash = (e) => finish(() => reject(e));
    onLine = (text) => {
      if (text.startsWith('bestmove')) {
        const best = text.split(' ')[1]!;
        return finish(() => (o.signal?.aborted ? reject(aborted()) : resolve({ best: best === '(none)' ? null : best, lines: lines.filter(Boolean) })));
      }
      const info = parseInfo(text);
      if (!info || o.signal?.aborted) return;
      lines[info.index] = info.line;
      o.onInfo?.(lines.filter(Boolean));
    };
    o.signal?.addEventListener('abort', stop, { once: true });
    // Every option is set every time, so a weak bot can never leak into the review.
    const set = (name: string, value: string | number | boolean) => w.postMessage(`setoption name ${name} value ${value}`);
    set('MultiPV', o.multipv ?? 1);
    set('Skill Level', 20);
    set('UCI_LimitStrength', !!o.elo);
    if (o.elo) set('UCI_Elo', o.elo);
    w.postMessage(`position ${o.startFen ? `fen ${o.startFen}` : 'startpos'}${o.moves?.length ? ` moves ${o.moves.map(uci).join(' ')}` : ''}`);
    w.postMessage(`go movetime ${Math.max(1, Math.round(o.movetime))}${o.nodes ? ` nodes ${o.nodes}` : ''}${o.depth ? ` depth ${o.depth}` : ''}`);
    watch(o.movetime + STOP_MS);
  });
}
