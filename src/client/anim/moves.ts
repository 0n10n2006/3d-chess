import * as THREE from 'three';
import type { PieceSymbol } from '../../shared/protocol.ts';
import type { AnimCtx, ClipFactory, GaitMap } from './types.ts';
import { cue, ease, lerp, seg } from './util.ts';

const UP = new THREE.Vector3(0, 1, 0), DUST = 0x8f8577;
const RADIUS: Record<PieceSymbol, number> = { p: 0.285, r: 0.32, n: 0.33, b: 0.32, q: 0.35, k: 0.36 };
const steps = (dist: number) => (dist > 1.5 ? 2 : 1); // pawn hops: a diagonal is still one

/** Seconds from the start of a gait until the piece is on `to`. The rest of the clip is follow-through. */
export const contactTime = (piece: PieceSymbol, dist: number): number => ({
  p: 0.08 + steps(dist) * 0.17, n: 0.56, b: 0.32 + dist * 0.028, r: 0.32 + dist * 0.036, q: 0.36 + dist * 0.024, k: 0.6,
})[piece];
const SETTLE: Record<PieceSymbol, number> = { p: 0.25, n: 0.22, b: 0.17, r: 0.22, q: 0.2, k: 0.18 };

interface Pose { k?: number; y?: number; lean?: number; roll?: number; yaw?: number; squash?: number }
/** Bell curve: 0 at both ends, 1 in the middle. */
const arc = (k: number) => Math.sin(k * Math.PI);
/** Damped swing that is exactly 0 at both ends of the settle. */
const wobble = (s: number, swings: number) => Math.sin(s * Math.PI * 2 * swings) * (1 - s) ** 2;

/** Everything the gaits share. All poses are offsets from how the mover stood at the start, so Black's half turn survives. */
function rig({ mover, from, to, ev, fx }: AnimCtx) {
  const dir = to.clone().sub(from), dist = dir.length(), side = new THREE.Vector3(), radius = RADIUS[ev.piece];
  dir.normalize();
  side.crossVectors(UP, dir); // turning about this axis tips the top towards the target
  const rot0 = mover.rotation.clone(), q0 = mover.quaternion.clone(), q = new THREE.Quaternion();
  const contact = contactTime(ev.piece, dist), duration = contact + SETTLE[ev.piece];
  const at = (k: number, lateral = 0) => from.clone().lerp(to, k).addScaledVector(side, lateral);
  return {
    dir, dist, contact, duration, at,
    pose({ k = 1, y = 0, lean = 0, roll = 0, yaw = 0, squash = 1 }: Pose) {
      const wide = 1 / Math.sqrt(squash);
      mover.position.lerpVectors(from, to, k);
      // The pivot is the centre of the base: raise a tilted piece so that its edge rests on the board.
      mover.position.y = y + radius * wide * Math.sin(Math.min(1, Math.hypot(lean, roll)));
      mover.quaternion.setFromAxisAngle(dir, roll).multiply(q.setFromAxisAngle(side, lean)).multiply(q.setFromAxisAngle(UP, yaw)).multiply(q0);
      mover.scale.set(wide, squash, wide);
    },
    /** True on the last frame, after placing the mover exactly. "Fast" may stop a rounding error short of `duration`. */
    finish(t: number) {
      if (t < duration - 1e-6) return false;
      mover.position.copy(to);
      mover.rotation.copy(rot0);
      mover.scale.setScalar(1);
      return true;
    },
    /** Runs fn(place, i) as the piece passes each of `n` evenly spaced points. Feed it the travelled fraction. */
    along(n: number, fn: (k: number, i: number) => void) {
      const marks = Array.from({ length: n }, (_, i) => cue((i + 0.5) / n, () => fn((i + 0.5) / n, i)));
      return (k: number) => { for (const m of marks) m(k); };
    },
    dust(k: number, count: number, speed = 1.2, size = 0.12) {
      fx.burst(at(k), { count, color: DUST, speed, spread: 0.8, gravity: 1.5, life: 0.5, size, glow: false });
    },
    /** Landing dust: thrown outwards from the rim, because the piece hides anything under its base. */
    puff(count: number, speed: number, size: number) {
      for (let i = 0; i < 6; i++) {
        const out = new THREE.Vector3(Math.cos((i * Math.PI) / 3), 0, Math.sin((i * Math.PI) / 3));
        fx.burst(to.clone().addScaledVector(out, radius), { count: Math.ceil(count / 6), color: DUST, dir: out.setY(0.25).normalize(), speed, spread: 0.4, gravity: 1.5, life: 0.5, size, glow: false });
      }
    },
  };
}

/** A streak of light on the board from fraction a to fraction b of the path, bright at the head. */
function streak({ temp, from, to }: AnimCtx, color: number, width: number) {
  const geo = new THREE.PlaneGeometry(1, width, 12, 2).rotateX(-Math.PI / 2).translate(0.5, 0, 0);
  const pos = geo.attributes.position!, col = new Float32Array(pos.count * 3), c = new THREE.Color(color);
  for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i)) < 1e-6) c.clone().multiplyScalar(pos.getX(i) ** 1.6).toArray(col, i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const mesh = temp(new THREE.Mesh(geo, mat)), dist = from.distanceTo(to);
  mesh.visible = false;
  mesh.rotation.y = Math.atan2(from.z - to.z, to.x - from.x);
  return {
    show(a: number, b: number, opacity: number) {
      mesh.visible = opacity > 0.01 && b - a > 0.001;
      mesh.position.lerpVectors(from, to, a).y = 0.035; // above the square marks
      mesh.scale.x = Math.max(0.001, (b - a) * dist);
      mat.opacity = opacity;
    },
    hide: () => { mesh.visible = false; },
  };
}

/** Plucky: a waddling hop per square, then a brave little stamp on the spot. Two squares become a charge. */
const pawn: ClipFactory = (ctx) => {
  const { fx } = ctx, r = rig(ctx), n = steps(r.dist), hop = 0.17, stampAt = r.contact + 0.12;
  const feet = Array.from({ length: n }, (_, i) => cue(0.08 + (i + 1) * hop, () => { fx.sound('step', { rate: 1.1 + i * 0.15 }); r.dust((i + 1) / n, 8, 1.2, 0.14); }));
  const stamp = cue(stampAt, () => { fx.sound('land', { volume: 0.6, rate: 1.4 }); r.puff(18, 1.6, 0.17); fx.shake(0.012, 0.15); fx.haptic(8); });
  return {
    duration: r.duration,
    update(t) {
      for (const f of feet) f(t);
      stamp(t);
      if (r.finish(t)) return;
      if (t < 0.08) { const a = ease.inOut(t / 0.08); r.pose({ k: 0, squash: 1 - 0.2 * a, lean: -0.1 * a }); return; }
      if (t < r.contact) {
        const x = (t - 0.08) / hop, i = Math.min(n - 1, Math.floor(x)), u = x - i;
        const first = i ? 0.88 : 0.8; // rises out of the crouch, stretches in the air, lands squashed
        r.pose({
          k: (i + lerp(u, ease.inOut(u), 0.5)) / n, y: arc(u) * (n > 1 ? 0.24 : 0.28), roll: arc(u) * (i % 2 ? -0.16 : 0.16),
          lean: lerp(i ? 0.12 : -0.1, n > 1 ? 0.12 : 0.04, u) + arc(u) * (n > 1 ? 0.2 : 0.12), squash: lerp(first, 0.88, u) + arc(u) * 0.24,
        });
        return;
      }
      if (t < stampAt) {
        const u = seg(t, r.contact, stampAt);
        r.pose({ y: arc(u ** 0.8) * 0.18, lean: lerp(n > 1 ? 0.12 : 0.04, 0, u) - arc(u) * 0.12, squash: lerp(0.88, 0.68, u) + arc(u) * 0.3 });
        return;
      }
      const s = seg(t, stampAt, r.duration);
      r.pose({ squash: 1 - 0.32 * (1 - s) ** 2 * Math.cos(s * Math.PI * 2.5) });
    },
  };
};

/** Gathers, rears, then leaps clean over a king and comes down hard on the front of its base. */
const knight: ClipFactory = (ctx) => {
  const { fx, mover } = ctx, r = rig(ctx), off = 0.23;
  // Turn towards the jump, but never so far that it must whirl back round.
  const face = new THREE.Vector3(0, 0, -1).applyQuaternion(mover.quaternion);
  const yaw = THREE.MathUtils.clamp(Math.atan2(face.z * r.dir.x - face.x * r.dir.z, face.dot(r.dir)), -0.7, 0.7);
  const rear = cue(0.1, () => fx.sound('gallop'));
  const jump = cue(off, () => { fx.sound('whoosh', { volume: 0.6 }); r.dust(0, 16, 1.6); });
  const land = cue(r.contact, () => {
    fx.sound('land'); fx.haptic(18); fx.shake(0.05, 0.25);
    r.puff(42, 2.6, 0.24); fx.ring(r.at(1), { color: 0xcbb994, radius: 0.95, life: 0.35 });
  });
  return {
    duration: r.duration,
    update(t) {
      rear(t); jump(t); land(t);
      if (r.finish(t)) return;
      if (t < off) {
        const g = ease.inOut(seg(t, 0, 0.1)), up = ease.inOut(seg(t, 0.09, off));
        r.pose({ k: 0, lean: 0.12 * g * (1 - up) - 0.5 * up, squash: 1 - 0.18 * g + 0.24 * up, yaw: yaw * up });
      } else if (t < r.contact) {
        // Height leads distance on the way up and lags on the way down, so tall neighbours are cleared.
        const u = seg(t, off, r.contact);
        r.pose({ k: ease.inOut(u), y: 1.5 * (1 - Math.abs(2 * u - 1) ** 2.6), lean: lerp(-0.5, 0.34, ease.inOut(u)), squash: 1.06 - 0.06 * seg(u, 0.7, 1), yaw: yaw * (1 - ease.inOut(seg(u, 0.55, 1))) });
      } else {
        const s = seg(t, r.contact, r.duration);
        r.pose({ lean: 0.34 * (1 - s) ** 3 * Math.cos(s * Math.PI * 2), squash: 1 - 0.26 * (1 - s) ** 2 * Math.sin(Math.min(1, s * 5) * Math.PI / 2) * Math.cos(s * Math.PI * 1.5) });
      }
    },
  };
};

/** Floats up, leans into the diagonal and sweeps along it, drawing a thread of light. */
const bishop: ClipFactory = (ctx) => {
  const { fx } = ctx, r = rig(ctx), light = streak(ctx, 0xffd890, 0.34), turn = r.dir.x < 0 ? 1 : -1;
  const go = cue(0.05, () => fx.sound('slide', { volume: 0.6, rate: 1.25 }));
  const motes = r.along(Math.min(8, Math.ceil(r.dist)), (k) => fx.burst(r.at(k), { count: 4, color: 0xffe2a0, color2: 0xffffff, speed: 0.4, spread: 1, gravity: -0.5, life: 0.6, size: 0.11, glow: true }));
  const land = cue(r.contact + 0.08, () => { fx.sound('land', { volume: 0.35, rate: 1.3 }); fx.ring(r.at(1), { color: 0xffd890, radius: 0.6, life: 0.35 }); });
  return {
    duration: r.duration,
    update(t) {
      const k = ease.inOut(seg(t, 0.05, r.contact)), s = seg(t, r.contact, r.duration);
      go(t); motes(k); land(t);
      if (r.finish(t)) return light.hide();
      const lift = ease.inOut(seg(t, 0, 0.14)), bank = arc(seg(t, 0.05, r.contact));
      r.pose({
        k, y: 0.09 * lift * (1 - ease.inOut(s)), lean: -0.1 * arc(seg(t, 0, 0.12)) + 0.32 * bank - 0.16 * wobble(s, 1),
        roll: 0.08 * turn * bank, yaw: 0.7 * turn * bank,
      });
      light.show(ease.in(seg(t, 0.15, r.duration)), k, 0.5 * (1 - s));
    },
    end: light.hide,
  };
};

/** Grinds away from rest, gathers speed all the way and stops dead, rocking on its front edge. */
const rook: ClipFactory = (ctx) => {
  const { fx } = ctx, r = rig(ctx), back = r.dir.clone().negate().setY(0.35).normalize();
  const go = cue(0.02, () => fx.sound('slide', { rate: 0.7 }));
  const grind = r.along(Math.min(9, Math.ceil(r.dist * 1.4)), (k, i) => {
    fx.burst(r.at(k, i % 2 ? 0.26 : -0.26), { count: 12, color: 0xffa030, color2: 0xffc850, speed: 2.6, spread: 0.25, dir: back, gravity: 7, life: 0.4, size: 0.1, glow: true });
    r.dust(k, 7, 0.9, 0.2);
  });
  const stop = cue(r.contact, () => {
    fx.sound('land', { rate: 0.7 }); fx.haptic(25); fx.shake(0.06, 0.25); r.puff(36, 2.2, 0.24);
    fx.burst(r.at(1), { count: 28, color: 0xffa030, color2: 0xffc850, speed: 3, spread: 0.35, dir: r.dir.clone().setY(0.3).normalize(), gravity: 8, life: 0.4, size: 0.1, glow: true });
  });
  return {
    duration: r.duration,
    update(t) {
      const u = seg(t, 0.07, r.contact), k = u ** 2.3, s = seg(t, r.contact, r.duration);
      go(t); grind(k); stop(t);
      if (r.finish(t)) return;
      const rumble = Math.sin(t * 150) * 0.014 * Math.min(1, t * 12) * (t < r.contact ? 1 : 0);
      r.pose({ k, roll: rumble, lean: t < r.contact ? -0.1 * ease.inOut(seg(t, 0, 0.12)) * (1 - 0.6 * u) : 0.2 * wobble(s, 1.25) - 0.04 * (1 - s) ** 6, squash: 1 - 0.05 * arc(Math.min(1, s * 2)) });
    },
  };
};

/** One imperious turn along the way, robes of light behind her, and a last flourish on arrival. */
const queen: ClipFactory = (ctx) => {
  const { fx } = ctx, r = rig(ctx), wake = streak(ctx, 0xc77dff, 0.62), core = streak(ctx, 0xffd9f4, 0.16);
  const go = cue(0.04, () => { fx.sound('whoosh', { volume: 0.6 }); fx.sound('slide', { volume: 0.4, rate: 1.4 }); });
  const shimmer = r.along(Math.min(10, Math.ceil(r.dist * 1.6)), (k, i) => fx.burst(r.at(k, i % 2 ? 0.2 : -0.2), { count: 5, color: 0xe6a8ff, color2: 0xffe6a0, speed: 0.6, spread: 1, gravity: -0.4, life: 0.7, size: 0.12, glow: true }));
  const flourish = cue(r.contact, () => {
    fx.sound('land', { volume: 0.5, rate: 1.1 }); fx.haptic(12);
    fx.ring(r.at(1), { color: 0xd9a0ff, radius: 0.85, life: 0.4 });
    fx.burst(r.at(1), { count: 20, color: 0xe6a8ff, color2: 0xffe6a0, speed: 1.6, spread: 0.6, dir: UP.clone(), gravity: 2.5, life: 0.6, size: 0.11, glow: true });
  });
  return {
    duration: r.duration,
    update(t) {
      const k = ease.inOut(seg(t, 0.06, r.contact)), s = seg(t, r.contact, r.duration);
      go(t); shimmer(k); flourish(t);
      if (r.finish(t)) { wake.hide(); core.hide(); return; }
      const glide = arc(seg(t, 0.06, r.contact)), circle = seg(t, 0.06, r.contact) * Math.PI * 2;
      r.pose({
        k, y: 0.05 * glide, yaw: Math.PI * 2 * ease.inOut(seg(t, 0, r.contact + 0.14)), squash: 1 - 0.07 * arc(seg(t, 0, 0.14)) + 0.05 * arc(s),
        lean: 0.2 * glide - 0.12 * arc(s) * (1 - s), roll: 0.13 * Math.sin(circle) * glide,
      });
      const tail = ease.in(seg(t, 0.18, r.duration)), glow = (1 - s) * (0.42 + 0.12 * Math.sin(t * 45));
      wake.show(tail, k, glow);
      core.show(tail, k, glow);
    },
    end() { wake.hide(); core.hide(); },
  };
};

/** Two slow, heavy strides. His own pieces dip their heads as he passes. */
const king: ClipFactory = (ctx) => {
  const { fx, mover, bystanders, to } = ctx, r = rig(ctx), start = 0.08, stride = (r.contact - start) / 2;
  const court = bystanders.filter((p) => p.userData.color === mover.userData.color && p.position.distanceTo(to) < 1.6).map((p) => {
    const towards = to.clone().sub(p.position).setY(0), far = towards.length();
    return { p, pos: p.position.clone(), rot: p.rotation.clone(), q: p.quaternion.clone(), axis: UP.clone().cross(towards.normalize()), wait: far * 0.08 };
  });
  const bow = new THREE.Quaternion();
  const rise = () => { for (const c of court) { c.p.position.copy(c.pos); c.p.rotation.copy(c.rot); } };
  const feet = [1, 2].map((i) => cue(start + i * stride, () => {
    fx.sound('step', { rate: 0.6, volume: i === 2 ? 1 : 0.8 }); fx.shake(i === 2 ? 0.03 : 0.015, 0.2); fx.haptic(i === 2 ? 20 : 10);
    if (i === 1) r.dust(0.5, 12, 1.8, 0.2);
    else r.puff(24, 1.4, 0.2);
    if (i === 2) fx.ring(r.at(1), { color: 0xffd070, radius: 0.8, life: 0.4 });
  }));
  return {
    duration: r.duration,
    update(t) {
      for (const f of feet) f(t);
      if (r.finish(t)) return rise();
      for (const c of court) {
        const a = 0.13 * arc(ease.inOut(seg(t, 0.1 + c.wait, r.duration - 0.02)));
        c.p.quaternion.copy(c.q).premultiply(bow.setFromAxisAngle(c.axis, a));
        c.p.position.y = c.pos.y + 0.3 * Math.sin(a);
      }
      const x = Math.max(0, (t - start) / stride), i = Math.min(1, Math.floor(x)), u = Math.min(1, x - i), s = seg(t, r.contact, r.duration);
      if (s > 0) return r.pose({ lean: -0.07 * arc(s), squash: 1 - 0.07 * arc(Math.min(1, s * 1.6)) });
      // Rocks onto one side, swings forward, sets the weight down.
      r.pose({
        k: (i + ease.inOut(u)) / 2, y: 0.05 * arc(u), roll: (i ? -0.15 : 0.15) * arc(u), lean: -0.05 * arc(seg(t, 0, start * 2)) + 0.06 * arc(u),
        squash: 1 + 0.03 * arc(u) - (i ? 0.05 * (1 - seg(u, 0, 0.3)) * seg(u, 0, 0.06) : 0),
      });
    },
    end: rise,
  };
};

export const gaits: GaitMap = { p: pawn, n: knight, b: bishop, r: rook, q: queen, k: king };
