import * as THREE from 'three';
import type { AnimCtx, Clip, ClipFactory, GaitMap } from './types.ts';
import { cue, ease, lerp, seg } from './util.ts';
import { flinch, warmPieces, Wreck, wreckOf } from './shatter.ts';

/** How much show each victim deserves. */
const DRAMA = { p: 0, n: 0.45, b: 0.45, r: 0.6, q: 1, k: 1 };
const UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1);
const Q = new THREE.Quaternion(), V = new THREE.Vector3();

// ---- Light props: additive meshes whose vertex colours fade to black, so edges are soft without textures.
function glowMesh(points: number[], light: number[], index: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(light.flatMap((l) => [l, l, l]), 3));
  g.setIndex(index);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending,
  }));
  m.frustumCulled = false;
  return m;
}
/** Crossed ribbons along +Z, one unit long. */
function beamMesh(tail: number) {
  const p: number[] = [], l: number[] = [], i: number[] = [];
  for (let k = 0; k < 4; k++) {
    const c = Math.cos((k * Math.PI) / 4), s = Math.sin((k * Math.PI) / 4), n = p.length / 3;
    for (const z of [0, 1]) for (const [w, a] of [[-1, 0], [-0.3, 0.4], [0, 1], [0.3, 0.4], [1, 0]] as const) { p.push(c * w, s * w, z); l.push(z ? a * tail : a); }
    for (let q = 0; q < 4; q++) i.push(n + q, n + q + 1, n + q + 5, n + q + 1, n + q + 6, n + q + 5);
  }
  return glowMesh(p, l, i);
}
/** A blade's trail in the XZ plane, radius 1: bright at the leading tip and outer edge. */
function arcMesh() {
  const p: number[] = [], l: number[] = [], i: number[] = [], N = 40;
  for (let k = 0; k <= N; k++) {
    const a = (k / N) * Math.PI * 1.25, head = (k / N) ** 1.6;
    for (const [r, b] of [[1 - 0.42 * head, 0], [0.97, 0.55], [1, 1.6], [1.05, 0]] as const) { p.push(-Math.cos(a) * r, 0, Math.sin(a) * r); l.push(b * head); }
    if (k < N) for (let q = 0; q < 3; q++) { const n = k * 4 + q; i.push(n, n + 1, n + 4, n + 1, n + 5, n + 4); }
  }
  return glowMesh(p, l, i);
}
type Glow = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
const props = new WeakMap<THREE.BufferGeometry, Record<string, Glow[]>>();
/** Props are kept with the piece they belong to, so their shader is compiled once per board. */
function propsOf(piece: THREE.Object3D, kind: string, make: () => Glow[]) {
  const key = (piece.children[0] as THREE.Mesh).geometry;
  let all = props.get(key);
  if (!all) props.set(key, (all = {}));
  const p = (all[kind] ??= make());
  for (const m of p) { m.material.opacity = 0; m.position.set(0, -0.4, 0); m.rotation.set(0, 0, 0); m.scale.setScalar(0.001); }
  return p;
}

interface Pose { lean?: number; yaw?: number; squash?: number; pivot?: number }

/** Everything the six takedowns share. */
function stage(ctx: AnimCtx, hot: number) {
  const { mover, from, to, fx } = ctx, victim = ctx.victim!, at = ctx.victimPos!, type = ctx.ev.captured!.piece;
  const w = DRAMA[type], full = ctx.level === 'full', base = mover.rotation.clone(), rest = victim.rotation.clone();
  const dir = at.clone().sub(from).setY(0), dist = dir.length();
  dir.normalize();
  const axis = new THREE.Vector3(dir.z, 0, -dir.x); // positive angles lean toward the victim
  const root = ctx.temp(new THREE.Group()), wreck = wreckOf(victim), H = wreck.height;
  wreck.arm(victim, hot);
  root.add(wreck.group);
  const pillar = type === 'q' ? propsOf(victim, 'pillar', () => [beamMesh(0)])[0]! : undefined;
  if (pillar) { pillar.material.color.set(hot); pillar.rotation.x = -Math.PI / 2; root.add(pillar); }
  const dim = new THREE.Color(hot).multiplyScalar(0.45).getHex(); // rings add up on pale squares
  let struck = Infinity, recoil: ((t: number) => void) | undefined;

  return {
    ...ctx, victim, at, w, H, dir, dist, axis, root, wreck, hot, full,
    /** A point `d` before the victim, on the line of attack. */
    before: (d: number, y = 0) => at.clone().addScaledVector(dir, -d).setY(y),
    pose(p: THREE.Vector3, { lean = 0, yaw = 0, squash = 0, pivot = 0 }: Pose = {}) {
      mover.position.copy(p);
      mover.rotation.copy(base);
      if (yaw) mover.quaternion.premultiply(Q.setFromAxisAngle(UP, yaw));
      if (lean) mover.quaternion.premultiply(Q.setFromAxisAngle(axis, lean));
      if (pivot) mover.position.add(V.set(0, pivot, 0)).sub(V.set(0, pivot, 0).applyQuaternion(mover.quaternion));
      mover.scale.set(1 + squash * 0.5, 1 - squash, 1 + squash * 0.5);
    },
    leanVictim(a: number) {
      victim.rotation.copy(rest);
      if (a) victim.quaternion.premultiply(Q.setFromAxisAngle(axis, a));
    },
    /** Camera leans in for valuable victims. */
    focus(life: number, y = 0) { if (full) fx.punchIn(at.clone().lerp(from, dist > 2 ? 0.35 : 0).setY(y), { zoom: 0.08 + 0.14 * w, orbit: (dir.x < 0 ? -1 : 1) * (0.05 + 0.13 * w), life }); },
    /** The blow itself: call once, from a cue. `heavy` 0..1 is the attacker's weight. */
    impact(t: number, heavy: number, point = V.copy(at).setY(H * 0.5).clone()) {
      const big = heavy * 0.6 + w * 0.7;
      struck = t;
      recoil = flinch(ctx, at, 0.1 + 0.2 * big);
      fx.sound('hit', { rate: 1.15 - 0.35 * big });
      fx.shake(0.04 + 0.13 * big, 0.25 + 0.25 * big);
      fx.flash(point, { color: hot, intensity: 8 + 18 * big, life: 0.25 + 0.25 * w });
      fx.ring(at, { color: dim, radius: 1 + 1.4 * big, life: 0.45 + 0.3 * w });
      fx.haptic(w === 1 ? [30, 30, 70] : 20 + Math.round(40 * big));
    },
    clip(duration: number, update: (t: number, dt: number) => void): Clip {
      const crown = cue(0, () => { // a queen's fall gets its own pillar of light
        fx.burst(V.copy(at).setY(H * 0.7).clone(), { count: 50, color: 0xffd890, color2: hot, speed: 5, spread: 0.35, dir: UP, gravity: 4, life: 1, glow: true });
        fx.ring(at, { color: 0x5a4020, radius: 3.4, life: 0.7 });
      });
      return {
        duration,
        update(t, dt) {
          update(t, dt);
          const since = t - struck;
          if (since >= 0) recoil?.(t >= duration ? 9 : since);
          if (pillar && since >= 0.06) {
            crown(0);
            const k = seg(since, 0.06, 0.75);
            pillar.position.copy(at);
            pillar.scale.set(0.55 * (1 - k * 0.75), 0.55 * (1 - k * 0.75), 5 * ease.out(seg(since, 0.06, 0.3)) + 0.001);
            pillar.material.opacity = 0.4 * (1 - k) ** 1.3;
          }
          if (t < duration) return;
          mover.position.copy(to);
          mover.rotation.copy(base);
          mover.scale.setScalar(1);
          victim.visible = false;
        },
        end: () => {
          root.clear(); // cached meshes leave before the view disposes what is under `temp`
          warmPieces(ctx.bystanders); // between moves, never during a clip
        },
      };
    },
  };
}
const arc = (out: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, k: number, hop: number) => {
  out.lerpVectors(a, b, k).y += 4 * hop * k * (1 - k);
  return out;
};

/** Leaps at the bigger piece's face, headbutts it over, and somersaults onto the square. */
const pawn: ClipFactory = (ctx) => {
  const s = stage(ctx, 0xff9a3c), { fx, wreck, w, H, dir, from, to } = s;
  const hitAt = 0.36, breakAt = hitAt + 0.26 + 0.08 * w, landAt = hitAt + 0.5, duration = 1.2 + 0.4 * w;
  const strike = s.before(0.78, Math.max(0.12, H * 0.72 - 0.3)), p = new THREE.Vector3(), tilt = new THREE.Quaternion(), stood = s.victim.quaternion.clone();
  const jump = cue(0.12, () => { fx.sound('whoosh', { rate: 1.3 }); s.focus(duration); });
  const hit = cue(hitAt, () => {
    s.impact(hitAt, 0.15, s.before(0.2, H * 0.75));
    fx.burst(s.before(0.2, H * 0.75), { count: 26, color: 0xffe0a0, color2: s.hot, speed: 4, spread: 0.5, dir, life: 0.4, glow: true });
    wreck.stand(s.victim);
    if (s.full) fx.slowmo(0.15, 0.07 + 0.08 * w);
  });
  const crash = cue(breakAt, () => {
    wreck.blast({ from: new THREE.Vector3().addScaledVector(dir, 0.3).setY(-0.1), power: 1.5 + w, dir, push: 1.5, up: 1.6 + w, spin: 8 });
    fx.sound('shatter', { rate: 1.2 - 0.3 * w });
    fx.shake(0.05 + 0.08 * w);
    fx.burst(s.at.clone().addScaledVector(dir, 0.5), { count: 30, color: 0xb8a898, speed: 2.2, spread: 0.9, gravity: 3, life: 0.6 });
  });
  const land = cue(landAt, () => fx.sound('land', { rate: 1.3 }));
  return s.clip(duration, (t) => {
    jump(t); hit(t); crash(t); land(t);
    if (t < hitAt) {
      const crouch = Math.sin(Math.PI * seg(t, 0, 0.16)), k = seg(t, 0.12, hitAt);
      s.pose(arc(p, from, strike, k ** 1.3, 0.45), { lean: 1.25 * ease.in(k) - 0.2 * crouch, squash: 0.28 * crouch - 0.12 * Math.sin(Math.PI * k) });
    } else {
      const k = seg(t, hitAt, landAt), after = seg(t, landAt, landAt + 0.2);
      s.pose(arc(p, strike, to, k, 0.75), { lean: lerp(1.25, -Math.PI * 2, ease.inOut(k)) * (k < 1 ? 1 : 0), pivot: 0.35 * (k < 1 ? 1 : 0), squash: 0.22 * Math.sin(Math.PI * after) * (1 - after) });
      wreck.u.uCrack.value = seg(t, hitAt, hitAt + 0.1) * (1 - seg(t, breakAt, breakAt + 0.35));
      if (t < breakAt) wreck.pose(tilt.setFromAxisAngle(s.axis, 1.3 * seg(t, hitAt, breakAt) ** 1.8).multiply(stood), ONE);
      else wreck.fly(t - breakAt, seg(t, breakAt + 0.3, duration));
    }
  });
};

/** Springs high over the board, hangs there, then comes down like a hammer. */
const knight: ClipFactory = (ctx) => {
  const s = stage(ctx, 0xffb648), { fx, wreck, w, H, from, to, at } = s;
  const rimward = Math.max(0, Math.abs(at.z) - 1.5) / 2; // near the edge of the picture: lower, and hanging toward the middle
  const top = 2.2 + 0.2 * w - 0.45 * rimward, upAt = 0.14, hangAt = 0.44, fallAt = 0.66 + 0.06 * w, hitAt = fallAt + 0.1, downAt = hitAt + 0.05, duration = 1.35 + 0.18 * w;
  const apex = at.clone().setY(top).setZ(at.z - Math.sign(at.z) * 0.9 * rimward), p = new THREE.Vector3(), lift = from.clone();
  const leap = cue(upAt, () => { fx.sound('whoosh', { rate: 0.8 }); s.focus(duration, 1.6 + 1.2 * rimward); fx.burst(from, { count: 14, color: 0xb8a898, speed: 1.8, spread: 0.9, gravity: 3, life: 0.5 }); });
  const hang = cue(hangAt, () => { if (s.full) fx.slowmo(0.45, 0.14 + 0.12 * w); });
  const slam = cue(fallAt, () => fx.sound('whoosh', { rate: 1.6 }));
  const hit = cue(hitAt, () => {
    s.impact(hitAt, 1, at.clone().setY(0.4));
    wreck.stand(s.victim);
    wreck.blast({ from: new THREE.Vector3(0, H * 0.55, 0), power: 3 + 1.4 * w, up: 1.9 + 0.8 * w, spin: 11 });
    fx.sound('shatter', { rate: 0.95 - 0.2 * w });
    fx.burst(at.clone().setY(0.25), { count: 60 + 50 * w, color: 0xc8b8a0, color2: s.hot, speed: 4.5, spread: 1, gravity: 7, life: 0.7 });
    if (s.full) fx.slowmo(0.2, 0.06 + 0.06 * w);
  });
  return s.clip(duration, (t) => {
    leap(t); hang(t); slam(t); hit(t);
    const dread = seg(t, hangAt - 0.1, hitAt);
    if (t < hitAt && dread) s.leanVictim(0.05 * dread * Math.sin(t * 95)); // it knows
    if (t < fallAt) {
      const crouch = Math.sin(Math.PI * seg(t, 0, upAt + 0.06)), k = seg(t, upAt, hangAt), drift = seg(t, upAt, fallAt);
      p.lerpVectors(lift, apex, ease.inOut(drift)).y = top * ease.out(k) + 0.1 * Math.sin(Math.PI * seg(t, hangAt, fallAt));
      s.pose(p, { lean: -0.6 * ease.inOut(k) * (1 - seg(t, hangAt + 0.08, fallAt)) - 0.1 * crouch + 0.25 * seg(t, hangAt + 0.08, fallAt), squash: 0.3 * crouch - 0.14 * Math.sin(Math.PI * k) });
    } else {
      const k = seg(t, fallAt, downAt), r = seg(t, downAt, downAt + 0.3);
      p.lerpVectors(apex, to, k).y = top * (1 - k * k);
      s.pose(p, { lean: 0.25 * (1 - k), squash: k < 1 ? -0.18 * k : 0.34 * (1 - r) * Math.cos(r * 9) });
    }
    if (t >= hitAt) {
      wreck.u.uCrack.value = 1 - seg(t, hitAt, hitAt + 0.3);
      wreck.fly(t - hitAt, seg(t, hitAt + 0.25, duration));
    }
  });
};

/** Stops at a distance, gathers light, and burns the victim away from the crown down. */
const bishop: ClipFactory = (ctx) => {
  const s = stage(ctx, 0xffc860), { fx, wreck, w, H, from, to, at, dir, dist } = s;
  const [beam, core, orb] = propsOf(s.mover, 'beam', () => [beamMesh(0.8), beamMesh(1), glowMesh(...disc())]) as Glow[];
  s.root.add(beam!, core!, orb!);
  beam!.material.color.set(0xffb040); core!.material.color.set(0xfff6d8); orb!.material.color.set(0xffd880);
  const stop = from.clone().addScaledVector(dir, Math.max(0, dist - 1.5)), arrive = 0.14 + 0.03 * dist, fire = arrive + 0.28, burnt = fire + 0.5 + 0.2 * w;
  const go = burnt - 0.12, duration = go + 0.4, p = new THREE.Vector3(), eye = new THREE.Vector3(), aim = new THREE.Vector3();
  const start = cue(0, () => { fx.sound('slide'); s.focus(duration); });
  const charge = cue(arrive, () => fx.sound('magic'));
  const hit = cue(fire, () => {
    s.impact(fire, 0.1, at.clone().setY(H));
    fx.sound('burn');
    wreck.stand(s.victim);
  });
  const puffs = Array.from({ length: 9 }, (_, i) => cue(lerp(fire, burnt, i / 8), () =>
    fx.burst(at.clone().setY(H * (1 - i / 8)), { count: 12 + Math.round(10 * w), color: 0xffd070, color2: 0xff5a18, speed: 1.5, spread: 1, gravity: -2.2, life: 0.9, size: 0.06, glow: true })));
  return s.clip(duration, (t) => {
    start(t); charge(t); hit(t);
    for (const f of puffs) f(t);
    const float = 0.13 * ease.inOut(seg(t, arrive, fire)) * (1 - ease.inOut(seg(t, go, duration - 0.05)));
    if (t < go) p.lerpVectors(from, stop, ease.out(seg(t, 0, arrive)));
    else p.lerpVectors(stop, to, ease.inOut(seg(t, go, duration - 0.05)));
    p.y = float;
    const kick = seg(t, fire, fire + 0.08) * (1 - seg(t, fire + 0.08, burnt));
    s.pose(p, { lean: 0.14 * Math.sin(Math.PI * seg(t, 0, arrive)) - 0.1 * seg(t, arrive, fire) * (1 - seg(t, fire, go)) - 0.08 * kick });
    const k = seg(t, fire, burnt), power = seg(t, fire, fire + 0.05) * (1 - seg(t, burnt - 0.08, burnt)), hum = 1 + 0.12 * Math.sin(t * 70);
    eye.copy(p).addScaledVector(dir, 0.16).y += 0.82;
    orb!.position.copy(eye);
    orb!.scale.setScalar(0.001 + (0.2 * ease.out(seg(t, arrive, fire)) + 0.04 * power) * hum * (1 - seg(t, burnt - 0.08, burnt)));
    orb!.material.opacity = seg(t, arrive, fire);
    aim.copy(at).setY(Math.max(0.05, H * (1 - k)));
    for (const [m, r] of [[beam!, 0.14], [core!, 0.05]] as const) {
      m.position.copy(eye);
      m.lookAt(aim);
      m.scale.set(r * power * hum + 0.0001, r * power * hum + 0.0001, eye.distanceTo(aim));
      m.material.opacity = power;
    }
    if (t < fire) return;
    wreck.u.uBurn.value = lerp(H + 0.2, -0.25, k);
    wreck.u.uHeat.value = 1;
  });
};
function disc(): [number[], number[], number[]] {
  const p: number[] = [], l: number[] = [], i: number[] = [], N = 20;
  for (let q = 0; q < 3; q++) {
    const n = p.length / 3;
    p.push(0, 0, 0); l.push(1);
    for (let k = 0; k <= N; k++) {
      const c = Math.cos((k / N) * Math.PI * 2), s = Math.sin((k / N) * Math.PI * 2);
      p.push(...(q === 0 ? [c, s, 0] : q === 1 ? [0, c, s] : [c, 0, s])); l.push(0);
      if (k < N) i.push(n, n + 1 + k, n + 2 + k);
    }
  }
  return [p, l, i];
}

/** Rears back, charges, and goes straight through. */
const rook: ClipFactory = (ctx) => {
  const s = stage(ctx, 0xff7a30), { fx, wreck, w, H, from, to, at, dir, dist } = s;
  const windAt = 0.26, hitAt = windAt + 0.12 + 0.022 * dist, stopAt = hitAt + 0.3, duration = hitAt + 0.8 + 0.3 * w;
  const back = from.clone().addScaledVector(dir, -0.24), contact = s.before(Math.min(0.62, dist * 0.6)), p = new THREE.Vector3();
  const past = at.clone().addScaledVector(dir, 0.16);
  const rear = cue(0, () => { fx.sound('slide', { rate: 0.7 }); s.focus(duration); });
  const go = cue(windAt, () => { fx.sound('whoosh', { rate: 0.7 }); fx.burst(back, { count: 20, color: 0xb8a898, speed: 2.5, spread: 0.4, dir: dir.clone().negate(), gravity: 3, life: 0.5 }); });
  const hit = cue(hitAt, () => {
    s.impact(hitAt, 0.85);
    wreck.stand(s.victim);
    wreck.blast({ from: new THREE.Vector3().addScaledVector(dir, -0.5).setY(H * 0.3), power: 3.4 + w, dir, push: 2.8 + w, up: 3.2 + w, spin: 13 });
    fx.sound('shatter', { rate: 0.9 - 0.2 * w });
    fx.burst(at.clone().setY(H * 0.4), { count: 60 + 50 * w, color: 0xffd0a0, color2: s.hot, speed: 6, spread: 0.45, dir, gravity: 7, life: 0.6, glow: true });
    if (s.full) fx.slowmo(0.12, 0.08 + 0.09 * w);
  });
  return s.clip(duration, (t) => {
    rear(t); go(t); hit(t);
    if (t < windAt) {
      const k = ease.inOut(seg(t, 0, windAt));
      p.lerpVectors(from, back, k).x += 0.012 * k * Math.sin(t * 110);
      s.pose(p, { lean: -0.3 * k, squash: 0.08 * k });
    } else if (t < hitAt) {
      const k = seg(t, windAt, hitAt);
      s.pose(p.lerpVectors(back, contact, k * k), { lean: lerp(-0.3, 0.42, ease.out(k)), squash: 0.08 * (1 - k) });
    } else {
      const k = seg(t, hitAt, stopAt), r = seg(t, stopAt, stopAt + 0.22);
      p.lerpVectors(contact, past, ease.out(k));
      if (t > stopAt) p.lerpVectors(past, to, ease.inOut(r));
      s.pose(p, { lean: k < 1 ? lerp(0.42, -0.16, ease.inOut(k)) : -0.16 * (1 - r) * Math.cos(r * 7) });
      wreck.u.uCrack.value = 1 - seg(t, hitAt, hitAt + 0.25);
      wreck.fly(t - hitAt, seg(t, hitAt + 0.4, duration));
    }
  });
};

/** A pirouette around the victim, one cut, a held breath, and the two halves part. */
const queen: ClipFactory = (ctx) => {
  const s = stage(ctx, 0x8fd4ff), { fx, wreck, w, H, from, to, at, dir, dist, root } = s;
  const lower = wreckOf(s.victim, 1), [trail] = propsOf(s.mover, 'arc', () => [arcMesh()]);
  lower.arm(s.victim, s.hot);
  root.add(lower.group, trail!);
  trail!.material.color.set(0xa8dcff);
  const R = 0.85, dashAt = 0.16, orbitAt = dashAt + 0.12 + 0.015 * dist, cutAt = orbitAt + 0.13, outAt = orbitAt + 0.27, partAt = outAt + 0.06 + 0.1 * w, burstAt = partAt + 0.3, homeAt = partAt + 0.12;
  const duration = burstAt + 0.42 + 0.12 * w, entry = s.before(Math.min(R, dist)), p = new THREE.Vector3();
  const face = Math.atan2(-dir.x, -dir.z), side = at.x < 0 ? -1 : 1; // the cut runs across the player's view, falling outward
  // She ends beside the victim, toward the middle of the board, never between it and the player.
  const direct = (-side * Math.PI) / 2 - face;
  const turn = [-4, -2, 0, 2, 4].map((k) => direct + k * Math.PI).filter((a) => Math.abs(a) > Math.PI * 0.7).sort((a, b) => Math.abs(a) - Math.abs(b))[0]!;
  const way = Math.sign(turn);
  const n = new THREE.Vector3(0.6 * side, 0.8, 0), slide = new THREE.Vector3(0.8 * side, -0.6, 0), local = n.clone().applyQuaternion(s.victim.quaternion.clone().invert());
  const exit = new THREE.Vector3();
  const orbit = (k: number, out: THREE.Vector3) => {
    const a = face + k * turn;
    return out.set(at.x + Math.sin(a) * R, 0.22, at.z + Math.cos(a) * R);
  };
  orbit(1, exit);
  const wind = cue(0, () => { fx.sound('whoosh', { rate: 1.1 }); s.focus(duration); });
  const cut = cue(cutAt, () => {
    fx.sound('whoosh', { rate: 1.9 });
    wreck.stand(s.victim); lower.stand(s.victim);
    wreck.u.uPlane.value.set(local.x, local.y, local.z, -H * 0.5 * n.y);
    lower.u.uPlane.value.set(-local.x, -local.y, -local.z, H * 0.5 * n.y);
    fx.burst(at.clone().setY(H * 0.5), { count: 30, color: 0xffffff, color2: s.hot, speed: 5, spread: 0.3, dir: slide.clone().negate(), gravity: 5, life: 0.4, glow: true });
    if (s.full) fx.slowmo(0.3, 0.1 + 0.1 * w);
  });
  const part = cue(partAt, () => { s.impact(partAt, 0.3); fx.sound('hit', { rate: 1.7 }); });
  const spark = cue(burstAt, () => {
    fx.sound('shatter', { rate: 1.3 - 0.3 * w });
    fx.shake(0.05 + 0.08 * w);
    for (const [y, x] of [[0.7, 0.35], [0.25, 0]] as const)
      fx.burst(at.clone().addScaledVector(slide, x).setY(H * y), { count: 45 + 35 * w, color: 0xeaf8ff, color2: 0x4aa8ff, speed: 4.5, spread: 1, gravity: 5, life: 0.8, glow: true });
  });
  return s.clip(duration, (t) => {
    wind(t); cut(t); part(t); spark(t);
    const landed = duration - 0.06, spin = way * Math.PI * 8 * ease.inOut(seg(t, 0, outAt + 0.12)) + way * Math.PI * 2 * ease.inOut(seg(t, homeAt, landed));
    if (t < orbitAt) {
      const k = seg(t, dashAt, orbitAt);
      p.lerpVectors(from, entry, k * k).y = 0.22 * ease.out(seg(t, 0, dashAt));
    } else if (t < homeAt) orbit(ease.out(seg(t, orbitAt, outAt)), p);
    else p.lerpVectors(exit, to, ease.inOut(seg(t, homeAt, landed))).y = 0.22 * (1 - ease.inOut(seg(t, homeAt + 0.1, landed)));
    const whirl = seg(t, dashAt, orbitAt) * (1 - seg(t, outAt, outAt + 0.12));
    s.pose(p, { yaw: spin, lean: 0.28 * whirl });
    // The light blade follows her around, tilted like the cut.
    const sweep = seg(t, orbitAt, outAt);
    trail!.position.copy(at).y = H * 0.5;
    trail!.rotation.set(0, face + ease.out(sweep) * turn - way * Math.PI * 0.75, 0);
    trail!.quaternion.premultiply(Q.setFromUnitVectors(UP, n));
    trail!.scale.setScalar(t < orbitAt ? 0.001 : 1.0 + 0.25 * seg(t, outAt, outAt + 0.2)).x *= way;
    trail!.material.opacity = seg(t, orbitAt, orbitAt + 0.04) * (1 - seg(t, outAt, outAt + 0.22));
    if (t < cutAt) return;
    const k = seg(t, partAt, burstAt + 0.1), drop = k * k;
    wreck.group.position.copy(at).addScaledVector(slide, 0.5 * drop);
    wreck.group.rotation.z = -side * 0.4 * drop;
    lower.group.rotation.z = side * 0.09 * drop;
    const burn = lerp(H + 0.25, -0.25, seg(t, burstAt, duration - 0.05));
    for (const h of [wreck, lower]) { h.u.uHeat.value = 1; h.u.uBurn.value = burn; }
  });
};

/** No hurry. One blow. Then silence, light in the cracks, and dust. */
const king: ClipFactory = (ctx) => {
  const s = stage(ctx, 0xffa930), { fx, wreck, w, H, from, to, at, dir, dist } = s;
  const near = s.before(Math.min(0.78, dist)), raiseAt = 0.36, blowAt = 0.7, hitAt = 0.79, fallAt = hitAt + 0.27 + 0.09 * w, duration = fallAt + 0.52;
  const p = new THREE.Vector3(), jitter = new THREE.Vector3();
  const steps = [0.17, 0.35].map((at) => cue(at, () => fx.sound('step', { rate: 0.7 })));
  const start = cue(0, () => s.focus(duration));
  const swing = cue(blowAt, () => fx.sound('whoosh', { rate: 0.6 }));
  const hit = cue(hitAt, () => {
    s.impact(hitAt, 0.9, s.before(0.2, H * 0.9));
    wreck.stand(s.victim);
    fx.burst(s.before(0.15, H * 0.95), { count: 30, color: 0xfff0c0, color2: s.hot, speed: 4, spread: 0.8, life: 0.4, glow: true });
    if (s.full) fx.slowmo(0.15, 0.08 + 0.04 * w);
  });
  const fall = cue(fallAt, () => {
    wreck.pose(s.victim.quaternion, ONE);
    wreck.blast({ from: new THREE.Vector3(0, H * 0.4, 0), power: 0.7, up: 0.15, spin: 4, delay: (h) => 0.12 * (1 - h) });
    fx.sound('shatter', { rate: 0.7 });
    fx.shake(0.05 + 0.07 * w);
    for (const y of [0.15, 0.5, 0.85])
      fx.burst(at.clone().setY(H * y), { count: 26 + 14 * w, color: 0xcdbb9c, color2: 0x8a7a66, speed: 1.4, spread: 1, gravity: 1.2, life: 0.9, size: 0.12 });
  });
  return s.clip(duration, (t) => {
    start(t); swing(t); hit(t); fall(t);
    for (const f of steps) f(t);
    if (t < hitAt) {
      const walk = seg(t, 0, raiseAt), up = ease.inOut(seg(t, raiseAt, blowAt - 0.06)), down = ease.in(seg(t, blowAt, hitAt));
      p.lerpVectors(from, near, ease.inOut(walk)).y = 0.07 * Math.abs(Math.sin(walk * Math.PI * 2)) + 0.42 * up * (1 - down * 0.7);
      p.addScaledVector(dir, -0.12 * up * (1 - down));
      s.pose(p, { lean: 0.05 * Math.sin(walk * Math.PI * 4) - 0.38 * up * (1 - down) + 0.62 * down });
    } else {
      const k = ease.inOut(seg(t, hitAt + 0.12, hitAt + 0.34)), home = ease.inOut(seg(t, fallAt + 0.08, duration - 0.06));
      p.lerpVectors(near, to, home).y = 0.126 * (1 - k) + 0.07 * Math.sin(Math.PI * home);
      s.pose(p, { lean: 0.62 * (1 - k) + 0.05 * Math.sin(Math.PI * home) });
      const c = ease.out(seg(t, hitAt, fallAt)), since = t - fallAt;
      wreck.u.uCrack.value = 1.6 * c * (1 - 0.7 * seg(t, fallAt, duration));
      if (since < 0) wreck.group.position.copy(at).add(jitter.set(Math.sin(t * 131), 0, Math.cos(t * 117)).multiplyScalar(0.012 * c));
      else {
        wreck.group.position.copy(at);
        wreck.fly(since, seg(since, 0.1, duration - fallAt));
        wreck.u.uBurn.value = lerp(H + 0.2, -0.25, seg(since, 0, duration - fallAt));
      }
    }
  });
};

export const captures: GaitMap = { p: pawn, n: knight, b: bishop, r: rook, q: queen, k: king };

/**
 * Call once after the models load. Compiles the capture shaders and breaks every piece in idle time,
 * so even the first capture of a game starts without a hitch. `pieces`: one of each type.
 */
export async function warmCaptures(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, pieces: THREE.Object3D[]) {
  const victim = pieces.find((p) => p.userData.type === 'p');
  if (!victim) return;
  const wreck: Wreck = wreckOf(victim), group = new THREE.Group().add(wreck.group, beamMesh(1));
  wreck.arm(victim, 0xffffff);
  await renderer.compileAsync(group, camera, scene).catch(() => {});
  scene.add(group); // one invisible frame also builds the shadow shader and uploads buffers
  group.children[1]!.scale.setScalar(0.001);
  group.children[1]!.position.y = -0.4;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  // A capture may have started meanwhile and taken the wreck: only remove what is still ours.
  group.removeFromParent();
  if (wreck.group.parent === group) group.remove(wreck.group);
  warmPieces(pieces);
}
