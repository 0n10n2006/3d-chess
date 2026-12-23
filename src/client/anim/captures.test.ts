import * as THREE from 'three';
import { expect, test } from 'vitest';
import type { PieceSymbol } from '../../shared/protocol.ts';
import { captures } from './captures.ts';
import { fly, fracture, PARTS } from './shatter.ts';
import type { AnimCtx, Fx } from './types.ts';

const fx = new Proxy({}, { get: () => () => {} }) as Fx;
const piece = (type: PieceSymbol, color: string, at: THREE.Vector3, yaw: number) => {
  const g = new THREE.Group();
  g.userData = { type, color };
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.3, 1, 24, 6).translate(0, 0.5, 0), new THREE.MeshStandardMaterial());
  m.name = 'body';
  g.add(m);
  g.position.copy(at);
  g.rotation.y = yaw;
  return g;
};
function scene(a: PieceSymbol, v: PieceSymbol, color: 'w' | 'b', from: THREE.Vector3, to: THREE.Vector3, victimPos = to) {
  const mover = piece(a, color, from, color === 'b' ? Math.PI + 0.4 : 0.4), victim = piece(v, color === 'w' ? 'b' : 'w', victimPos, 1);
  const near = piece('k', 'w', victimPos.clone().add(new THREE.Vector3(1, 0, 0)), 0), temps: THREE.Object3D[] = [];
  const ctx = {
    ev: { piece: a, color, captured: { piece: v } }, level: 'full', mover, victim, from, to, victimPos, bystanders: [near], fx,
    temp: <T extends THREE.Object3D>(o: T) => { temps.push(o); return o; }, own: () => [],
  } as unknown as AnimCtx;
  return { ctx, mover, victim, near, temps };
}
const at = (x: number, z: number) => new THREE.Vector3(x, 0, z);

test('every takedown lands exactly, clears the victim, and leaves bystanders and stage clean', () => {
  const routes = { p: [[1, -1]], n: [[1, -2], [-2, 1]], b: [[1, 1], [-7, -7]], r: [[0, -1], [7, 0]], q: [[1, 0], [-7, 7], [0, 7]], k: [[1, 0], [-1, 1]] };
  for (const [a, steps] of Object.entries(routes) as [PieceSymbol, number[][]][]) for (const v of 'pnbrq') for (const color of ['w', 'b'] as const) for (const [dx, dz] of steps) {
    const from = at(dx! < 0 ? 3.5 : -3.5, dz! < 0 ? 3.5 : -3.5), to = at(from.x + dx!, from.z + dz!);
    const s = scene(a, v as PieceSymbol, color, from, to), turn = s.mover.rotation.toArray(), clip = captures[a](s.ctx);
    expect(clip.duration).toBeGreaterThan(0.9);
    expect(clip.duration).toBeLessThan(1.8);
    for (let t = 0; t < clip.duration; t += 1 / 30) {
      clip.update(t, 1 / 30);
      expect(Number.isFinite(s.mover.position.lengthSq())).toBe(true);
    }
    clip.update(clip.duration, 1 / 30);
    expect(s.mover.position.toArray()).toEqual(to.toArray());
    expect(s.mover.rotation.toArray()).toEqual(turn);
    expect(s.mover.scale.toArray()).toEqual([1, 1, 1]);
    expect(s.victim.visible).toBe(false);
    expect(s.near.rotation.toArray()).toEqual([0, 0, 0, 'XYZ']);
    clip.end?.();
    expect(s.temps.every((o) => o.children.length === 0)).toBe(true);
  }
});
test('a skip at any moment takes cached meshes off the stage', () => {
  for (const a of 'pnbrqk') for (const stop of [0, 0.3, 0.6, 1]) {
    const s = scene(a as PieceSymbol, 'q', 'w', at(0.5, 0.5), at(1.5, -0.5)), clip = captures[a as PieceSymbol](s.ctx);
    clip.update(stop, 0.1);
    clip.end?.();
    expect(s.temps.every((o) => o.children.length === 0)).toBe(true);
  }
});
test('en passant: the blow falls on victimPos, the pawn lands on to', () => {
  const s = scene('p', 'p', 'w', at(0.5, -0.5), at(-0.5, -1.5), at(-0.5, -0.5)), clip = captures.p(s.ctx);
  clip.update(0.359, 0.1);
  expect(s.mover.position.z).toBeCloseTo(-0.5);
  clip.update(clip.duration, 0.1);
  expect(s.mover.position.toArray()).toEqual([-0.5, 0, -1.5]);
});
test('chunks are closed solids and keep every triangle', () => {
  const g = new THREE.SphereGeometry(0.4, 24, 16).translate(0, 0.5, 0), { meshes } = fracture([{ geometry: g, slot: 'body' }]);
  const { index, attributes } = meshes[0]!.geometry, edges = new Map<string, number>(), used = new Set<number>();
  const key = (i: number) => [attributes.position!.getX(i), attributes.position!.getY(i), attributes.position!.getZ(i)].map((n) => Math.round(n * 1e4)).join();
  expect(index!.count).toBeGreaterThan(g.index!.count);
  for (let i = 0; i < index!.count; i += 3) for (let k = 0; k < 3; k++) {
    const p = index!.getX(i + k), q = index!.getX(i + ((k + 1) % 3)), c = attributes.frag!.getX(p), a = key(p), b = key(q);
    used.add(c);
    if (a !== b) edges.set(c + [a, b].sort().join(), (edges.get(c + [a, b].sort().join()) ?? 0) + 1);
  }
  expect(used.size).toBe(PARTS);
  expect([...edges.values()].filter((n) => n % 2).length).toBe(0);
});
test('chunks bounce on the board and fall past its edge', () => {
  const out = new THREE.Vector3(), f = { p: new THREE.Vector3(0, 0.5, 0), v: new THREE.Vector3(1, 3, 0), rest: 0.05 };
  let low = 9;
  for (let t = 0; t < 4; t += 0.01) { fly(f, at(0, 0), t, out); low = Math.min(low, out.y); }
  expect(low).toBeGreaterThanOrEqual(0.049);
  fly(f, at(4.3, 0), 3, out);
  expect(out.y).toBeLessThan(-1);
});
