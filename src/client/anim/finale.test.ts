import * as THREE from 'three';
import { expect, test } from 'vitest';
import { clearest, gameOver } from './finale.ts';
import type { Fx } from './types.ts';

const fx = new Proxy({}, { get: () => () => {} }) as Fx;
function kings() {
  const scene = new THREE.Scene(), make = (color: string, x: number, z: number) => {
    const g = new THREE.Group();
    g.userData = { type: 'k', color };
    g.position.set(x, 0, z);
    scene.add(g);
    return g;
  };
  return { w: make('w', 0.5, 3.5), b: make('b', 2.5, -3.5) };
}
test('the losing king ends up lying on the board, on his own square', () => {
  const k = kings(), clip = gameOver({ winner: 'w', kings: k, fx });
  for (let t = 0; t <= clip.duration; t += 1 / 60) clip.update(t, 1 / 60);
  clip.update(clip.duration, 0);
  const foot = k.b.localToWorld(new THREE.Vector3()), head = k.b.localToWorld(new THREE.Vector3(0, 1.45, 0));
  expect(head.y).toBeGreaterThan(0.05);
  expect(head.y).toBeLessThan(0.3);
  const middle = foot.lerp(head, 0.5);
  expect(Math.hypot(middle.x - 2.5, middle.z + 3.5)).toBeLessThan(0.15);
  expect(k.w.position.distanceTo(new THREE.Vector3(0.5, 0, 3.5))).toBeLessThan(1e-6);
});
test('he falls where there is room', () => {
  const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1]].map(([x, z]) => new THREE.Vector3(0.5 + x!, 0, 0.5 + z!));
  const d = clearest(new THREE.Vector3(0.5, 0, 0.5), ring, 0.2, 1.4);
  expect(d.x).toBeLessThan(-0.5);
  expect(d.z).toBeLessThan(-0.5);
});
test('a skip restores the stage lighting exactly', () => {
  const k = kings(), scene = k.w.parent as THREE.Scene, sun = new THREE.DirectionalLight(0xfff1de, 2.2);
  scene.background = new THREE.Color(0x0b0a10);
  scene.add(sun);
  const look = () => [sun.color.getHex(), sun.intensity, (scene.background as THREE.Color).getHex(), scene.environmentIntensity];
  const before = look(), clip = gameOver({ winner: 'b', kings: k, fx });
  clip.update(1, 1);
  expect(look()).not.toEqual(before);
  clip.end!();
  expect(look()).toEqual(before);
});
