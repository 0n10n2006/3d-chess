import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { PieceSymbol } from '../../shared/protocol.ts';
import { contactTime, gaits } from './moves.ts';
import type { AnimCtx } from './types.ts';

const V = (x: number, z: number) => new THREE.Vector3(x, 0, z);
const cases: [PieceSymbol, THREE.Vector3[]][] = [
  ['p', [V(0, -1), V(0, -2), V(1, -1)]], ['n', [V(1, -2), V(-2, 1), V(2, 1)]], ['b', [V(1, 1), V(-7, -7)]],
  ['r', [V(1, 0), V(0, -7)]], ['q', [V(0, 1), V(7, 7), V(-7, 0)]], ['k', [V(0, -1), V(1, 1)]],
];
function setup(piece: PieceSymbol, d: THREE.Vector3, turn: number) {
  const from = V(-0.5, 0.5), to = from.clone().add(d), mover = new THREE.Group(), friend = new THREE.Group(), temps: THREE.Object3D[] = [];
  mover.position.copy(from);
  mover.rotation.y = friend.rotation.y = turn;
  mover.userData.color = friend.userData.color = 'w';
  friend.position.copy(to).x += 1;
  const fx = Object.fromEntries(['burst', 'ring', 'flash', 'shake', 'punchIn', 'slowmo', 'sound', 'haptic'].map((k) => [k, () => {}]));
  const ctx = { ev: { piece }, level: 'full', mover, from, to, bystanders: [friend], fx, own: () => [], temp: (o: THREE.Object3D) => { temps.push(o); return o; } };
  return { from, to, mover, friend, temps, clip: gaits[piece](ctx as unknown as AnimCtx) };
}

describe.each(cases)('gait %s', (piece, moves) => {
  for (const d of moves) for (const turn of [0, Math.PI]) {
    const name = `${d.x},${d.z} turn ${turn.toFixed(1)}`;
    it(`ends exactly on the square: ${name}`, () => {
      for (const fps of [1, 10, 24, 60, 144]) for (const fast of [false, true]) {
        const s = setup(piece, d, turn), k = fast ? s.clip.duration / 0.35 : 1, end = s.clip.duration / k;
        expect(s.clip.duration).toBeGreaterThanOrEqual(0.35);
        expect(s.clip.duration).toBeLessThanOrEqual(0.8);
        for (let t = 0; t < end; t += 1 / fps) s.clip.update(Math.min(s.clip.duration, t * k), k / fps);
        s.clip.update(Math.min(s.clip.duration, end * k), k / fps);
        expect(s.mover.position.toArray()).toEqual(s.to.toArray());
        expect(s.mover.rotation.toArray()).toEqual([0, turn, 0, 'XYZ']);
        expect(s.mover.scale.toArray()).toEqual([1, 1, 1]);
        expect(s.friend.rotation.toArray()).toEqual([0, turn, 0, 'XYZ']);
        expect(s.friend.position.y).toBe(0);
        expect(s.temps.every((o) => !o.visible)).toBe(true);
      }
    });
    it(`stays on its path without jumps: ${name}`, () => {
      const s = setup(piece, d, turn), dir = d.clone().normalize(), n = 400, last = new THREE.Vector3(), q = new THREE.Quaternion();
      let size = 1;
      for (let i = 0; i <= n; i++) {
        s.clip.update((s.clip.duration * i) / n, s.clip.duration / n);
        const p = s.mover.position.clone().sub(s.from), along = p.dot(dir), y = p.y;
        expect(y).toBeGreaterThanOrEqual(0);
        expect(p.setY(0).addScaledVector(dir, -along).length()).toBeLessThan(1e-9);
        if (piece !== 'n') expect(y).toBeLessThan(0.42);
        else if (Math.abs(along / d.length() - 0.5) < 0.28) expect(y).toBeGreaterThan(1);
        if (i) {
          expect(s.mover.position.distanceTo(last)).toBeLessThan(0.12);
          expect(s.mover.quaternion.angleTo(q)).toBeLessThan(0.08);
          expect(Math.abs(s.mover.scale.y - size)).toBeLessThan(0.03);
        } else expect(along).toBe(0);
        last.copy(s.mover.position); q.copy(s.mover.quaternion); size = s.mover.scale.y;
      }
      // A pure function of time: scrubbing back gives the same pose, and contact is really on the square.
      const pose = (t: number) => { s.clip.update(t, 0); return [...s.mover.position.toArray(), ...s.mover.quaternion.toArray(), ...s.mover.scale.toArray()]; };
      const mid = pose(0.2); pose(s.clip.duration); expect(pose(0.2)).toEqual(mid);
      pose(contactTime(piece, d.length()));
      expect(s.mover.position.clone().setY(0).distanceTo(s.to)).toBeLessThan(1e-6);
    });
  }
});
