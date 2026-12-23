import * as THREE from 'three';
import type { AnimCtx, Clip, ClipFactory, Fx } from './types.ts';
import { cue, ease, lerp, seg } from './util.ts';

const UP = new THREE.Vector3(0, 1, 0);
const BLOOD = 0xff2412, EMBER = 0xff8a30, GOLD = 0xffc868;
const FOOT = 0.3; // radius a piece rocks on
const LYING = 1.68; // a little past flat: the head is narrower than the base
const HALF = 0.72; // half a king's height: he lies centred on his own square

const axis = new THREE.Vector3(), turn = new THREE.Quaternion(), arm = new THREE.Vector3();
type Pose = { p: THREE.Object3D; pos: THREE.Vector3; yaw: number };
/** The exact resting pose, even if an earlier clip left the piece slightly askew. */
const home = (p: THREE.Object3D): Pose => ({
  p, yaw: p.userData.color === 'b' ? Math.PI : 0,
  pos: new THREE.Vector3(Math.round(p.position.x - 0.5) + 0.5, 0, Math.round(p.position.z - 0.5) + 0.5),
});
/** Tips a piece towards `dir` (flat, unit length) over the rim of its base, so it never sinks into the board. */
function tilt({ p, pos, yaw }: Pose, dir: THREE.Vector3, angle: number, slide = 0, lift = 0, roll = 0) {
  const s = Math.sign(angle) || 1;
  axis.crossVectors(UP, dir);
  p.quaternion.setFromAxisAngle(axis, angle).multiply(turn.setFromAxisAngle(UP, yaw + roll));
  arm.copy(dir).multiplyScalar(-FOOT * s).applyAxisAngle(axis, angle);
  p.position.copy(pos).addScaledVector(dir, FOOT * s + slide).add(arm);
  p.position.y += lift;
}
const flat = (from: THREE.Vector3, to: THREE.Vector3) => {
  const d = to.clone().sub(from).setY(0);
  return d.lengthSq() < 1e-6 ? d.set(1, 0, 0) : d.normalize();
};
const others = (king: THREE.Object3D) => (king.parent?.children ?? []).filter((o) => o !== king && o.visible && o.userData.type);

/** Of 16 directions, the one with most room between `a` and `b` squares out, leaning towards the middle of the board. */
export function clearest(pos: THREE.Vector3, blockers: THREE.Vector3[], a: number, b: number, near?: THREE.Vector3) {
  let best = new THREE.Vector3(1, 0, 0), top = -Infinity;
  for (let i = 0; i < 16; i++) {
    const d = new THREE.Vector3(Math.cos((i * Math.PI) / 8), 0, Math.sin((i * Math.PI) / 8));
    let room = 0.8;
    for (let s = 0; s <= 6; s++) {
      const x = pos.x + d.x * lerp(a, b, s / 6), z = pos.z + d.z * lerp(a, b, s / 6);
      for (const q of blockers) room = Math.min(room, Math.hypot(q.x - x, q.z - z));
      if (Math.max(Math.abs(x), Math.abs(z)) > 4.2) room = Math.min(room, 0.1);
    }
    const score = room - 0.012 * Math.hypot(pos.x + d.x, pos.z + d.z) + (near ? 0.25 * near.dot(d) : 0);
    if (score > top) { top = score; best = d; }
  }
  return best;
}

/** Fades the stage lights, fog and sky to a mood and back. `at(0)` is the untouched scene. */
function mood(scene: THREE.Object3D | null, color: number, dim: number) {
  const tint = new THREE.Color(color), sky = new THREE.Color(color).multiplyScalar(0.012), undo: ((k: number) => void)[] = [];
  const mix = (c: THREE.Color, to: THREE.Color) => { const base = c.clone(); undo.push((k) => c.lerpColors(base, to, k)); };
  if (scene instanceof THREE.Scene) {
    const env = scene.environmentIntensity;
    undo.push((k) => { scene.environmentIntensity = lerp(env, env * dim, k); });
    if (scene.background instanceof THREE.Color) mix(scene.background, sky);
    if (scene.fog) mix(scene.fog.color, sky);
    for (const l of scene.children) if (l instanceof THREE.Light && l.name !== 'fx') { const i = l.intensity; mix(l.color, tint); undo.push((k) => { l.intensity = lerp(i, i * dim, k); }); }
    scene.traverse((o) => { // the arena floor is lit by its own shader
      const u = o instanceof THREE.Mesh && o.material instanceof THREE.ShaderMaterial ? o.material.uniforms : {};
      if (u.glow?.value instanceof THREE.Color) mix(u.glow.value, tint.clone().multiplyScalar(dim));
      if (u.bg?.value instanceof THREE.Color) mix(u.bg.value, sky);
    });
  }
  return (k: number) => { for (const f of undo) f(k); };
}

/** Red glow on the square under the king. Vertex colours instead of a texture. */
function glowDisc() {
  const g = new THREE.CircleGeometry(0.95, 40), c = new Float32Array(g.attributes.position!.count * 3);
  c[0] = 1; c[1] = 0.12; c[2] = 0.05;
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.rotateX(-Math.PI / 2);
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
}

/** Sharp and short: the square flares, the king jolts away from the attacker. */
export const check: ClipFactory = ({ king, to, fx, temp, own }) => {
  const k = home(king!), away = flat(to, k.pos), mats = own(king!), disc = temp(glowDisc());
  const base = mats.map((m) => ({ c: m.emissive.clone(), i: m.emissiveIntensity })), red = new THREE.Color(0xff1a08);
  disc.position.copy(k.pos).y = 0.028;
  const go = cue(0, () => {
    fx.sound('check'); fx.haptic([25, 40, 45]); fx.shake(0.06, 0.4);
    fx.ring(k.pos, { color: BLOOD, radius: 1.5, life: 0.5 });
    fx.flash(k.pos, { color: BLOOD, intensity: 26, life: 0.55 });
    fx.punchIn(k.pos, { zoom: 0.05, orbit: 0, life: 0.65 });
  });
  const again = cue(0.24, () => fx.ring(k.pos, { color: BLOOD, radius: 0.95, life: 0.4 }));
  return {
    duration: 0.65,
    update(t) {
      go(t); again(t);
      const jolt = ease.out(seg(t, 0, 0.09)) * (1 - ease.inOut(seg(t, 0.13, 0.42)));
      const shiver = Math.sin(t * 75) * 0.05 * seg(t, 0.05, 0.12) * (1 - seg(t, 0.2, 0.6));
      tilt(k, away, 0.34 * jolt + shiver, 0.07 * jolt);
      const pulse = Math.max(1 - seg(t, 0.04, 0.26), Math.sin(Math.PI * seg(t, 0.22, 0.65)) * 0.75) * seg(t, 0, 0.04);
      disc.material.opacity = pulse;
      mats.forEach((m, i) => { m.emissive.lerpColors(base[i]!.c, red, pulse * 0.5); m.emissiveIntensity = lerp(base[i]!.i, 1, pulse); });
    },
  };
};

/** Glowing fissures that hug the king: ribbons of quads placed on his measured outline, revealed with drawRange. */
function cracks(king: THREE.Object3D) {
  const BINS = 48, TOP = 1.15, r = new Float32Array(BINS + 1), v = new THREE.Vector3();
  for (const m of king.children) {
    if (!(m instanceof THREE.Mesh)) continue;
    const p = m.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const b = Math.round((v.y / TOP) * BINS);
      if (b >= 0 && b <= BINS) r[b] = Math.max(r[b]!, Math.hypot(v.x, v.z));
    }
  }
  for (let b = 1; b <= BINS; b++) if (!r[b]) r[b] = r[b - 1]!; // smooth stretches have no vertices
  const out: number[] = [], at = (a: number, b: number) => {
    const R = r[Math.min(BINS, Math.max(0, b))]! + 0.007;
    out.push(Math.cos(a) * R, (b / BINS) * TOP, Math.sin(a) * R);
  };
  const lines = Array.from({ length: 11 }, (_, i) => ({ a: (i / 11) * Math.PI * 2 + Math.random() * 0.4, b: 4 + Math.floor(Math.random() * 24), dir: i % 4 ? 1 : -1 }));
  // All cracks grow together: one step of each line per round.
  for (let step = 0; step < 22; step++) for (const l of lines) {
    const b = l.b + l.dir;
    if (b < 1 || b > BINS - 2) continue;
    const a = l.a + (Math.random() - 0.5) * 0.42, w = 0.06 * (1 - step / 24), w2 = 0.06 * (1 - (step + 1) / 24);
    at(l.a - w, l.b); at(l.a + w, l.b); at(a + w2, b);
    at(l.a - w, l.b); at(a + w2, b); at(a - w2, b);
    l.a = a; l.b = b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  g.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xff6a20, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
  return { mesh, grow: (k: number) => g.setDrawRange(0, Math.floor((out.length / 9) * k) * 3) };
}

const CROWN = 0.17;
function crownMesh() {
  const g = new THREE.CylinderGeometry(CROWN, CROWN * 0.86, 0.09, 24, 1, true), p = g.attributes.position!;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setY(i, i % 4 === 0 ? 0.13 : i % 2 ? 0.05 : 0.015);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xe8b04a, metalness: 1, roughness: 0.25, side: THREE.DoubleSide, emissive: 0x6a3000, emissiveIntensity: 0.5 }));
  m.castShadow = true;
  return m;
}

/** 0 upright, 1 down: falls faster and faster, then two small heavy bounces. */
const fall = (t: number, a: number, b: number) => {
  const k = seg(t, a, b);
  if (k < 1) return k ** 2.6;
  const h = seg(t, b, b + 0.22), j = seg(t, b + 0.22, b + 0.36);
  return 1 - 0.09 * 4 * h * (1 - h) - 0.03 * 4 * j * (1 - j);
};
const bow = (t: number, a: number, len: number) => ease.inOut(seg(t, a, a + len * 0.4)) * (1 - ease.inOut(seg(t, a + len * 0.6, a + len)));

/** The set piece: dread, cracks, a slow-motion fall, the crash, then the victors bow. About 4 s of real time. */
export const checkmate: ClipFactory = (ctx: AnimCtx): Clip => {
  const { king, fx, temp, own, ev } = ctx, FALL = 1.0, HIT = 1.65, END = 3.25;
  const k = home(king!), mats = own(king!); // before anything is parented to him
  const base = mats.map((m) => ({ c: m.emissive.clone(), i: m.emissiveIntensity })), heat = new THREE.Color(0xff2a08);
  const hero = ctx.promoted?.visible ? ctx.promoted : ctx.mover, court = [...ctx.bystanders.filter((p) => p !== king), hero].map(home);
  const spots = court.map((c) => c.pos), dir = clearest(k.pos, spots, -HALF, HALF, flat(ctx.to, k.pos));
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const head = k.pos.clone().addScaledVector(dir, HALF), roll = clearest(head, [...spots, k.pos], 0.3, 1.5, dir);
  const court2 = court.map((c) => ({ ...c, d: c.pos.distanceTo(k.pos), out: flat(k.pos, c.pos), wins: c.p.userData.color === ev.color }));
  const crack = cracks(king!), crown = temp(crownMesh()), disc = temp(glowDisc()), red = mood(king!.parent, BLOOD, 0.4);
  king!.add(temp(crack.mesh));
  // Drawn from the start, too small to see, so its shader is not compiled on the frame of the crash.
  crown.position.copy(k.pos);
  crown.scale.setScalar(0.001);
  let reach = 1.15; // he may fall near the edge: the crown must stay on the board
  for (const a of ['x', 'z'] as const) if (Math.abs(roll[a]) > 0.01) reach = Math.min(reach, Math.max(0, (Math.sign(roll[a]) * 4.2 - head[a]) / roll[a] - 0.12));
  disc.position.copy(k.pos).y = 0.028;
  const mid = k.pos.clone().setY(0.6), low = head.clone().setY(0.12), rollAxis = new THREE.Vector3().crossVectors(UP, roll), facing = new THREE.Quaternion().setFromUnitVectors(UP, rollAxis);
  const spin = new THREE.Quaternion(), lay = new THREE.Quaternion();

  const cues = [
    cue(0, () => {
      fx.sound('check', { rate: 0.7 }); fx.haptic([30, 60, 30]); fx.shake(0.05, 0.4);
      fx.punchIn(k.pos.clone().setY(0.35), { zoom: 0.42, orbit: k.pos.x > 0 ? -0.35 : 0.35, life: 3.5 });
      fx.ring(k.pos, { color: BLOOD, radius: 1.6, life: 0.7 });
    }),
    cue(0.4, () => { fx.sound('shatter', { volume: 0.3, rate: 1.5 }); fx.burst(mid, { count: 14, color: EMBER, speed: 1, life: 0.6, size: 0.06 }); }),
    cue(0.72, () => { fx.sound('shatter', { volume: 0.45, rate: 1.2 }); fx.burst(mid, { count: 22, color: EMBER, speed: 1.5, life: 0.7, size: 0.06 }); fx.shake(0.05, 0.3); }),
    cue(FALL, () => { fx.sound('whoosh', { rate: 0.55 }); fx.flash(mid, { color: BLOOD, intensity: 30, life: 0.6 }); }),
    cue(FALL + 0.12, () => fx.slowmo(0.35, 1.05)),
    cue(HIT, () => {
      fx.sound('mate'); fx.sound('shatter', { volume: 0.7, rate: 0.75 }); fx.haptic([90, 40, 60, 40, 30]); fx.shake(0.28, 0.9);
      fx.flash(low, { color: 0xff7a40, intensity: 60, life: 0.7 });
      fx.ring(k.pos, { color: 0xff5a28, radius: 4.2, life: 1.1 }); fx.ring(head, { color: GOLD, radius: 1.8, life: 0.6 });
      fx.burst(low, { count: 90, color: EMBER, speed: 4.2, life: 1.1, size: 0.08 });
      for (const s of [-0.5, 0, 0.5]) fx.burst(k.pos.clone().addScaledVector(dir, s).setY(0.06), { count: 18, color: 0x8a7468, color2: 0x2a2024, speed: 2.4, spread: 0.9, gravity: 0.6, life: 1.3, size: 0.34, glow: false });
    }),
    ...[0, 1, 2, 3].map((i) => cue(HIT + 0.2 + i * 0.22, () => fx.burst(k.pos.clone().addScaledVector(dir, 0.35 * (i - 1.5)).setY(0.15), { count: 16, color: EMBER, speed: 0.7, gravity: -0.9, life: 1.8, size: 0.055 }))),
    cue(HIT + 0.38, () => fx.sound('tick', { rate: 0.8, volume: 0.6 })),
    cue(HIT + 0.62, () => fx.sound('tick', { rate: 0.9, volume: 0.4 })),
    cue(END - 0.35, () => fx.burst(crown.position, { count: 26, color: GOLD, speed: 0.9, gravity: -1, life: 1, size: 0.06 })),
  ];

  return {
    duration: END,
    update(t) {
      for (const c of cues) c(t);
      // King: trembles harder and harder, goes over, slides back to lie across his square, rolls to rest.
      const dread = seg(t, 0.12, FALL), f = fall(t, FALL, HIT), after = seg(t, HIT, HIT + 0.9);
      const shake = Math.sin(t * 62) * 0.055 * dread * (1 - seg(t, FALL, FALL + 0.15));
      const sway = -0.1 * ease.inOut(seg(t, 0.6, FALL)) * (1 - seg(t, FALL, FALL + 0.12)); // leans back before he goes
      tilt(k, dir, LYING * f + shake + sway, -(HALF + FOOT) * ease.inOut(f), 0, 0.45 * Math.sin(after * 7) * (1 - after) ** 2);
      crack.grow(ease.inOut(seg(t, 0.35, FALL + 0.1)));
      const glow = 1 - ease.inOut(seg(t, HIT + 0.35, END - 0.1));
      crack.mesh.material.opacity = glow * (0.85 + 0.15 * Math.sin(t * 40));
      const hot = glow * (0.05 * dread + 0.1 * seg(t, FALL, HIT));
      mats.forEach((m, i) => { m.emissive.lerpColors(base[i]!.c, heat, hot); m.emissiveIntensity = lerp(base[i]!.i, 1, hot); });
      const beat = Math.abs(Math.sin(t * 6.5)) ** 3;
      disc.material.opacity = seg(t, 0, 0.1) * (0.35 + 0.65 * beat) * (1 - seg(t, HIT, HIT + 0.5));
      red(ease.inOut(seg(t, 0, 0.55)) * (1 - ease.inOut(seg(t, END - 0.75, END))));

      // Crown: leaves his head on impact, bounces, rolls off on its rim, tips flat and burns away.
      const c = t - HIT;
      if (c >= 0) {
        const way = reach * ease.out(seg(c, 0, 1.15)), h1 = seg(c, 0, 0.38), h2 = seg(c, 0.38, 0.62), down = ease.inOut(seg(c, 0.85, 1.12));
        crown.position.copy(head).addScaledVector(roll, 0.12 + way).addScaledVector(side, 0.1 * Math.sin(way * 2));
        crown.position.y = lerp(CROWN, 0.055, down) + 0.55 * 4 * h1 * (1 - h1) + 0.14 * 4 * h2 * (1 - h2);
        spin.setFromAxisAngle(rollAxis, (0.12 + way) / CROWN);
        lay.setFromAxisAngle(roll, (-Math.PI / 2) * down);
        crown.quaternion.copy(lay).multiply(spin).multiply(facing);
        crown.scale.setScalar(Math.max(0.001, 1 - ease.in(seg(t, END - 0.4, END))));
      }

      // The court: everyone jumps as the shockwave passes, then the winners bow to the fallen king.
      for (const o of court2) {
        const w = seg(t, HIT + o.d * 0.05, HIT + 0.26 + o.d * 0.05), hop = Math.sin(Math.PI * w) / (1 + o.d * 0.45);
        const b = o.wins ? bow(t, HIT + 0.45 + o.d * 0.03, 0.95) : 0;
        tilt(o, o.out, 0.16 * hop - (o.p === hero ? 0.5 : 0.34) * b, 0, 0.16 * hop);
      }
    },
    end() { red(0); },
  };
};

/** Shown after the game ends for any reason other than mate. `kings` are both kings. */
export interface EndScene { winner: 'w' | 'b' | null; kings: { w: THREE.Object3D; b: THREE.Object3D }; fx: Fx }
export const gameOver = (s: EndScene): Clip => (s.winner ? surrender(s, s.winner) : truce(s));

/** Resignation or time: the king lays himself down, and the winner nods. */
function surrender({ kings, fx }: EndScene, winner: 'w' | 'b'): Clip {
  const king = kings[winner === 'w' ? 'b' : 'w'], k = home(king), w = home(kings[winner]), to = flat(w.pos, k.pos).negate();
  const dir = clearest(k.pos, others(king).map((o) => o.position), -HALF, HALF, to), dim = mood(king.parent, 0x7f93c8, 0.5), DOWN = 1.45;
  const cues = [
    cue(0, () => { fx.sound('slide', { rate: 0.6, volume: 0.6 }); fx.punchIn(k.pos.clone().setY(0.3), { zoom: 0.32, orbit: 0.18, life: 2.25 }); }),
    cue(DOWN, () => {
      fx.sound('land', { rate: 0.75 }); fx.sound('mate', { volume: 0.4, rate: 0.85 }); fx.shake(0.06, 0.35); fx.haptic(35);
      fx.ring(k.pos, { color: 0x9db4ff, radius: 1.8, life: 0.9 });
      fx.burst(k.pos.clone().setY(0.06), { count: 34, color: 0x8a8694, color2: 0x2c2a34, speed: 1.6, gravity: 0.3, life: 1.2, size: 0.3, glow: false });
    }),
    cue(DOWN + 0.2, () => fx.flash(w.pos, { color: GOLD, intensity: 16, life: 1 })),
  ];
  return {
    duration: 2.6,
    update(t) {
      for (const c of cues) c(t);
      const nod = 0.2 * ease.inOut(seg(t, 0.05, 0.5)), f = ease.inOut(seg(t, 0.5, DOWN)) ** 1.5, b = seg(t, DOWN, DOWN + 0.2);
      tilt(k, dir, lerp(nod, LYING, f) - 0.05 * 4 * b * (1 - b), -(HALF + FOOT) * ease.inOut(f), 0, 0.25 * f);
      tilt(w, to, -0.3 * bow(t, DOWN + 0.1, 0.95));
      dim(ease.inOut(seg(t, 0, 0.6)) * (1 - ease.inOut(seg(t, 1.9, 2.6))));
    },
    end() { dim(0); },
  };
}

/** A draw: both kings bow to each other in warm light. */
function truce({ kings, fx }: EndScene): Clip {
  const w = home(kings.w), b = home(kings.b), toB = flat(w.pos, b.pos), toW = toB.clone().negate();
  const middle = w.pos.clone().lerp(b.pos, 0.5), warm = mood(kings.w.parent, 0xffd9a0, 1.1);
  const cues = [
    cue(0, () => { fx.sound('draw'); fx.punchIn(middle, { zoom: 0.04, orbit: 0.06, life: 2.4 }); fx.flash(middle.clone().setY(1.2), { color: GOLD, intensity: 30, life: 2.2 }); }),
    cue(0.5, () => {
      fx.haptic(15);
      for (const k of [w, b]) {
        fx.ring(k.pos, { color: GOLD, radius: 1.3, life: 1.1 });
        fx.burst(k.pos.clone().setY(0.1), { count: 26, color: 0xffe2a0, color2: 0xc87820, speed: 0.8, gravity: -0.7, life: 1.7, size: 0.06 });
      }
    }),
  ];
  return {
    duration: 2.4,
    update(t) {
      for (const c of cues) c(t);
      const k = 0.42 * bow(t, 0.2, 1.8);
      tilt(w, toB, k);
      tilt(b, toW, k);
      warm(ease.inOut(seg(t, 0, 0.5)) * (1 - ease.inOut(seg(t, 1.7, 2.4))));
    },
    end() { warm(0); },
  };
}
