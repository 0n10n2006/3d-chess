import type { Clip } from './types.ts';
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Progress of t through the window [a, b], as 0..1. */
export const seg = (t: number, a: number, b: number) => (b <= a ? (t >= b ? 1 : 0) : clamp01((t - a) / (b - a)));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const ease = {
  inOut: (k: number) => k * k * (3 - 2 * k),
  in: (k: number) => k * k * k,
  out: (k: number) => 1 - (1 - k) ** 3,
  outBack: (k: number) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2,
  outBounce: (k: number) => {
    const n = 7.5625, d = 2.75;
    if (k < 1 / d) return n * k * k;
    if (k < 2 / d) return n * (k -= 1.5 / d) * k + 0.75;
    if (k < 2.5 / d) return n * (k -= 2.25 / d) * k + 0.9375;
    return n * (k -= 2.625 / d) * k + 0.984375;
  },
};
/** Returns a function that runs `fn` once, the first time t reaches `at`. */
export function cue(at: number, fn: () => void): (t: number) => void {
  let done = false;
  return (t) => { if (!done && t >= at) { done = true; fn(); } };
}
/** Plays clips one after another. Factories run lazily, when their turn comes. */
export function sequence(parts: (() => Clip)[]): Clip & { done(): boolean; advance(dt: number): void } {
  let i = 0, clip: Clip | null = parts[0]?.() ?? null, t = 0;
  const finish = () => { clip?.end?.(); clip = null; };
  return {
    duration: Infinity,
    update() {},
    done: () => clip === null,
    advance(dt) {
      if (!clip) return;
      t += dt;
      clip.update(Math.min(t, clip.duration), dt);
      if (t < clip.duration) return;
      const spill = t - clip.duration;
      finish();
      const next = parts[++i];
      if (next) { clip = next(); t = 0; if (spill > 0) this.advance(spill); }
    },
    end: finish,
  };
}
