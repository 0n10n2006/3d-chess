import type * as THREE from 'three';
import type { ClipFactory, Fx } from './types.ts';
import { cue, seg, ease } from './util.ts';

export const check: ClipFactory = ({ king, fx }) => {
  const go = cue(0, () => { fx.sound('check'); fx.ring(king!.position, { color: 0xff3020 }); });
  const x = king!.position.x;
  return { duration: 0.35, update(t) { go(t); king!.position.x = x + Math.sin(t * 60) * 0.04 * (1 - t / 0.35); } };
};
export const checkmate: ClipFactory = ({ king, fx }) => {
  const go = cue(0, () => { fx.sound('mate'); fx.punchIn(king!.position); });
  return { duration: 1.6, update(t) { go(t); king!.rotation.z = (Math.PI / 2) * ease.outBounce(seg(t, 0.4, 1.5)); } };
};
/** Shown after the game ends for any reason other than mate. `kings` are both kings. */
export interface EndScene { winner: 'w' | 'b' | null; kings: { w: THREE.Object3D; b: THREE.Object3D }; fx: Fx }
export const gameOver = ({ winner, kings, fx }: EndScene) => {
  const go = cue(0, () => fx.sound(winner ? 'mate' : 'draw'));
  const loser = winner && kings[winner === 'w' ? 'b' : 'w'];
  return { duration: 1, update(t: number) { go(t); if (loser) loser.rotation.z = (Math.PI / 2) * ease.outBounce(t); } };
};
