import * as THREE from 'three';
import type { BurstOpts, Fx, SoundName } from './types.ts';
import { playSound } from './sound.ts';
import { clamp01, ease, lerp, seg } from './util.ts';

export interface FxHost { scene: THREE.Scene; settings(): { sound: boolean; volume: number; haptics: boolean; level: 'full' | 'fast' } }

const MAX = 2048, STRIDE = 18, RINGS = 8, RING_STRIDE = 9;
const MIN_ZOOM = 1e-3;

// Particles and rings are launched once on the CPU, then flown entirely by the vertex shader from uTime.
// Output is premultiplied: alpha 0 adds light (embers), alpha 1 covers (dust), so both share one draw call.
const OUTPUT = /* glsl */ `
  void emit(vec3 c, float a, float add) {
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * a, a * (1.0 - add));
  }`;
const material = (vertexShader: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({
  vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
});
const POINT_VERT = /* glsl */ `
  uniform float uTime, uHeight;
  attribute vec4 aVel, aFrom, aTo; // velocity+life, colour+size, colour+gravity
  attribute float aBirth;
  attribute vec2 aKind; // glow, seed
  varying vec3 vColor; varying float vAlpha, vGlow;
  void main() {
    float age = uTime - aBirth, life = aVel.w;
    gl_Position = vec4(0.0, 0.0, 9.0, 1.0); gl_PointSize = 0.0;
    vColor = vec3(0.0); vAlpha = 0.0; vGlow = aKind.x;
    if (life <= 0.0 || age < 0.0 || age >= life) return;
    float k = age / life, drag = mix(2.6, 0.9, vGlow);
    vec3 p = position + aVel.xyz * (1.0 - exp(-drag * age)) / drag;
    p.y -= 0.5 * aTo.w * age * age;
    float sway = aKind.y * 40.0 + age * 5.0;
    p.xz += vec2(sin(sway), cos(sway * 1.3)) * 0.05 * k;
    p.y = max(p.y, 0.03);
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float grow = mix(0.7 + 1.5 * sqrt(k), 1.0 - 0.75 * k, vGlow);
    float px = aFrom.w * grow * uHeight * 0.5 * projectionMatrix[1][1] / -mv.z;
    gl_PointSize = max(px, 1.5);
    vColor = mix(aFrom.rgb, aTo.rgb, smoothstep(0.0, 0.75, k)) * mix(1.0, 2.2 - 1.2 * k, vGlow);
    float twinkle = 0.75 + 0.25 * sin(age * 30.0 + aKind.y * 60.0);
    vAlpha = mix(0.6 * smoothstep(0.0, 0.08, k) * (1.0 - k), (1.0 - k * k) * twinkle, vGlow) * min(1.0, px / 1.5);
  }`;
const POINT_FRAG = /* glsl */ `
  varying vec3 vColor; varying float vAlpha, vGlow;
  ${OUTPUT}
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d >= 1.0) discard;
    float soft = (1.0 - d) * (1.0 - d);
    float core = smoothstep(0.55, 0.1, d);
    emit(vColor * (1.0 + core * vGlow), vAlpha * mix(smoothstep(1.0, 0.2, d), soft * 0.7 + core * 0.6, vGlow), vGlow);
  }`;
const RING_VERT = /* glsl */ `
  uniform float uTime;
  attribute vec4 aAt, aTint; // centre+radius, colour+birth
  attribute float aLife;
  varying vec2 vUv; varying vec3 vColor; varying float vK;
  void main() {
    vK = aLife > 0.0 ? (uTime - aTint.w) / aLife : 1.0;
    vUv = position.xy; vColor = aTint.rgb;
    if (vK < 0.0 || vK >= 1.0) { gl_Position = vec4(0.0, 0.0, 9.0, 1.0); return; }
    gl_Position = projectionMatrix * viewMatrix * vec4(aAt.x + position.x * aAt.w, aAt.y, aAt.z + position.y * aAt.w, 1.0);
  }`;
const RING_FRAG = /* glsl */ `
  varying vec2 vUv; varying vec3 vColor; varying float vK;
  ${OUTPUT}
  void main() {
    float d = length(vUv), front = 1.0 - pow(1.0 - vK, 3.0), w = mix(0.16, 0.05, vK);
    if (d >= 1.0) discard;
    float edge = smoothstep(front * 0.94, front * 0.94 - w, d);
    float lead = smoothstep(front * 0.94 + 0.05, front * 0.94, d);
    float a = lead * (1.0 - edge) + 0.28 * edge * smoothstep(0.0, front + 0.01, d);
    emit(vColor * (1.6 - 0.6 * vK), a * (1.0 - vK) * smoothstep(1.0, 0.95, d), 0.85);
  }`;

/** All shared effects: one particle cloud, one ring batch and one light, all created up front so nothing compiles mid-game. */
export class FxSystem implements Fx {
  /** The view adds these to its base camera pose every frame. */
  readonly camera = { shake: new THREE.Vector3(), focus: new THREE.Vector3(), zoom: 0, orbit: 0 };
  timeScale = 1;
  #host: FxHost;
  #time = { value: 0 };
  #liveUntil = 0;
  #next = 0;
  #nextRing = 0;
  #data = new THREE.InterleavedBuffer(new Float32Array(MAX * STRIDE), STRIDE);
  #ringData = new THREE.InstancedInterleavedBuffer(new Float32Array(RINGS * RING_STRIDE), RING_STRIDE);
  #points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  #rings: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  #light = new THREE.PointLight(0xffffff, 0, 8);
  #shake = { a: 0, t: 0, life: 1 };
  #flash = { i: 0, t: 0, life: 1 };
  #slow = { scale: 1, t: 0, life: 0 };
  #punch = { t: 0, life: 0, focus: new THREE.Vector3(), zoom: 0, orbit: 0, focus0: new THREE.Vector3(), zoom0: 0, orbit0: 0 };
  #view = { focus: new THREE.Vector3(), zoom: 0, orbit: 0 };
  #clock = 0; // real seconds, drives the shake noise
  #a = new THREE.Color();
  #b = new THREE.Color();
  #v = new THREE.Vector3();
  #size = new THREE.Vector2();

  constructor(host: FxHost) {
    this.#host = host;
    const attr = (g: THREE.BufferGeometry, b: THREE.InterleavedBuffer, list: [string, number][]) => {
      let at = 0;
      for (const [name, n] of list) { g.setAttribute(name, new THREE.InterleavedBufferAttribute(b, n, at)); at += n; }
    };
    this.#data.setUsage(THREE.DynamicDrawUsage);
    this.#ringData.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.BufferGeometry();
    attr(g, this.#data, [['position', 3], ['aBirth', 1], ['aVel', 4], ['aFrom', 4], ['aTo', 4], ['aKind', 2]]);
    const height = { value: 1 };
    this.#points = new THREE.Points(g, material(POINT_VERT, POINT_FRAG, { uTime: this.#time, uHeight: height }));
    this.#points.onBeforeRender = (r) => { height.value = r.getDrawingBufferSize(this.#size).y; };

    const q = new THREE.InstancedBufferGeometry();
    q.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    q.setIndex([0, 1, 2, 0, 2, 3]);
    q.instanceCount = RINGS;
    attr(q, this.#ringData, [['aAt', 4], ['aTint', 4], ['aLife', 1]]);
    this.#rings = new THREE.Mesh(q, material(RING_VERT, RING_FRAG, { uTime: this.#time }));
    this.#points.frustumCulled = this.#rings.frustumCulled = false;
    this.#rings.renderOrder = 9;
    this.#points.renderOrder = 10;
    this.#light.name = 'fx';
    host.scene.add(this.#points, this.#rings, this.#light);
  }

  /** Emits from exactly `at`. Without `dir` particles fly up and outwards; `gravity` below 0 makes them rise. */
  burst(at: THREE.Vector3, o: BurstOpts = {}) {
    const full = this.#host.settings().level === 'full', glow = o.glow ?? true;
    const count = Math.min(400, Math.round((o.count ?? 40) * (full ? 1 : 0.5)));
    const speed = o.speed ?? 3, spread = clamp01(o.spread ?? 1), life = o.life ?? 0.8, size = o.size ?? 0.09, gravity = o.gravity ?? 6;
    const a = this.#a.set(o.color ?? 0xffb050), b = this.#b, v = this.#v, d = this.#data.array;
    if (o.color2 !== undefined) b.set(o.color2);
    else if (glow) b.copy(a).multiply({ r: 0.9, g: 0.3, b: 0.2 } as THREE.Color); // embers cool towards red
    else b.copy(a).multiplyScalar(0.55);
    let dx = 0, dy = 1, dz = 0;
    if (o.dir) { const l = o.dir.length() || 1; dx = o.dir.x / l; dy = o.dir.y / l; dz = o.dir.z / l; }
    for (let n = 0; n < count; n++) {
      const i = this.#next, p = i * STRIDE;
      this.#next = (i + 1) % MAX;
      v.randomDirection();
      const ox = v.x, oy = v.y, oz = v.z;
      v.multiplyScalar(spread);
      v.x += dx * (1 - spread); v.y += dy * (1 - spread); v.z += dz * (1 - spread);
      if (!o.dir) v.y = Math.abs(v.y);
      v.normalize().multiplyScalar(speed * (0.3 + 0.7 * Math.random()));
      const tint = 0.8 + 0.4 * Math.random(), age = life * (0.5 + 0.5 * Math.random());
      d[p] = at.x + ox * 0.06; d[p + 1] = Math.max(0.03, at.y + oy * 0.06); d[p + 2] = at.z + oz * 0.06;
      d[p + 3] = this.#time.value;
      d[p + 4] = v.x; d[p + 5] = v.y; d[p + 6] = v.z; d[p + 7] = age;
      d[p + 8] = a.r * tint; d[p + 9] = a.g * tint; d[p + 10] = a.b * tint; d[p + 11] = size * (0.55 + 0.9 * Math.random());
      d[p + 12] = b.r * tint; d[p + 13] = b.g * tint; d[p + 14] = b.b * tint; d[p + 15] = gravity;
      d[p + 16] = glow ? 1 : 0; d[p + 17] = Math.random();
      this.#data.addUpdateRange(p, STRIDE); // three merges neighbours
    }
    this.#data.needsUpdate = true;
    this.#liveUntil = Math.max(this.#liveUntil, this.#time.value + life);
  }

  ring(at: THREE.Vector3, o: { color?: number; radius?: number; life?: number } = {}) {
    const c = this.#a.set(o.color ?? 0xffc070), d = this.#ringData.array, p = this.#nextRing * RING_STRIDE, life = o.life ?? 0.6;
    this.#nextRing = (this.#nextRing + 1) % RINGS;
    d[p] = at.x; d[p + 1] = 0.035; d[p + 2] = at.z; d[p + 3] = o.radius ?? 1.5; // just above the square marks
    d[p + 4] = c.r; d[p + 5] = c.g; d[p + 6] = c.b; d[p + 7] = this.#time.value;
    d[p + 8] = life;
    this.#ringData.needsUpdate = true;
    this.#liveUntil = Math.max(this.#liveUntil, this.#time.value + life);
  }

  flash(at: THREE.Vector3, o: { color?: number; intensity?: number; life?: number } = {}) {
    const i = o.intensity ?? 20;
    if (this.#light.intensity > i) return; // a dim flash never cuts a bright one short
    this.#light.color.set(o.color ?? 0xffffff);
    this.#light.position.copy(at).y += 1;
    this.#flash = { i, t: 0, life: o.life ?? 0.4 };
  }

  shake(amount: number, life = 0.35) {
    if (this.#host.settings().level === 'fast') return;
    const s = this.#shake, left = s.a * (1 - clamp01(s.t / s.life)) ** 2;
    if (amount >= left) this.#shake = { a: amount, t: 0, life };
  }

  /** zoom 0..0.6 is how far the camera travels towards `at`; orbit is in radians. Overlapping calls blend. */
  punchIn(at: THREE.Vector3, o: { zoom?: number; orbit?: number; life?: number } = {}) {
    if (this.#host.settings().level === 'fast') return;
    const p = this.#punch, v = this.#view;
    if (v.zoom < MIN_ZOOM) v.focus.copy(at);
    p.focus0.copy(v.focus); p.zoom0 = v.zoom; p.orbit0 = v.orbit;
    p.focus.copy(at);
    p.zoom = THREE.MathUtils.clamp(o.zoom ?? 0.22, 0, 0.6);
    p.orbit = o.orbit ?? 0.1;
    p.life = o.life ?? 1.2;
    p.t = 0;
  }

  /** Overlapping calls keep the slowest speed and the longest time. Speed eases back over the last quarter. */
  slowmo(scale: number, life: number) {
    if (this.#host.settings().level === 'fast') return;
    const s = this.#slow, left = s.life - s.t;
    this.#slow = { scale: Math.max(0.08, left > 0 ? Math.min(s.scale, scale) : scale), t: 0, life: Math.max(left, life) };
    this.timeScale = Math.min(this.timeScale, this.#slow.scale);
  }

  sound(name: SoundName, o?: { volume?: number; rate?: number }) { if (this.#host.settings().sound) playSound(name, o); }

  haptic(pattern: number | number[]) {
    if (!this.#host.settings().haptics || typeof navigator === 'undefined' || !navigator.vibrate) return;
    try { navigator.vibrate(pattern); } catch { /* blocked by the browser */ }
  }

  /** dt is real seconds. Particles and rings follow slow motion; camera and light do not. */
  update(dt: number) {
    this.#time.value += dt * this.timeScale;
    // Restart the clock when idle: float precision in the shader fades after hours.
    if (this.#time.value > 300 && this.#time.value > this.#liveUntil) this.#wipe();
    this.#clock += dt;

    const f = this.#flash;
    f.t += dt;
    const rise = Math.min(0.15, f.life * 0.1);
    this.#light.intensity = f.i * seg(f.t, 0, rise) * (1 - seg(f.t, rise, f.life)) ** 2;

    const w = this.#slow;
    w.t += dt;
    this.timeScale = w.t >= w.life ? 1 : lerp(w.scale, 1, ease.inOut(seg(w.t, w.life * 0.75, w.life)));

    const p = this.#punch, v = this.#view;
    if (p.life > 0) {
      p.t += dt;
      const rise2 = Math.min(0.35 * p.life, 0.7), fall = Math.min(0.45 * p.life, 0.9);
      const k = ease.inOut(seg(p.t, 0, rise2)), out = 1 - ease.inOut(seg(p.t, p.life - fall, p.life));
      v.focus.lerpVectors(p.focus0, p.focus, k);
      v.zoom = lerp(p.zoom0, p.zoom, k) * out;
      v.orbit = lerp(p.orbit0, p.orbit, k) * out;
      if (p.t >= p.life) p.life = 0;
    }

    const s = this.#shake, c = this.camera, t = this.#clock;
    s.t += dt;
    const a = s.a * (1 - clamp01(s.t / s.life)) ** 2;
    const noise = (o: number) => (Math.sin(t * 53 + o) + Math.sin(t * 87 + o * 2.3) * 0.6 + Math.sin(t * 31 + o * 4.1) * 0.5) / 2.1;
    c.shake.set(noise(1), noise(4), noise(7)).multiplyScalar(a * 0.5);
    // The view places the camera at base * (1 - zoom) + focus * zoom and looks at focus * zoom. So focus * zoom is a pan of
    // the whole rig: pan further than the zoom to frame the target, and add the shake or the board's centre would stay still.
    c.zoom = a > 0 ? Math.max(v.zoom, MIN_ZOOM) : v.zoom;
    if (c.zoom > 0) c.focus.copy(v.focus).multiplyScalar(1 - (1 - v.zoom) ** 2.2).addScaledVector(c.shake, 0.7).divideScalar(c.zoom);
    c.orbit = v.orbit;
  }

  #wipe() {
    this.#data.array.fill(0);
    this.#data.addUpdateRange(0, this.#data.array.length);
    this.#ringData.array.fill(0);
    this.#data.needsUpdate = this.#ringData.needsUpdate = true;
    this.#time.value = this.#liveUntil = 0;
  }
  /** Called on skip: remove everything visible at once. */
  clear() {
    if (this.#liveUntil > 0) this.#wipe();
    this.#shake.a = this.#flash.i = this.#light.intensity = this.#slow.life = this.#punch.life = 0;
    this.#view.zoom = this.#view.orbit = this.camera.zoom = this.camera.orbit = 0;
    this.camera.shake.setScalar(0);
    this.camera.focus.setScalar(0);
    this.timeScale = 1;
  }
  dispose() {
    for (const o of [this.#points, this.#rings]) { o.geometry.dispose(); o.material.dispose(); o.removeFromParent(); }
    this.#light.removeFromParent();
  }
}
