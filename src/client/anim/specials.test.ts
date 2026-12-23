import * as THREE from 'three';
import { expect, test, vi } from 'vitest';
import { castle, enPassant, promote } from './specials.ts';
import type { AnimCtx, Clip, ClipFactory, Fx } from './types.ts';

vi.setConfig({ testTimeout: 30_000 }); // other builds may be hogging the machine
const noop = () => {};
const fx: Fx = { burst: noop, ring: noop, flash: noop, shake: noop, punchIn: noop, slowmo: noop, sound: noop, haptic: noop };
const shared = new THREE.MeshStandardMaterial({ emissive: 0x204060, emissiveIntensity: 0.6 });
const look = (m: THREE.MeshStandardMaterial) => [m.emissive.getHex(), m.emissiveIntensity, m.opacity, m.transparent, m.depthWrite];
const ORIGINAL = look(shared);

function setup(black: boolean, ev: object, squares: Record<string, [number, number]>) {
  const flip = black ? -1 : 1, temps: THREE.Object3D[] = [], owned = new Set<THREE.Object3D>();
  const pos = Object.fromEntries(Object.entries(squares).map(([k, [x, z]]) => [k, new THREE.Vector3(x, 0, z * flip)]));
  const piece = (p: THREE.Vector3) => {
    const g = new THREE.Group(), m = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 0.8).translate(0, 0.4, 0), shared);
    m.name = 'body';
    m.castShadow = true;
    g.add(m);
    g.position.copy(p);
    g.rotation.y = black ? Math.PI : 0;
    return g;
  };
  const ctx = {
    ev, level: 'full', fx, bystanders: [piece(new THREE.Vector3(0, 0, 0)), piece(pos.to!.clone().setX(pos.to!.x - 1))], ...pos, mover: piece(pos.start ?? pos.from!),
    victim: pos.victimPos && piece(pos.victimPos), rook: pos.rookFrom && piece(pos.rookFrom), promoted: pos.start && piece(pos.to!),
    temp: (o: THREE.Object3D) => { temps.push(o); return o; },
    own: (p: THREE.Object3D) => p.children.map((c) => {
      const m = c as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      if (!owned.has(p)) m.material = m.material.clone();
      owned.add(p);
      return m.material;
    }),
  } as unknown as AnimCtx;
  if (ctx.promoted) ctx.promoted.visible = false;
  return { ctx, temps };
}

const cases: [string, ClipFactory, object, Record<string, [number, number]>][] = [
  ['castle k', castle, { castle: { side: 'k' } }, { from: [0.5, 3.5], to: [2.5, 3.5], rookFrom: [3.5, 3.5], rookTo: [1.5, 3.5] }],
  ['castle q', castle, { castle: { side: 'q' } }, { from: [0.5, 3.5], to: [-1.5, 3.5], rookFrom: [-3.5, 3.5], rookTo: [-0.5, 3.5] }],
  ['en passant', enPassant!, {}, { from: [0.5, -0.5], to: [-0.5, -1.5], victimPos: [-0.5, -0.5] }],
  ...(['q', 'r', 'b', 'n'] as const).map((p): (typeof cases)[number] =>
    [`promote ${p}`, promote, { promotion: p }, { from: [-3.5, -2.5], start: [-3.5, -3.5], to: [-3.5, -3.5] }]),
];
const all = cases.flatMap(([name, ...rest]) => [false, true].map((black) => [`${name} ${black ? 'black' : 'white'}`, black, ...rest] as const));

function expectAt(o: THREE.Object3D, p: THREE.Vector3, black: boolean) {
  expect(o.position.toArray()).toEqual(p.toArray());
  expect(o.rotation.toArray()).toEqual([0, black ? Math.PI : 0, 0, 'XYZ']);
  expect(o.scale.toArray()).toEqual([1, 1, 1]);
  expect(o.visible).toBe(true);
}
const play = (clip: Clip, dt: number) => {
  for (let t = 0; t < clip.duration;) { t += dt; clip.update(Math.min(t, clip.duration), dt); }
};

test.each(all)('%s ends exactly right at any frame rate', (_, black, make, ev, squares) => {
  const runs: ((c: Clip) => void)[] = [
    (c) => play(c, 1 / 144), (c) => play(c, 1 / 60), (c) => play(c, 1 / 17), (c) => play(c, 9),
    (c) => { const k = c.duration / 0.35; play({ duration: 0.35, update: (t, dt) => c.update(Math.min(c.duration, t * k), dt * k) }, 1 / 60); },
  ];
  for (const run of runs) {
    const { ctx, temps } = setup(black, ev, squares), clip = make(ctx);
    run(clip);
    clip.end?.();
    expectAt(ctx.promoted ?? ctx.mover, ctx.to, black);
    if (ctx.promoted) expect(ctx.mover.visible).toBe(false);
    if (ctx.rook) expectAt(ctx.rook, ctx.rookTo!, black);
    if (ctx.victim) expect(ctx.victim.visible).toBe(false);
    for (const b of ctx.bystanders) expect(b.position.y).toBe(0);
    for (const o of [ctx.mover, ctx.promoted, ctx.rook]) if (o) expect(look((o.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial)).toEqual(ORIGINAL);
    for (const o of temps) expect(o.visible).toBe(false);
  }
});

test.each(all)('%s can be skipped at any point', (_, black, make, ev, squares) => {
  for (let i = 0; i <= 14; i++) {
    const { ctx } = setup(black, ev, squares), clip = make(ctx);
    for (let j = 0; j < i; j++) clip.update((clip.duration * j) / 14, clip.duration / 14);
    clip.end?.();
    // The board resets poses and owned materials itself; everything else must be untouched.
    expect(look(shared)).toEqual(ORIGINAL);
    for (const o of [ctx.mover, ctx.promoted, ctx.rook, ctx.victim]) if (o) {
      expect(o.children.length).toBe(1);
      expect(o.children[0]!.castShadow).toBe(true);
      expect(o.position.toArray().every(Number.isFinite)).toBe(true);
    }
  }
});

test.each(all.filter(([n]) => n.startsWith('castle')))('%s: king and rook never touch, and the rook clears a queen on the next rank', (_, black, make, ev, squares) => {
  const { ctx } = setup(black, ev, squares), clip = make(ctx), king = ctx.mover.position, rook = ctx.rook!.position;
  for (let i = 0; i < 1000; i++) {
    clip.update((clip.duration * i) / 1000, clip.duration / 1000);
    const gap = Math.hypot(king.x - rook.x, king.z - rook.z);
    if (gap < 0.76) expect(rook.y - king.y, `gap ${gap} at step ${i}`).toBeGreaterThan(1.55);
    if (Math.abs(rook.z - ctx.to.z) > 0.32) expect(rook.y).toBeGreaterThan(1.36);
  }
});
