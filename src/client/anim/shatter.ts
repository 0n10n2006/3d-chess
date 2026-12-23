import * as THREE from 'three';
import type { AnimCtx } from './types.ts';

/** Chunks per piece. The shader holds one matrix per chunk; 24 mat4 fit the smallest WebGL2 uniform budget. */
export const PARTS = 24;
const CRACK = 0.022; // width of a glowing crack, in squares
const OFF = 99; // burn height that burns nothing

export interface Broken { geometry: THREE.BufferGeometry; slot: string }
export interface Fracture { meshes: Broken[]; centers: THREE.Vector3[]; height: number }

/**
 * Splits a piece into solid chunks. Triangles go to their nearest seed; the open rim of every chunk is
 * closed by a fan to a point inside the piece, so chunks look carved, not like eggshell.
 * `frag` = (chunk, up to 1 on a crack, 1 on a fresh inner face).
 */
export function fracture(parts: { geometry: THREE.BufferGeometry; slot: string }[]): Fracture {
  const src = parts.map(({ geometry, slot }) => {
    const n = geometry.index?.count ?? geometry.attributes.position!.count;
    const index = geometry.index ? geometry.index.array : Uint32Array.from({ length: n }, (_, i) => i);
    return { slot, index, pos: geometry.attributes.position!, nor: geometry.attributes.normal!, cell: new Uint8Array(n / 3) };
  });
  // Farthest-point seeds over triangle centres: evenly sized chunks, whatever the shape.
  const mids: number[] = [];
  for (const { index, pos } of src) for (let i = 0; i < index.length; i += 3) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 3; k++) { const v = index[i + k]!; x += pos.getX(v); y += pos.getY(v); z += pos.getZ(v); }
    mids.push(x / 3, y / 3, z / 3);
  }
  const count = mids.length / 3, best = new Float32Array(count).fill(Infinity), owner = new Uint8Array(count);
  for (let s = 0, seed = Math.floor(count * 0.37); s < PARTS; s++) {
    const sx = mids[seed * 3]!, sy = mids[seed * 3 + 1]!, sz = mids[seed * 3 + 2]!;
    let far = -1;
    for (let i = 0; i < count; i++) {
      const dx = mids[i * 3]! - sx, dy = mids[i * 3 + 1]! - sy, dz = mids[i * 3 + 2]! - sz, d = dx * dx + dy * dy + dz * dz;
      if (d < best[i]!) { best[i] = d; owner[i] = s; }
      if (best[i]! > far) { far = best[i]!; seed = i; }
    }
  }
  // Chunk centres and mean outward normals decide where the fan point sits.
  const centers = Array.from({ length: PARTS }, () => new THREE.Vector3()), out = centers.map(() => new THREE.Vector3()), n = new Float32Array(PARTS);
  const weld = (x: number, y: number, z: number) => (Math.round((x + 2) * 4096) * 32768 + Math.round((y + 2) * 4096)) * 32768 + Math.round((z + 2) * 4096);
  const ids = new Map<number, number>(), edges = new Map<number, { a: number; b: number; from: number }>();
  const corner: number[][] = [];
  let t = 0, height = 0;
  src.forEach((s, m) => {
    const id = new Uint32Array(s.pos.count);
    for (let v = 0; v < id.length; v++) {
      const key = weld(s.pos.getX(v), s.pos.getY(v), s.pos.getZ(v));
      let k = ids.get(key);
      if (k === undefined) { ids.set(key, (k = ids.size)); corner.push([s.pos.getX(v), s.pos.getY(v), s.pos.getZ(v)]); }
      id[v] = k;
      height = Math.max(height, s.pos.getY(v));
    }
    for (let i = 0; i < s.index.length; i += 3, t++) {
      const c = (s.cell[i / 3] = owner[t]!);
      n[c]!++;
      centers[c]!.x += mids[t * 3]!; centers[c]!.y += mids[t * 3 + 1]!; centers[c]!.z += mids[t * 3 + 2]!;
      for (let k = 0; k < 3; k++) {
        const v = s.index[i + k]!, a = id[v]!, b = id[s.index[i + ((k + 1) % 3)]!]!;
        out[c]!.x += s.nor.getX(v) / 3; out[c]!.y += s.nor.getY(v) / 3; out[c]!.z += s.nor.getZ(v) / 3;
        if (a === b) continue;
        // An edge met twice by one chunk is inside it; what is left over is the rim.
        const key = (Math.min(a, b) * 65536 + Math.max(a, b)) * PARTS + c;
        if (!edges.delete(key)) edges.set(key, { a, b, from: m });
      }
    }
  });
  centers.forEach((c, i) => { c.divideScalar(n[i] || 1); out[i]!.divideScalar(n[i] || 1); });
  const meshes = src.map((s, m): Broken => {
    const P: number[] = [], N: number[] = [], F: number[] = [], I: number[] = [], seen = new Map<number, number>();
    const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, c: number, crack: number, inner: number) => {
      P.push(x, y, z); N.push(nx, ny, nz); F.push(c, crack, inner);
      return P.length / 3 - 1;
    };
    const id = Array.from({ length: s.pos.count }, (_, v) => ids.get(weld(s.pos.getX(v), s.pos.getY(v), s.pos.getZ(v)))!);
    const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
    for (let i = 0; i < s.index.length; i += 3) {
      const c = s.cell[i / 3]!, v = [0, 1, 2].map((k) => s.index[i + k]!), q = v.map((x) => id[x]!);
      // Crack value falls from 1 at the longest rim edge to 0 at CRACK distance, so lines have an even width on any mesh.
      let edge = -1, len = 0;
      for (let k = 0; k < 3; k++) {
        const a = q[k]!, b = q[(k + 1) % 3]!, l = dist(corner[a]!, corner[b]!);
        if (l > len && edges.has((Math.min(a, b) * 65536 + Math.max(a, b)) * PARTS + c)) { len = l; edge = k; }
      }
      let far = 0;
      if (edge >= 0) {
        const [A, B, C] = [0, 1, 2].map((k) => corner[q[(edge + k) % 3]!]!) as [number[], number[], number[]];
        const x = dist(B, C), y = dist(C, A), h = (x + y + len) / 2;
        far = 1 - (2 * Math.sqrt(Math.max(0, h * (h - x) * (h - y) * (h - len)))) / len / CRACK;
      }
      for (let k = 0; k < 3; k++) {
        const o = v[k]!, key = edge < 0 ? o * PARTS + c : -1;
        let n = seen.get(key);
        if (n === undefined || edge >= 0) {
          n = put(s.pos.getX(o), s.pos.getY(o), s.pos.getZ(o), s.nor.getX(o), s.nor.getY(o), s.nor.getZ(o), c, edge < 0 ? 0 : k === (edge + 2) % 3 ? far : 1, 0);
          if (edge < 0) seen.set(key, n);
        }
        I.push(n);
      }
    }
    const ab = new THREE.Vector3(), ac = new THREE.Vector3();
    for (const [key, e] of edges) {
      if (e.from !== m) continue;
      const c = key % PARTS, a = corner[e.b]!, b = corner[e.a]!, tip = centers[c]!.clone().addScaledVector(out[c]!, -0.2); // reversed edge: faces inward
      ab.set(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
      ac.set(tip.x - a[0]!, tip.y - a[1]!, tip.z - a[2]!);
      ab.cross(ac).normalize();
      for (const p of [a, b, tip.toArray()]) I.push(put(p[0]!, p[1]!, p[2]!, ab.x, ab.y, ab.z, c, 1, 1));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    g.setAttribute('frag', new THREE.Float32BufferAttribute(F, 3));
    g.setIndex(I);
    return { geometry: g, slot: s.slot };
  });
  return { meshes, centers, height };
}

const HEAD_V = 'attribute vec3 frag; uniform mat4 uPart[' + PARTS + ']; varying vec3 vFrag; varying vec3 vLocal;\n';
const MOVE = '#include <begin_vertex>\nvFrag = frag; vLocal = position; transformed = (uPart[int(frag.x + .5)] * vec4(position, 1.)).xyz;';
const HEAD_F = /* glsl */ `
uniform float uBurn, uCrack, uHeat; uniform vec4 uPlane; uniform vec3 uHot; varying vec3 vFrag; varying vec3 vLocal;
float hash3(vec3 p) { p = fract(p * .3183 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;
const CUT = /* glsl */ `#include <clipping_planes_fragment>
float burnAt = vLocal.y + (noise3(vLocal * 9.) + .5 * noise3(vLocal * 23.) - .75) * .28 - uBurn;
float cutAt = dot(vLocal, uPlane.xyz) + uPlane.w;
if (burnAt > 0. || cutAt < 0.) discard;
`;
const GLOW = /* glsl */ `
float ember = smoothstep(-.09, -.005, burnAt), char_ = smoothstep(-.3, -.05, burnAt);
float crack = smoothstep(0., .8, vFrag.y) * uCrack;
outgoingLight *= 1. - .85 * char_;
outgoingLight = mix(outgoingLight, uHot * 1.5, min(1., crack)); // replaces, so cracks show on ivory too
outgoingLight += uHot * (ember * 3. + vFrag.z * uHeat * 1.2 + uHeat * (1. - smoothstep(0., .035, cutAt)) * 3.);
if (!gl_FrontFacing && vFrag.z < .5) outgoingLight = uHot * (.25 + 1.4 * max(uHeat, char_)); // the hollow inside reads as a hot, solid cut
#include <opaque_fragment>`;

interface Uniforms {
  uPart: { value: THREE.Matrix4[] }; uBurn: { value: number }; uCrack: { value: number }; uHeat: { value: number };
  uPlane: { value: THREE.Vector4 }; uHot: { value: THREE.Color };
}
function patch<T extends THREE.Material>(m: T, u: Uniforms, lit: boolean): T {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = HEAD_V + s.vertexShader.replace('#include <begin_vertex>', MOVE);
    if (lit) s.vertexShader = s.vertexShader.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = mat3(uPart[int(frag.x + .5)]) * objectNormal;');
    s.fragmentShader = HEAD_F + s.fragmentShader.replace('#include <clipping_planes_fragment>', CUT);
    if (lit) s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', GLOW);
  };
  m.customProgramCacheKey = () => (lit ? 'wreck-lit' : 'wreck-depth');
  return m;
}

export interface Blast {
  /** Push away from this point (piece space, y up, unrotated world axes). */
  from: THREE.Vector3; power: number; dir?: THREE.Vector3; push?: number; up?: number; spin?: number;
  /** Seconds each chunk waits, by its height 0..1. */
  delay?: (h: number) => number;
}
interface Flight { p: THREE.Vector3; v: THREE.Vector3; axis: THREE.Vector3; spin: number; wait: number; rest: number }

const GRAVITY = 11, EDGE = 4.5;
/** Position of a chunk `t` seconds after launch, bouncing on the board. Closed form, so frame rate cannot matter. Returns path fraction for the spin. */
export function fly(f: Pick<Flight, 'p' | 'v' | 'rest'>, at: THREE.Vector3, t: number, target: THREE.Vector3): number {
  let { x, y, z } = f.p, { x: vx, y: vy, z: vz } = f.v, turn = 0, rate = 1;
  y = Math.max(y, f.rest);
  for (let hop = 0; hop < 6; hop++) {
    const land = (vy + Math.sqrt(vy * vy + 2 * GRAVITY * (y - f.rest))) / GRAVITY;
    const lx = x + vx * land, lz = z + vz * land, over = Math.abs(lx + at.x) > EDGE || Math.abs(lz + at.z) > EDGE;
    if (t <= land || over) { target.set(x + vx * t, y + vy * t - (GRAVITY / 2) * t * t, z + vz * t); return turn + t * rate; }
    t -= land; turn += land * rate; rate *= 0.55;
    x = lx; z = lz; y = f.rest; vy = (GRAVITY * land - vy) * 0.38; vx *= 0.6; vz *= 0.6;
    if (vy < 0.35) break;
  }
  target.set(x, f.rest, z);
  return turn;
}

const Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(), M = new THREE.Matrix4();

/** One breakable copy of a piece. GPU buffers and programs outlive the clip: end() only takes it off the stage. */
export class Wreck {
  readonly group = new THREE.Group();
  readonly height: number;
  readonly u: Uniforms = {
    uPart: { value: Array.from({ length: PARTS }, () => new THREE.Matrix4()) }, uBurn: { value: OFF }, uCrack: { value: 0 }, uHeat: { value: 0 },
    uPlane: { value: new THREE.Vector4(0, 0, 0, 1) }, uHot: { value: new THREE.Color() },
  };
  #base = new THREE.Matrix4();
  #turn = new THREE.Quaternion();
  #flights: Flight[] = [];
  #centers: THREE.Vector3[];
  constructor(f: Fracture) {
    this.height = f.height;
    this.#centers = f.centers;
    const depth = patch(new THREE.MeshDepthMaterial(), this.u, false);
    for (const { geometry, slot } of f.meshes) {
      const mesh = new THREE.Mesh(geometry, patch(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), this.u, true));
      mesh.name = slot;
      mesh.customDepthMaterial = depth;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false; // chunks leave the original bounds
      this.group.add(mesh);
    }
  }
  /** Take the victim's current colours and hide out of sight, still drawn, so shaders and buffers are ready before the hit. */
  arm(victim: THREE.Object3D, hot: number) {
    for (const m of this.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]) {
      const like = victim.children.find((c) => c.name === m.name) as typeof m | undefined;
      if (!like) continue;
      const { color, metalness, roughness, emissive, emissiveIntensity } = like.material;
      m.material.color.copy(color); m.material.emissive.copy(emissive);
      Object.assign(m.material, { metalness, roughness, emissiveIntensity });
    }
    this.u.uBurn.value = OFF; this.u.uCrack.value = this.u.uHeat.value = 0;
    this.u.uPlane.value.set(0, 0, 0, 1);
    this.u.uHot.value.set(hot);
    for (const p of this.u.uPart.value) p.identity();
    this.group.position.set(0, -0.4, 0);
    this.group.rotation.set(0, 0, 0);
    this.group.scale.setScalar(0.001);
  }
  /** Replace the victim, in exactly its current pose. */
  stand(victim: THREE.Object3D) {
    victim.visible = false;
    this.group.position.copy(victim.position);
    this.group.scale.setScalar(1);
    this.pose(victim.quaternion, victim.scale);
  }
  /** Pose all chunks together as one piece, turning around the base. */
  pose(turn: THREE.Quaternion, scale: THREE.Vector3) {
    this.#turn.copy(turn);
    this.#base.compose(V.set(0, 0, 0), turn, scale);
    for (const p of this.u.uPart.value) p.copy(this.#base);
  }
  /** Launch the chunks from the current pose. */
  blast({ from, power, dir, push = 0, up = 0, spin = 9, delay }: Blast) {
    this.#flights = this.#centers.map((c) => {
      const p = c.clone().applyMatrix4(this.#base), v = p.clone().sub(from).normalize().multiplyScalar(power * (0.5 + Math.random()));
      if (dir) v.addScaledVector(dir, push * (0.45 + Math.random() * 0.9));
      v.y += up * (0.4 + Math.random());
      return { p, v, axis: new THREE.Vector3().randomDirection(), spin: spin * (0.4 + Math.random()), wait: delay?.(c.y / this.height) ?? 0, rest: 0.05 + Math.random() * 0.05 };
    });
  }
  /** `t` seconds since blast(). `fade` 0..1 shrinks chunks away, a few at a time. */
  fly(t: number, fade = 0) {
    const at = this.group.position;
    this.#flights.forEach((f, i) => {
      const turn = fly(f, at, Math.max(0, t - f.wait), V), late = (i % 6) / 10;
      const size = 1 - THREE.MathUtils.smoothstep(fade, late, late + 0.5);
      Q.setFromAxisAngle(f.axis, f.spin * turn).multiply(this.#turn);
      const c = this.#centers[i]!;
      this.u.uPart.value[i]!.compose(V, Q, S.setScalar(Math.max(0.0001, size))).multiply(M.makeTranslation(-c.x, -c.y, -c.z));
    });
  }
}

const cache = new WeakMap<THREE.BufferGeometry, { fracture: Fracture; wrecks: Wreck[] }>();
/** The i-th wreck for this kind of piece; a second one is only needed for the two halves of a slice. Keyed by geometry, so it dies with its board. */
export function wreckOf(piece: THREE.Object3D, i = 0): Wreck {
  const parts = piece.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh), key = parts[0]!.geometry;
  let hit = cache.get(key);
  if (!hit) cache.set(key, (hit = { fracture: fracture(parts.map((m) => ({ geometry: m.geometry, slot: m.name }))), wrecks: [] }));
  return (hit.wrecks[i] ??= new Wreck(hit.fracture));
}

/** Breaks one kind of piece per idle slice, so nothing is computed when a capture starts. */
export function warmPieces(pieces: THREE.Object3D[]) {
  const todo = [...new Map(pieces.filter((p) => p.userData.type !== 'k').map((p) => [p.userData.type, p])).values()];
  const idle: (fn: () => void) => void = typeof requestIdleCallback === 'function' ? (fn) => requestIdleCallback(fn, { timeout: 2000 }) : (fn) => setTimeout(fn, 60); // Safari
  const next = () => { const p = todo.pop(); if (p) { wreckOf(p); idle(next); } };
  if (typeof window !== 'undefined') idle(next);
}

/** Leans nearby pieces away from a blow and lets them wobble back upright. Exact at the end. */
export function flinch(ctx: AnimCtx, at: THREE.Vector3, amount: number) {
  const near = ctx.bystanders.map((o) => ({ o, base: o.rotation.clone(), away: o.position.clone().sub(at).setY(0) }))
    .filter(({ away }) => away.length() < 2.4 && away.length() > 0.1)
    .map(({ o, base, away }) => ({ o, base, amp: amount * (1 - away.length() / 2.6), wait: away.length() * 0.05, axis: new THREE.Vector3(away.z, 0, -away.x).normalize() }));
  /** t seconds since the blow. */
  return (t: number) => {
    for (const { o, base, amp, wait, axis } of near) {
      const k = Math.max(0, t - wait), a = k > 0.6 ? 0 : amp * Math.sin(k * 14) * (1 - k / 0.6) ** 2;
      o.rotation.copy(base);
      if (a) o.quaternion.premultiply(Q.setFromAxisAngle(axis, a));
    }
  };
}
