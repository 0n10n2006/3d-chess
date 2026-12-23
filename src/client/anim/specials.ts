import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { AnimCtx, ClipFactory } from './types.ts';
import { clamp01, cue, ease, lerp, seg } from './util.ts';

const UP = new THREE.Vector3(0, 1, 0), GOLD = 0xffb62e, HOT = 0xfff0c4;
const q = new THREE.Quaternion(), m4 = new THREE.Matrix4(), v = new THREE.Vector3(), s3 = new THREE.Vector3();
/** Clips may stop an ulp short of their duration when "fast" rescales them. */
const over = (t: number, duration: number) => t >= duration - 1e-4;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

const glow = (color: number, opts: THREE.MeshBasicMaterialParameters = {}) => new THREE.MeshBasicMaterial({
  color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false, ...opts,
});
/** Additive light fades to nothing where its vertex colour is black. */
function shade(g: THREE.BufferGeometry, light: (y: number) => number) {
  const p = g.attributes.position!, c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) c.fill(light(p.getY(i)), i * 3, i * 3 + 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function build(pos: number[], light?: number[]) {
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return light ? g.setAttribute('color', new THREE.Float32BufferAttribute(light.flatMap((l) => [l, l, l]), 3)) : g;
}
/** Leans a piece in world space, whichever way it faces. */
const lean = (o: THREE.Object3D, base: THREE.Euler, axis: THREE.Vector3, angle: number, spin = 0) => {
  o.quaternion.setFromEuler(base);
  if (spin) o.quaternion.premultiply(q.setFromAxisAngle(UP, spin));
  o.quaternion.premultiply(q.setFromAxisAngle(axis, angle));
};
/** Damped wobble after an impact `s` seconds ago. */
const squash = (o: THREE.Object3D, s: number, amount: number) => {
  const d = s < 0 ? 0 : amount * Math.exp(-9 * s) * Math.cos(26 * s);
  o.scale.set(1 + d / 2, 1 - d, 1 + d / 2);
};
/** Radius of a turned piece at 24 heights, so effects can hug its surface. */
function profile(piece: THREE.Object3D) {
  const h = (piece.userData.height as number) ?? 0.735, r = new Array<number>(24).fill(0);
  for (const o of piece.children) {
    const p = o instanceof THREE.Mesh ? (o.geometry as THREE.BufferGeometry).attributes.position : undefined;
    for (let i = 0; p && i < p.count; i++) {
      const b = Math.min(23, Math.max(0, Math.floor((p.getY(i) / h) * 24)));
      r[b] = Math.max(r[b]!, Math.hypot(p.getX(i), p.getZ(i)));
    }
  }
  for (let b = 1; b < 24; b++) r[b] ||= r[b - 1]!; // long flat faces have no vertices in between
  return { h, at: (y: number) => r[Math.min(23, Math.max(0, Math.floor((y / h) * 24)))]! };
}
/** Temps live until the whole move is over, check scene included, so each clip hides its own root. */
const stage = (ctx: AnimCtx, ...objs: THREE.Object3D[]) => {
  const root = ctx.temp(new THREE.Group());
  for (const o of objs) root.add(o);
  root.visible = false; // until the first update has placed everything
  return root;
};

/** A battlement of light, 1 unit high, around a unit circle. */
function rampart() {
  const pos: number[] = [], light: number[] = [], n = 48;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2, top = i % 4 < 2 ? 1 : 0.68;
    const strip = (y0: number, l0: number, y1: number, l1: number) => {
      const p = (k: number, y: number) => [Math.cos(k), y, Math.sin(k)];
      pos.push(...p(a, y0), ...p(b, y0), ...p(b, y1), ...p(a, y0), ...p(b, y1), ...p(a, y1));
      light.push(l0, l0, l1, l0, l1, l1);
    };
    strip(0, 0.55, top - 0.07, 0.12);
    strip(top - 0.07, 0.9, top, 0.9);
  }
  return build(pos, light);
}

export const castle: ClipFactory = (ctx) => {
  const { mover, from, to, fx, ev } = ctx, rook = ctx.rook!, rookFrom = ctx.rookFrom!, rookTo = ctx.rookTo!;
  const long = ev.castle!.side === 'q';
  // The rook swings round the king on the inner side, high enough to clear a queen on the next rank,
  // and only drops once he is home. (Straight over his crown would leave the screen on the far rank.)
  const T = long
    ? { duration: 1.36, king: [0.04, 0.56], rise: [0.06, 0.46], cross: [0.34, 0.84], drop: [0.8, 0.95], height: 1.6, swing: 1.02 }
    : { duration: 0.98, king: [0, 0.4], rise: [0.02, 0.34], cross: [0.22, 0.52], drop: [0.49, 0.61], height: 1.5, swing: 0.85 };
  const w = (t: number, [a, b]: number[]) => seg(t, a!, b!), slam = T.drop[1]!;
  const kingRot = mover.rotation.clone(), rookRot = rook.rotation.clone();
  const kingAxis = UP.clone().cross(to.clone().sub(from).normalize()), rookAxis = kingAxis.clone().negate();
  const place = (t: number, out: THREE.Vector3) => {
    const c = ease.inOut(w(t, T.cross));
    out.lerpVectors(rookFrom, rookTo, c);
    out.z -= Math.sign(rookFrom.z) * T.swing * Math.sin(Math.PI * c);
    out.y = T.height * ease.out(w(t, T.rise)) * (1 - ease.in(w(t, T.drop)));
    return out;
  };

  const steps = 48, path = Array.from({ length: steps + 1 }, (_, i) => {
    const p = place(lerp(T.rise[0]!, slam, i / steps), new THREE.Vector3());
    p.y += 0.35;
    return p;
  });
  const track = new THREE.CatmullRomCurve3(path);
  track.getPointAt = track.getPoint; // spaced by time, not by length, so the light keeps pace with the rook
  track.getTangentAt = track.getTangent;
  const trail = new THREE.Mesh(new THREE.TubeGeometry(track, steps, 0.11, 6), glow(GOLD, { vertexColors: true }));
  const trailLight = new THREE.Float32BufferAttribute(new Float32Array((steps + 1) * 7 * 3), 3);
  trail.geometry.setAttribute('color', trailLight);
  const wall = new THREE.Mesh(rampart(), glow(GOLD, { vertexColors: true }));
  wall.position.lerpVectors(to, rookTo, 0.5);
  wall.visible = trail.visible = false;
  trail.frustumCulled = false;
  const root = stage(ctx, trail, wall);
  const near = ctx.bystanders.map((o) => ({ o, d: o.position.distanceTo(rookTo) })).filter((n) => n.d < 2.3);

  const cues = [
    cue(0, () => { fx.sound('whoosh', { rate: long ? 0.85 : 1.1 }); if (long) fx.punchIn(wall.position.clone().setY(2), { zoom: 0.09, orbit: 0.08, life: 1.3 }); }),
    cue(T.rise[0]!, () => fx.burst(rookFrom, { count: 14, color: 0x9a8f80, speed: 1.2, life: 0.5, size: 0.08 })),
    cue(slam, () => {
      fx.sound('castle');
      fx.haptic(long ? [25, 30, 40] : 30);
      fx.shake(long ? 0.12 : 0.08, 0.3);
      fx.ring(rookTo, { color: GOLD, radius: long ? 2.6 : 1.9, life: 0.5 });
      fx.flash(rookTo, { color: GOLD, intensity: long ? 26 : 18, life: 0.4 });
      fx.burst(rookTo, { count: long ? 44 : 30, color: 0xa89a86, speed: 2.2, spread: 1, life: 0.6, size: 0.1, gravity: 3 });
      fx.burst(rookTo, { count: 18, color: GOLD, speed: 3, spread: 1, life: 0.5, glow: true });
    }),
  ];
  return {
    duration: T.duration,
    update(t) {
      for (const c of cues) c(t);
      if (over(t, T.duration)) {
        mover.position.copy(to); mover.rotation.copy(kingRot);
        rook.position.copy(rookTo); rook.rotation.copy(rookRot); rook.scale.setScalar(1);
        for (const n of near) n.o.position.y = 0;
        root.visible = false;
        return;
      }
      root.visible = true;
      const k = w(t, T.king), walk = ease.inOut(k);
      mover.position.lerpVectors(from, to, walk);
      mover.position.y = 0.07 * Math.abs(Math.sin(walk * Math.PI * 2)); // two strides
      lean(mover, kingRot, kingAxis, 0.11 * Math.sin(k * Math.PI));

      place(t, rook.position);
      const c = w(t, T.cross);
      lean(rook, rookRot, rookAxis, 0.24 * Math.sin(c * Math.PI * 2), long ? ease.inOut(c) * Math.PI * 2 : 0);
      squash(rook, t - slam, 0.2);

      const head = seg(t, T.rise[0]!, slam) * steps, tail = long ? 20 : 24;
      trail.visible = t < slam + 0.16;
      for (let j = 0; j <= steps; j++) trailLight.array.fill(j > head ? 0 : clamp01(1 - (head - j) / tail) ** 2, j * 21, j * 21 + 21);
      trailLight.needsUpdate = true;
      trail.material.opacity = 0.6 * (1 - seg(t, slam, slam + 0.16));

      const since = t - slam;
      wall.visible = since > 0;
      wall.scale.set(1.06, Math.max(0.01, 0.85 * ease.outBack(seg(since, 0, 0.16))), 0.56);
      wall.material.opacity = 1 - ease.inOut(seg(t, slam + 0.14, T.duration));
      for (const n of near) n.o.position.y = 0.07 * Math.sin(Math.PI * seg(since, n.d * 0.04, n.d * 0.04 + 0.18));
    },
  };
};

/** Jagged cracks that climb the pawn. Ordered by growth, so a draw range makes them spread. */
function cracks(pawn: THREE.Object3D) {
  const { h, at } = profile(pawn), pos: number[] = [], n = 9, len = 9;
  const lines = Array.from({ length: n }, (_, i) => {
    let a = ((i + rnd(-0.3, 0.3)) / n) * Math.PI * 2, y = h * rnd(0.3, 0.6);
    const dir = i % 2 ? 1 : -1;
    return Array.from({ length: len + 1 }, (_, j) => {
      const p = { a, y, w: 0.03 * (1 - j / (len + 1)) };
      a += rnd(0.08, 0.3) * (j % 2 ? 1 : -1);
      y = Math.min(h * 0.97, Math.max(0.05, y + dir * h * rnd(0.03, 0.08)));
      return p;
    });
  });
  const put = (a: number, y: number) => { const r = at(y) + 0.008; return [Math.cos(a) * r, y, Math.sin(a) * r]; };
  for (let j = 0; j < len; j++) for (const l of lines) {
    const p = l[j]!, e = l[j + 1]!, r = Math.max(0.08, at(p.y)), dp = p.w / r, de = e.w / r;
    pos.push(...put(p.a - dp, p.y), ...put(p.a + dp, p.y), ...put(e.a + de, e.y), ...put(p.a - dp, p.y), ...put(e.a + de, e.y), ...put(e.a - de, e.y));
  }
  return build(pos);
}
/** Thin blades of light from the heart of the pawn. The body hides their roots. */
function rays() {
  const pos: number[] = [], light: number[] = [], d = new THREE.Vector3(), side = new THREE.Vector3();
  for (let i = 0; i < 16; i++) {
    d.set(Math.cos(i * 2.4), rnd(-0.25, 0.9), Math.sin(i * 2.4)).normalize();
    side.crossVectors(d, UP).normalize().multiplyScalar(rnd(0.03, 0.07));
    const tip = d.clone().multiplyScalar(rnd(0.7, 1.15));
    pos.push(0, 0, 0, tip.x + side.x, tip.y, tip.z + side.z, tip.x - side.x, tip.y, tip.z - side.z);
    light.push(1, 0, 0);
  }
  return build(pos, light);
}

/** Runs after the pawn has arrived (and after any capture). The pawn is `mover`, at `to`. */
export const promote: ClipFactory = (ctx) => {
  const { mover, to, fx } = ctx, piece = ctx.promoted!, type = ctx.ev.promotion ?? 'q';
  const duration = 1.7, strike = 0.5, swap = 0.62, land = { q: 1.2, r: 0.9, b: 1.2, n: 1.22 }[type];
  const pawnRot = mover.rotation.clone(), rot = piece.rotation.clone();
  const lit = (o: THREE.Object3D) => ctx.own(o).map((m) => ({ m, color: m.emissive.clone(), i: m.emissiveIntensity }));
  const pawnMats = lit(mover), mats = lit(piece), hot = new THREE.Color(0xffc861);
  const heat = (list: typeof mats, k: number, power: number) => {
    for (const { m, color, i } of list) { m.emissive.lerpColors(color, hot, k); m.emissiveIntensity = lerp(i, power, k); }
  };
  const right = new THREE.Vector3(1, 0, 0).applyEuler(rot), heel = new THREE.Vector3(0, 0, 0.26).applyEuler(rot);

  // Nested shells add up to a soft-edged beam. Only their far walls are drawn, so the piece stands in front of the light.
  const beam = (r: number) => mergeGeometries([1, 0.94, 0.87, 0.79, 0.7, 0.6, 0.49, 0.36, 0.2].map((k) =>
    shade(new THREE.CylinderGeometry(r * k, r * k, 7, 32, 8, true).translate(0, 3.5, 0), (y) => 0.09 * (1 - y / 7) ** 1.5)));
  const crack = new THREE.Mesh(cracks(mover), glow(0xff7a18, { blending: THREE.NormalBlending })), ray = new THREE.Mesh(rays(), glow(GOLD, { vertexColors: true }));
  const column = new THREE.Mesh(beam(0.52), glow(0xffa040, { vertexColors: true, side: THREE.BackSide })), core = new THREE.Mesh(beam(0.3), glow(HOT, { vertexColors: true }));
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.014, 6, 48).rotateX(Math.PI / 2), glow(HOT));
  const height = (piece.userData.height as number) ?? 1;
  for (const o of [column, core, halo]) { o.position.copy(to); o.visible = false; }
  const root = stage(ctx, crack, ray, column, core, halo);

  const cues = [
    cue(0, () => { fx.sound('magic'); fx.punchIn(to.clone().setY(2.4), { zoom: 0.28, orbit: 0.12, life: 1.6 }); }),
    cue(strike, () => {
      fx.sound('promote');
      fx.haptic([20, 40, 60]);
      fx.flash(to, { color: HOT, intensity: 26, life: 0.5 });
      fx.shake(0.1, 0.35);
      fx.ring(to, { color: GOLD, radius: 2.4, life: 0.6 });
    }),
    cue(swap, () => fx.burst(to, { count: 50, color: GOLD, color2: HOT, speed: 3.2, spread: 0.8, life: 0.8, glow: true })),
    cue(land, () => {
      const heavy = type === 'r' || type === 'n';
      fx.sound('land', { rate: heavy ? 0.8 : 1.1 });
      fx.ring(to, { color: GOLD, radius: heavy ? 2 : 1.4, life: 0.45 });
      if (heavy) { fx.shake(0.14, 0.3); fx.haptic(40); }
      fx.burst(to, heavy ? { count: 34, color: 0xa89a86, speed: 2.2, spread: 1, life: 0.6, gravity: 3 } : { count: 20, color: HOT, speed: 1.8, spread: 1, life: 0.7, gravity: 1, glow: true });
    }),
  ];
  return {
    duration,
    update(t) {
      for (const c of cues) c(t);
      if (over(t, duration)) {
        heat(mats, 0, 0); heat(pawnMats, 0, 0);
        mover.visible = false; mover.position.copy(to); mover.rotation.copy(pawnRot); mover.scale.setScalar(1);
        piece.visible = true; piece.position.copy(to); piece.rotation.copy(rot); piece.scale.setScalar(1);
        root.visible = false;
        return;
      }
      root.visible = true;
      const charge = seg(t, 0, strike);
      mover.visible = t < swap;
      crack.visible = ray.visible = mover.visible;
      if (mover.visible) {
        const tremble = 0.02 * charge * Math.sin(t * 110);
        mover.position.copy(to).add(v.set(tremble, 0.42 * ease.inOut(charge), 0));
        lean(mover, pawnRot, right, 0, ease.in(charge) * 1.6);
        heat(pawnMats, seg(t, 0.36, swap), 1.2);
        crack.position.copy(mover.position);
        crack.quaternion.copy(mover.quaternion);
        crack.geometry.setDrawRange(0, Math.floor(ease.out(seg(t, 0.08, strike)) * 9) * 54);
        ray.position.copy(mover.position).y += 0.38;
        ray.rotation.y = t * 1.5;
        ray.scale.setScalar(Math.max(0.01, 1.15 * ease.in(seg(t, 0.15, swap))));
      }

      const open = ease.outBack(seg(t, strike, strike + 0.14)), close = ease.inOut(seg(t, 1.15, 1.55));
      column.visible = core.visible = t >= strike;
      column.scale.set(Math.max(0.02, open * (1 - close)), 1, Math.max(0.02, open * (1 - close)));
      core.scale.copy(column.scale);
      column.material.opacity = lerp(1, 0.6, seg(t, swap, swap + 0.3)) * (1 - close);
      core.material.opacity = 1 - seg(t, swap, swap + 0.18);

      piece.visible = t >= swap;
      if (!piece.visible) return;
      const k = seg(t, swap, land), rise = ease.out(k);
      heat(mats, 1 - ease.out(seg(t, swap, 1.1)), 0.9);
      piece.position.copy(to);
      if (type === 'r') { // falls like a tower block
        piece.position.y = 2.6 * (1 - k * k);
        lean(piece, rot, right, 0, (1 - k) * -1.2);
      } else if (type === 'b') { // corkscrews inwards
        const a = (1 - rise) * Math.PI * 3;
        piece.position.add(v.set(Math.cos(a) * 0.3 * (1 - rise), 0.75 * Math.sin(Math.PI * k) * (1 - k * 0.4), Math.sin(a) * 0.3 * (1 - rise)));
        lean(piece, rot, right, 0.25 * Math.sin(Math.PI * k), a);
      } else if (type === 'n') { // rears on its heels, then stamps
        const a = 0.62 * Math.sin(Math.PI * Math.min(1, k * 1.25) ** 0.8 / 2) * (1 - ease.in(seg(k, 0.72, 1)));
        lean(piece, rot, right, a);
        piece.position.add(heel).sub(v.copy(heel).applyAxisAngle(right, a));
        piece.position.y += 0.18 * Math.sin(Math.PI * k);
      } else { // pirouettes down
        piece.position.y = 0.55 * (1 - ease.inOut(k));
        lean(piece, rot, right, 0, (1 - rise) * -Math.PI * 4);
      }
      squash(piece, t - land, type === 'r' ? 0.26 : 0.16);
      if (type !== 'r') piece.scale.multiplyScalar(lerp(0.55, 1, ease.outBack(seg(t, swap, swap + 0.3))));

      const h = seg(t, land - 0.1, 1.62);
      halo.visible = h > 0;
      halo.position.y = lerp(height + 0.35, 0.03, ease.inOut(h));
      halo.scale.setScalar(1 + 0.25 * h);
      halo.material.opacity = Math.min(1, h * 6) * (1 - seg(h, 0.75, 1));
    },
  };
};

/** Replaces the capture clip when ev.captured.enPassant. Undefined means: use the pawn's normal capture. */
export const enPassant: ClipFactory | undefined = (ctx) => {
  const { mover, from, to, fx } = ctx, victim = ctx.victim!, at = ctx.victimPos!;
  const duration = 1.3, dash = 0.2, hit = 0.38, arrive = 0.52, crumble = 0.72, MIST = 0x7a5cff;
  const rot = mover.rotation.clone(), victimRot = victim.rotation.clone();
  const dir = to.clone().sub(from).normalize(), axis = UP.clone().cross(dir);
  // Bend towards the victim: the square on the other side may be occupied.
  const curve = new THREE.QuadraticBezierCurve3(from, from.clone().lerp(to, 0.5).lerp(at, 0.85), to);
  const mats = ctx.own(mover).map((m) => {
    const was = { m, opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite, color: m.emissive.clone(), i: m.emissiveIntensity };
    m.transparent = true; m.needsUpdate = true;
    return was;
  });
  const violet = new THREE.Color(MIST);

  const root = stage(ctx), body = mover.children.find((o) => o.name === 'body') ?? mover.children[0];
  const shape = (body as THREE.Mesh).geometry.clone();
  const ghosts = Array.from({ length: 6 }, (_, i) => {
    const g = new THREE.Mesh(shape, glow(i % 2 ? MIST : 0x1c0b3a, { side: THREE.FrontSide, blending: i % 2 ? THREE.AdditiveBlending : THREE.NormalBlending }));
    g.rotation.copy(rot);
    root.add(g);
    return g;
  });
  const cut = new THREE.Mesh(build([-0.75, 0, 0, 0, 0.11, 0, 0, -0.11, 0, 0.75, 0, 0, 0, -0.11, 0, 0, 0.11, 0]), glow(0xe2d8ff));
  cut.position.copy(at).y = 0.42;
  cut.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), curve.getTangent(0.5)).multiply(q.setFromAxisAngle(v.set(0, 0, 1), 0.5));
  root.add(cut);

  const { h, at: radius } = profile(victim), count = 90;
  const stone = (victim.children.find((o) => o.name === 'body') ?? victim.children[0]) as THREE.Mesh;
  const rubble = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0).scale(1.25, 0.7, 0.95), (stone.material as THREE.Material).clone(), count);
  rubble.castShadow = true;
  rubble.frustumCulled = false;
  root.add(rubble);
  const push = curve.getTangent(0.5), G = 9;
  const bits = Array.from({ length: count }, (_, i) => {
    const y = h * ((i + 0.5) / count), a = i * 2.4, r = Math.max(0.02, radius(y) - 0.05) * Math.sqrt(rnd(0.3, 1));
    const vel = new THREE.Vector3(Math.cos(a) * rnd(0.1, 0.7), rnd(0, 0.9), Math.sin(a) * rnd(0.1, 0.7)).addScaledVector(push, rnd(0, 0.7));
    const size = rnd(0.03, 0.09), drop = y - size * 0.6;
    return {
      p: new THREE.Vector3(at.x + Math.cos(a) * r, y, at.z + Math.sin(a) * r), vel, size, floor: size * 0.6,
      wait: (1 - y / h) * 0.1, land: (vel.y + Math.sqrt(vel.y ** 2 + 2 * G * Math.max(0, drop))) / G,
      axis: new THREE.Vector3().randomDirection(), spin: rnd(4, 12),
    };
  });

  const cues = [
    cue(0, () => { fx.sound('whoosh', { rate: 0.8, volume: 0.7 }); fx.burst(from, { count: 26, color: MIST, speed: 0.9, spread: 1, life: 0.7, gravity: -0.6, glow: true }); }),
    cue(hit, () => { fx.sound('hit', { rate: 1.3 }); fx.haptic(15); fx.flash(at, { color: MIST, intensity: 22, life: 0.3 }); }),
    cue(arrive, () => fx.burst(to, { count: 24, color: MIST, speed: 1, spread: 1, life: 0.6, gravity: -0.4, glow: true })),
    cue(crumble, () => {
      fx.sound('shatter', { volume: 0.8 });
      fx.haptic(30);
      fx.shake(0.06, 0.25);
      fx.burst(at, { count: 36, color: 0x8f8794, speed: 1.4, spread: 1, life: 0.7, gravity: 2, size: 0.1 });
    }),
  ];
  return {
    duration,
    update(t) {
      for (const c of cues) c(t);
      if (over(t, duration)) {
        for (const { m, opacity, transparent, depthWrite, color, i } of mats) {
          m.setValues({ opacity, transparent, depthWrite, emissiveIntensity: i });
          m.emissive.copy(color);
          m.needsUpdate = true;
        }
        mover.position.copy(to); mover.rotation.copy(rot); mover.scale.setScalar(1);
        victim.visible = false;
        root.visible = false;
        return;
      }
      root.visible = true;
      const along = (s: number) => ease.inOut(seg(s, dash, arrive));
      const mist = ease.inOut(seg(t, 0, dash)) * (1 - ease.inOut(seg(t, arrive - 0.04, 0.8)));
      for (const { m, opacity, color, i } of mats) {
        m.opacity = opacity * (1 - 0.88 * mist);
        m.depthWrite = mist < 0.4;
        m.emissive.lerpColors(color, violet, mist);
        m.emissiveIntensity = lerp(i, 0.45, mist);
      }
      curve.getPoint(along(t), mover.position);
      lean(mover, rot, axis, 0.5 * Math.sin(Math.PI * along(t)));
      const pop = ease.outBack(seg(t, arrive, 0.82));
      mover.scale.set(1 + 0.12 * mist, t < arrive ? 1 - 0.25 * mist : lerp(0.75, 1, pop), 1 + 0.12 * mist);

      ghosts.forEach((g, i) => {
        const lag = 0.028 * (i + 1);
        curve.getPoint(along(t - lag), g.position);
        g.rotation.copy(mover.rotation);
        g.scale.copy(mover.scale).multiplyScalar(1 + 0.05 * i);
        g.material.opacity = (i % 2 ? 0.2 : 0.4) * (1 - i / 7) * seg(t, 0.04, dash) * (1 - seg(t, arrive, arrive + 0.24));
        g.visible = g.material.opacity > 0.001;
      });

      const slash = seg(t, hit - 0.05, hit + 0.3);
      cut.visible = slash > 0 && slash < 1;
      cut.scale.set(ease.out(slash) * 1.2, 1.6 * (1 - slash), 1);

      victim.visible = t < crumble;
      const stun = seg(t, hit, crumble);
      lean(victim, victimRot, axis, stun ? 0.2 * ease.out(stun) + 0.03 * Math.sin(t * 90) * stun : 0);

      rubble.visible = !victim.visible;
      if (!rubble.visible) return;
      bits.forEach((b, i) => {
        const s = Math.max(0, t - crumble - b.wait), a = Math.min(s, b.land);
        v.copy(b.p).addScaledVector(b.vel, a).y = Math.max(b.floor, b.p.y + b.vel.y * a - (G / 2) * a * a);
        rubble.setMatrixAt(i, m4.compose(v, q.setFromAxisAngle(b.axis, b.spin * a), s3.setScalar(b.size * Math.max(0.001, 1 - ease.in(seg(t, 1, duration))))));
      });
      rubble.instanceMatrix.needsUpdate = true;
    },
  };
};
