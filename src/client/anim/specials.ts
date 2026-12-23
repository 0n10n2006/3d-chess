import type { ClipFactory } from './types.ts';
import { cue, ease, seg } from './util.ts';

export const castle: ClipFactory = ({ mover, rook, from, to, rookFrom, rookTo, fx }) => {
  const duration = 0.7, end = cue(duration, () => fx.sound('castle'));
  return {
    duration,
    update(t) {
      mover.position.lerpVectors(from, to, ease.inOut(seg(t, 0, 0.45)));
      const k = ease.inOut(seg(t, 0.2, duration));
      rook!.position.lerpVectors(rookFrom!, rookTo!, k);
      rook!.position.y = Math.sin(k * Math.PI) * 1.2;
      end(t);
    },
  };
};
/** Runs after the pawn has arrived (and after any capture). The pawn is `mover`, at `to`. */
export const promote: ClipFactory = ({ mover, promoted, to, fx }) => {
  const duration = 0.6, start = cue(0, () => { fx.sound('promote'); fx.flash(to); fx.burst(to, { glow: true }); });
  return {
    duration,
    update(t) {
      start(t);
      mover.scale.setScalar(Math.max(0.001, 1 - seg(t, 0, 0.25)));
      promoted!.visible = t > 0.2;
      promoted!.scale.setScalar(Math.max(0.001, ease.outBack(seg(t, 0.2, duration))));
    },
  };
};
/** Replaces the capture clip when ev.captured.enPassant. Undefined means: use the pawn's normal capture. */
export const enPassant: ClipFactory | undefined = undefined;
