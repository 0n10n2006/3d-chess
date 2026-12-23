import type { ClipFactory, GaitMap } from './types.ts';
import { cue, ease } from './util.ts';

const glide: ClipFactory = ({ mover, from, to, ev, fx }) => {
  const dist = from.distanceTo(to), duration = 0.3 + dist * 0.05, hop = ev.piece === 'n' ? 1.3 : 0.12;
  const land = cue(duration, () => fx.sound('land'));
  return {
    duration,
    update(t) {
      const k = ease.inOut(t / duration);
      mover.position.lerpVectors(from, to, k);
      mover.position.y = Math.sin(k * Math.PI) * hop;
      land(t);
    },
  };
};
export const gaits: GaitMap = { p: glide, n: glide, b: glide, r: glide, q: glide, k: glide };
