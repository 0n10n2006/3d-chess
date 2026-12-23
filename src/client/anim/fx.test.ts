import * as THREE from 'three';
import { expect, test } from 'vitest';
import { FxSystem } from './fx.ts';

const make = (level: 'full' | 'fast' = 'full') => new FxSystem({ scene: new THREE.Scene(), settings: () => ({ sound: false, volume: 0, haptics: false, level }) });
const at = new THREE.Vector3(3, 0, 3);
const rest = (fx: FxSystem) => expect([fx.camera.zoom, fx.camera.orbit, fx.camera.shake.length(), fx.timeScale]).toEqual([0, 0, 0, 1]);

test('overlapping slow motion keeps the slowest speed and always recovers', () => {
  const fx = make();
  fx.slowmo(0.3, 1);
  fx.slowmo(0.6, 0.2);
  fx.update(0.5);
  expect(fx.timeScale).toBeCloseTo(0.3);
  fx.update(0.6);
  expect(fx.timeScale).toBe(1);
});
test('camera moves are continuous when punches overlap, and end at rest', () => {
  const fx = make(), last = new THREE.Vector3(), now = new THREE.Vector3();
  fx.punchIn(at, { life: 1 });
  for (let i = 0; i < 180; i++) {
    if (i === 30) fx.punchIn(at.clone().negate(), { life: 1.5, zoom: 0.4 });
    fx.update(1 / 60);
    now.copy(fx.camera.focus).multiplyScalar(fx.camera.zoom);
    expect(now.distanceTo(last)).toBeLessThan(0.25);
    last.copy(now);
  }
  rest(fx);
});
test('clear removes everything at once', () => {
  const fx = make();
  fx.burst(at); fx.ring(at); fx.flash(at); fx.shake(0.2); fx.punchIn(at); fx.slowmo(0.2, 2);
  fx.update(0.1);
  fx.clear();
  rest(fx);
  fx.update(0.016);
  rest(fx);
});
test('fast level never moves the camera or bends time', () => {
  const fx = make('fast');
  fx.shake(0.2); fx.punchIn(at); fx.slowmo(0.2, 2);
  fx.update(0.1);
  rest(fx);
});
