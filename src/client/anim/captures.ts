import { gaits } from './moves.ts';
import type { ClipFactory, GaitMap } from './types.ts';
import { cue, seg } from './util.ts';

const basic: ClipFactory = (ctx) => {
  const walk = gaits[ctx.ev.piece](ctx), { victim, fx, victimPos } = ctx, hitAt = walk.duration * 0.75;
  const hit = cue(hitAt, () => { fx.sound('shatter'); fx.burst(victimPos!, { count: 60, glow: true }); fx.shake(0.06); });
  return {
    duration: walk.duration + 0.15,
    update(t, dt) {
      walk.update(Math.min(t, walk.duration), dt);
      hit(t);
      victim!.scale.setScalar(Math.max(0.001, 1 - seg(t, hitAt, walk.duration + 0.15)));
    },
    end: () => walk.end?.(),
  };
};
export const captures: GaitMap = { p: basic, n: basic, b: basic, r: basic, q: basic, k: basic };
