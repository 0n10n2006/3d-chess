import * as THREE from 'three';
import type { BurstOpts, Fx, SoundName } from './types.ts';

export interface FxHost { scene: THREE.Scene; settings(): { sound: boolean; volume: number; haptics: boolean; level: 'full' | 'fast' } }

const MAX = 1500;
/** Baseline effects: one pooled particle cloud, one ring, one light. The finale agent owns this file. */
export class FxSystem implements Fx {
  /** The view adds these to its base camera pose every frame. */
  readonly camera = { shake: new THREE.Vector3(), focus: new THREE.Vector3(), zoom: 0, orbit: 0 };
  timeScale = 1;
  #host: FxHost;
  #pos = new Float32Array(MAX * 3);
  #col = new Float32Array(MAX * 3);
  #p: { v: THREE.Vector3; life: number; g: number }[] = [];
  #next = 0;
  #points: THREE.Points;
  #light = new THREE.PointLight(0xffffff, 0, 8);
  #shake = { a: 0, t: 0, life: 1 };
  #flash = { i: 0, t: 0, life: 1 };
  #slow = 0;

  constructor(host: FxHost) {
    this.#host = host;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.#pos.fill(-99), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.#col, 3));
    this.#points = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.09, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.#points.frustumCulled = false;
    for (let i = 0; i < MAX; i++) this.#p.push({ v: new THREE.Vector3(), life: 0, g: 0 });
    host.scene.add(this.#points, this.#light);
  }
  burst(at: THREE.Vector3, o: BurstOpts = {}) {
    const c = new THREE.Color(o.color ?? 0xffb050);
    for (let n = o.count ?? 40; n > 0; n--) {
      const i = this.#next++ % MAX, p = this.#p[i]!;
      p.v.randomDirection().multiplyScalar((o.speed ?? 3) * Math.random());
      p.v.y = Math.abs(p.v.y);
      p.life = (o.life ?? 0.8) * (0.5 + Math.random() / 2);
      p.g = o.gravity ?? 6;
      at.toArray(this.#pos, i * 3);
      this.#pos[i * 3 + 1]! += 0.3;
      c.toArray(this.#col, i * 3);
    }
  }
  ring() {}
  flash(at: THREE.Vector3, o: { color?: number; intensity?: number; life?: number } = {}) {
    this.#light.color.set(o.color ?? 0xffffff);
    this.#light.position.copy(at).y += 1;
    this.#flash = { i: o.intensity ?? 20, t: 0, life: o.life ?? 0.4 };
  }
  shake(amount: number, life = 0.35) { this.#shake = { a: amount, t: 0, life }; }
  punchIn() {}
  slowmo(scale: number, life: number) { this.timeScale = scale; this.#slow = life; }
  sound(_name: SoundName, _o?: { volume?: number; rate?: number }) {}
  haptic(pattern: number | number[]) { if (this.#host.settings().haptics) navigator.vibrate?.(pattern); }

  /** dt is real seconds. */
  update(dt: number) {
    for (let i = 0; i < MAX; i++) {
      const p = this.#p[i]!;
      if (p.life <= 0) continue;
      p.life -= dt;
      p.v.y -= p.g * dt;
      this.#pos[i * 3]! += p.v.x * dt;
      this.#pos[i * 3 + 1] = p.life <= 0 ? -99 : Math.max(0.02, this.#pos[i * 3 + 1]! + p.v.y * dt);
      this.#pos[i * 3 + 2]! += p.v.z * dt;
    }
    this.#points.geometry.attributes.position!.needsUpdate = true;
    this.#points.geometry.attributes.color!.needsUpdate = true;
    const s = this.#shake, a = s.a * Math.max(0, 1 - (s.t += dt) / s.life);
    this.camera.shake.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(a);
    const f = this.#flash;
    this.#light.intensity = f.i * Math.max(0, 1 - (f.t += dt) / f.life);
    if ((this.#slow -= dt) <= 0) this.timeScale = 1;
  }
  /** Called on skip: remove everything visible at once. */
  clear() {
    for (const p of this.#p) p.life = 0;
    this.#pos.fill(-99);
    this.#shake.a = this.#flash.i = this.#slow = 0;
    this.timeScale = 1;
  }
  dispose() { this.#points.geometry.dispose(); (this.#points.material as THREE.Material).dispose(); this.#points.removeFromParent(); this.#light.removeFromParent(); }
}
