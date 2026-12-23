/** Server time in epoch ms that never jumps, plus timers. Tests replace this. */
export interface Time { now(): number; after(ms: number, fn: () => void): () => void }

export const realTime: Time = {
  now: () => Math.round(performance.timeOrigin + performance.now()),
  after(ms, fn) {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
};
