import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Chess } from 'chess.js';
import type { Color, MoveEvent, MoveInput, PieceSymbol, Square } from '../../shared/protocol.ts';
import { applyMove } from '../../shared/rules.ts';
import { captures } from '../anim/captures.ts';
import { warmCaptures } from '../anim/captures.ts';
import { check, checkmate, gameOver } from '../anim/finale.ts';
import { FxSystem } from '../anim/fx.ts';
import { gaits } from '../anim/moves.ts';
import { castle, enPassant, promote } from '../anim/specials.ts';
import type { AnimCtx, Clip } from '../anim/types.ts';
import { sequence } from '../anim/util.ts';
import { onSettings, settings, type Settings } from '../settings.ts';
import { homeYaw, PieceFactory } from './pieces.ts';
import type { BoardView, Marks } from './view.ts';

export const squarePos = (s: Square) => new THREE.Vector3(s.charCodeAt(0) - 97 - 3.5, 0, 4.5 - Number(s[1]));
const squareOf = (x: number, z: number): Square | null => {
  const f = Math.floor(x + 4), r = Math.floor(4 - z);
  return f < 0 || f > 7 || r < 0 || r > 7 ? null : ((String.fromCharCode(97 + f) + (r + 1)) as Square);
};
function* placement(fen: string): Generator<[Square, PieceSymbol, Color]> {
  const rows = fen.split(' ')[0]!.split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]!) {
      if (ch >= '1' && ch <= '8') { f += Number(ch); continue; }
      const lower = ch.toLowerCase();
      yield [(String.fromCharCode(97 + f++) + (8 - r)) as Square, lower as PieceSymbol, ch === lower ? 'b' : 'w'];
    }
  }
}

const BOARDS: Record<Settings['board'], { light: number; dark: number; frame: number; bg: number; glow: number; rough: number; metal: number }> = {
  obsidian: { light: 0xa79c94, dark: 0x3b3542, frame: 0x17141c, bg: 0x0b0a10, glow: 0xff7a3a, rough: 0.35, metal: 0.1 },
  walnut: { light: 0xd8b283, dark: 0x7a4a2b, frame: 0x3a2214, bg: 0x120c08, glow: 0xffb060, rough: 0.5, metal: 0 },
  ice: { light: 0xd6ebf5, dark: 0x5f93b3, frame: 0x24445a, bg: 0x07121b, glow: 0x59c8ff, rough: 0.15, metal: 0.1 },
  emerald: { light: 0xe6e6cf, dark: 0x4d7d4a, frame: 0x22382a, bg: 0x09110c, glow: 0x9dff8a, rough: 0.5, metal: 0 },
};

/** The surroundings: a dark floor lit from under the board, and a few drifting embers. Two draw calls. */
function arena() {
  const group = new THREE.Group(), N = 90;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(34, 48), new THREE.ShaderMaterial({
    uniforms: { bg: { value: new THREE.Color() }, glow: { value: new THREE.Color() } },
    vertexShader: 'varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `varying vec2 p; uniform vec3 bg; uniform vec3 glow;
      void main(){
        float r = length(p), slab = max(abs(p.x), abs(p.y)) - 4.5;
        float under = exp(-max(slab, 0.) * 1.1) * .5 + exp(-r * .16) * .12;
        float inlay = smoothstep(.05, .0, abs(r - 8.2)) * .22 + smoothstep(.03, .0, abs(r - 8.6)) * .12;
        gl_FragColor = vec4(bg + glow * (under + inlay) * .38, 1.);
        #include <colorspace_fragment>
      }`,
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.53;
  const pos = new Float32Array(N * 3).map((_, i) => (i % 3 === 1 ? Math.random() * 5 - 0.5 : (Math.random() - 0.5) * 18));
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const embers = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.035, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
  embers.frustumCulled = false;
  group.add(floor, embers);
  let t = 0;
  return {
    group,
    tint(bg: number, glow: number) {
      floor.material.uniforms.bg!.value.set(bg);
      floor.material.uniforms.glow!.value.set(glow);
      embers.material.color.set(glow);
    },
    update(dt: number) {
      t += dt;
      for (let i = 0; i < N; i++) {
        pos[i * 3]! += Math.sin(t * 0.6 + i) * dt * 0.08;
        pos[i * 3 + 1]! += dt * (0.08 + (i % 7) * 0.02);
        if (pos[i * 3 + 1]! > 4.5) pos[i * 3 + 1] = -0.5;
      }
      geo.attributes.position!.needsUpdate = true;
    },
    dispose() { floor.geometry.dispose(); floor.material.dispose(); geo.dispose(); embers.material.dispose(); },
  };
}

/** File letters and rank numbers on the frame, readable from the player's side. */
function coordinates() {
  const canvas = document.createElement('canvas'), g = canvas.getContext('2d')!, PX = 114; // 114 px per square, 9 squares
  canvas.width = canvas.height = PX * 9;
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }));
  mesh.position.y = -0.015;
  const draw = (side: Color) => {
    mesh.rotation.set(-Math.PI / 2, 0, side === 'w' ? 0 : Math.PI);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = 'rgba(255,235,215,.75)';
    g.font = `600 ${PX * 0.3}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let i = 0; i < 8; i++) {
      const n = side === 'w' ? i : 7 - i;
      g.fillText(String.fromCharCode(97 + n), PX * (i + 1), PX * 8.75);
      g.fillText(String(8 - n), PX * 0.25, PX * (i + 1));
    }
    map.needsUpdate = true;
  };
  draw('w');
  return { mesh, draw, dispose() { map.dispose(); mesh.geometry.dispose(); mesh.material.dispose(); } };
}

/** The 3D stage. It owns every piece: animations borrow them, and it always snaps to `#fen` when they finish. */
export class Board3D implements BoardView {
  readonly el = document.createElement('div');
  #renderer: THREE.WebGLRenderer;
  #scene = new THREE.Scene();
  #camera = new THREE.PerspectiveCamera(38, 1, 0.1, 80);
  #factory = new PieceFactory(settings.pieces);
  #pieces = new Map<Square, THREE.Group>();
  #fen = '';
  #clip: ReturnType<typeof sequence> | null = null;
  #temps: THREE.Object3D[] = [];
  #owned = new Set<THREE.Object3D>();
  /** Pieces the running animation controls. Any other piece may be picked up meanwhile. */
  #acting = new Set<THREE.Object3D>();
  #dragged: THREE.Object3D | null = null;
  #coords = coordinates();
  #extras: THREE.Group[] = []; // promoted pieces not yet on the map
  /** The beaten king: stays down once its scene has finished, until the position changes. */
  #doomed: THREE.Object3D | null = null;
  #fallen: THREE.Object3D | null = null;
  #warming = false;
  #silent = false;
  #visible = true;
  #fx: FxSystem;
  #orientation: Color = 'w';
  #marks = new THREE.Group();
  #squares: Record<'light' | 'dark' | 'frame', THREE.MeshStandardMaterial>;
  #key = new THREE.DirectionalLight(0xfff1de, 2.2);
  #rims = [-1, 1].map((x) => { const l = new THREE.DirectionalLight(0xffffff, 1.5); l.position.set(x * 7, 5, 0); return l; });
  #arena = arena();
  #basePos = new THREE.Vector3();
  #raf = 0;
  #last = 0;
  #slowFrames = 0;
  #ratio = 1;
  #off: (() => void)[] = [];

  /** Throws if WebGL is unavailable: the caller then uses Board2D. */
  static async create(silent = false): Promise<Board3D> {
    const b = new Board3D();
    b.#silent = silent;
    await b.#factory.load();
    if (b.#fen) b.setPosition(b.#fen);
    b.#warm();
    void warmCaptures(b.#renderer, b.#scene, b.#camera, (['p', 'n', 'b', 'r', 'q'] as const).map((t) => b.#factory.make(t, 'w')));
    return b;
  }

  /** Compiles the shaders of the rarer scenes now, so a first checkmate or promotion does not stutter. */
  #warm() {
    if (settings.anim === 'off') return;
    const fen = this.#fen;
    this.#warming = true;
    for (const [start, m] of [
      ['6k1/P4ppp/8/8/8/8/8/4K2R w K - 0 1', { from: 'a7', to: 'a8', promotion: 'q' }], // promotion and mate
      ['6k1/8/8/8/8/8/8/4K2R w K - 0 1', { from: 'e1', to: 'g1' }],
      ['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', { from: 'e5', to: 'd6' }],
    ] as [string, MoveInput][]) {
      this.setPosition(start);
      this.playMove(applyMove(new Chess(start), m)!);
      for (let i = 0; this.#clip && i < 80; i++) {
        this.step(0.1);
        if (i % 3 === 0) this.#renderer.compile(this.#scene, this.#camera);
      }
    }
    this.setPosition(fen || '8/8/8/8/8/8/8/8 w - - 0 1');
    this.#warming = false;
  }

  private constructor() {
    this.#renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    const r = this.#renderer;
    r.shadowMap.enabled = true;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    this.el.className = 'board3d';
    Object.assign(this.el, { board: this }); // handle for the browser tests
    this.el.style.cssText = 'position:relative;width:100%;height:100%;touch-action:none;overflow:hidden';
    r.domElement.style.cssText = 'display:block;width:100%;height:100%';
    this.el.append(r.domElement);

    const pm = new THREE.PMREMGenerator(r);
    this.#scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.#scene.environmentIntensity = 0.45;
    pm.dispose();

    const std = () => new THREE.MeshStandardMaterial();
    this.#squares = { light: std(), dark: std(), frame: std() };
    const tile = new THREE.BoxGeometry(1, 0.2, 1);
    for (const shade of ['light', 'dark'] as const) {
      const mesh = new THREE.InstancedMesh(tile, this.#squares[shade], 32), m = new THREE.Matrix4();
      let i = 0;
      for (let f = 0; f < 8; f++) for (let k = 0; k < 8; k++)
        if (((f + k) % 2 === 1) === (shade === 'light')) mesh.setMatrixAt(i++, m.makeTranslation(f - 3.5, -0.1, 3.5 - k));
      mesh.receiveShadow = true;
      this.#scene.add(mesh);
    }
    const frame = new THREE.Mesh(new THREE.BoxGeometry(9, 0.5, 9), this.#squares.frame);
    frame.position.y = -0.27;
    frame.receiveShadow = true;
    this.#key.position.set(-5, 11, 4);
    this.#key.castShadow = true;
    Object.assign(this.#key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 25 });
    this.#key.shadow.bias = -0.0004;
    this.#key.shadow.normalBias = 0.02;
    this.#scene.add(frame, this.#key, ...this.#rims, this.#arena.group, this.#coords.mesh, this.#marks);

    this.#fx = new FxSystem({ scene: this.#scene, settings: () => ({ sound: settings.sound && !this.#warming && !this.#silent, volume: settings.volume, haptics: settings.haptics && !this.#warming && !this.#silent, level: settings.anim === 'full' ? 'full' : 'fast' }) });
    this.#aimRims();
    this.#applySettings();
    this.#off.push(onSettings(() => this.#applySettings()));
    const ro = new ResizeObserver(() => this.#resize());
    ro.observe(this.el);
    const io = new IntersectionObserver((es) => { this.#visible = es.at(-1)!.isIntersecting || !this.el.isConnected; });
    io.observe(this.el);
    this.#off.push(() => { ro.disconnect(); io.disconnect(); });
    this.#raf = requestAnimationFrame(this.#frame);
  }

  get fx() { return this.#fx; }
  get animating() { return this.#clip !== null; }
  /** Squares whose piece is off the ground. */
  get lifted() { return [...this.#pieces].filter(([, g]) => g.position.y > 0.01).map(([s]) => s); }
  /** Draw calls and triangles of the last frame, for the sandbox. */
  get stats() { const { calls, triangles } = this.#renderer.info.render; return { calls, triangles, ratio: this.#ratio }; }

  #applySettings() {
    const b = BOARDS[settings.board];
    for (const k of ['light', 'dark', 'frame'] as const) this.#squares[k].setValues({ color: b[k], roughness: b.rough, metalness: b.metal });
    this.#scene.background = new THREE.Color(b.bg);
    this.#scene.fog = new THREE.Fog(b.bg, 18, 45);
    this.#rims[0]!.color.set(b.glow);
    this.#rims[1]!.color.set(0x8fb4ff);
    this.#arena.tint(b.bg, b.glow);
    this.#factory.setTheme(settings.pieces);
    this.#coords.mesh.visible = settings.coords;
    this.#ratio = Math.min(devicePixelRatio, settings.quality === 'low' ? 1 : 2);
    this.#shadows(settings.quality === 'low' ? 1024 : 2048);
    this.#resize();
    if (settings.anim === 'off') this.#skip();
  }
  #shadows(size: number) {
    this.#key.shadow.mapSize.setScalar(size);
    this.#key.shadow.map?.dispose();
    this.#key.shadow.map = null;
  }
  #resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.#renderer.setPixelRatio(this.#ratio);
    this.#renderer.setSize(w, h, false);
    this.#camera.aspect = w / h;
    this.#camera.updateProjectionMatrix();
    // Steeper on tall screens. Back away until the whole board, with king-height headroom, is in frame.
    const pitch = THREE.MathUtils.degToRad(w < h ? 64 : 54), side = this.#orientation === 'w' ? 1 : -1, v = new THREE.Vector3();
    for (let d = 7; d < 40; d += 0.25) {
      this.#basePos.set(0, Math.sin(pitch) * d, Math.cos(pitch) * d * side);
      this.#camera.position.copy(this.#basePos);
      this.#camera.lookAt(0, 0, 0);
      this.#camera.updateMatrixWorld();
      const fits = [-4.45, 4.45].every((x) => [-4.5, 4.5].every((z) => [0, 1].every((y) => {
        v.set(x, y && z * side < 0 ? 1.2 : 0, z).project(this.#camera);
        return Math.abs(v.x) < 0.99 && Math.abs(v.y) < 0.99;
      })));
      if (fits) break;
    }
  }

  #frame = (now: number) => {
    this.#raf = requestAnimationFrame(this.#frame);
    if (!this.#visible) { this.#last = 0; return; } // scrolled out of view: draw nothing
    const real = Math.min(0.1, (now - (this.#last || now)) / 1000);
    this.#last = now;
    this.step(real);
    this.#renderer.render(this.#scene, this.#camera);
    if (settings.quality !== 'auto' || !real) return;
    // Sustained slow frames: drop resolution, then shadow detail.
    this.#slowFrames = real > 1 / 45 ? this.#slowFrames + 1 : Math.max(0, this.#slowFrames - 2);
    if (this.#slowFrames < 45) return;
    this.#slowFrames = 0;
    if (this.#ratio > 1) { this.#ratio = Math.max(1, this.#ratio - 0.5); this.#resize(); }
    else if (this.#key.shadow.mapSize.x > 1024) this.#shadows(1024);
  };

  /** Advances animation by `dt` seconds. Public so tests can run without waiting for real time. */
  step(dt: number) {
    if (this.#clip) {
      this.#clip.advance(dt * this.#fx.timeScale);
      if (this.#clip.done()) { this.#clip = null; this.#fallen = this.#doomed; this.#settle(); }
    }
    this.#fx.update(dt);
    this.#arena.update(dt);
    const c = this.#fx.camera;
    this.#camera.position.copy(this.#basePos);
    if (c.orbit) this.#camera.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, c.orbit);
    this.#camera.position.lerp(c.focus, c.zoom).add(c.shake);
    this.#camera.lookAt(c.focus.x * c.zoom, c.focus.y * c.zoom, c.focus.z * c.zoom);
  }

  setPosition(fen: string) {
    this.#doomed = this.#fallen = null;
    this.#clip?.end?.();
    this.#clip = null;
    this.#fx.clear();
    this.#fen = fen;
    this.#settle();
  }
  #skip() { if (this.#clip) this.setPosition(this.#fen); }

  /** Make the scene match #fen exactly, reusing pieces and undoing anything an animation did to them. */
  #settle() {
    for (const o of this.#temps) {
      o.removeFromParent();
      if (!this.#warming) o.traverse((c) => {
        if (!(c instanceof THREE.Mesh || c instanceof THREE.Points || c instanceof THREE.Line)) return;
        c.geometry.dispose();
        for (const m of [c.material].flat()) m.dispose();
      });
    }
    this.#temps = [];
    for (const p of this.#owned) this.#factory.restore(p, this.#warming);
    this.#owned.clear();
    this.#acting.clear();
    const old = this.#pieces, spare = new Map<string, THREE.Group[]>(), want = [...placement(this.#fen)];
    this.#pieces = new Map();
    const key = (g: THREE.Group) => g.userData.color + g.userData.type;
    for (const [s, t, c] of want) {
      const g = old.get(s);
      if (g && key(g) === c + t) { this.#pieces.set(s, g); old.delete(s); }
    }
    for (const g of [...old.values(), ...this.#extras]) spare.set(key(g), [...(spare.get(key(g)) ?? []), g]);
    this.#extras = [];
    for (const [s, t, c] of want) {
      let g = this.#pieces.get(s);
      if (!g) this.#pieces.set(s, (g = spare.get(c + t)?.pop() ?? this.#factory.make(t, c)));
      this.#scene.add(g);
      if (g !== this.#fallen && g !== this.#dragged) {
        g.position.copy(squarePos(s));
        g.rotation.set(0, homeYaw(t, c), 0);
        g.scale.setScalar(1);
      }
      g.visible = true;
      for (const m of g.children) { m.position.setScalar(0); m.rotation.set(0, 0, 0); m.scale.setScalar(1); m.visible = true; }
    }
    for (const list of spare.values()) for (const g of list) g.removeFromParent();
  }

  playMove(ev: MoveEvent) {
    this.#skip();
    this.#doomed = this.#fallen = null;
    const mover = this.#pieces.get(ev.from);
    this.#fen = ev.fen;
    if (!mover || settings.anim === 'off') {
      this.setPosition(ev.fen);
      this.#fx.sound(ev.mate ? 'mate' : ev.check ? 'check' : ev.captured ? 'hit' : ev.castle ? 'castle' : 'step');
      return;
    }
    const victim = ev.captured && this.#pieces.get(ev.captured.square), rook = ev.castle && this.#pieces.get(ev.castle.rookFrom);
    let promoted: THREE.Group | undefined;
    if (ev.promotion) {
      promoted = this.#factory.make(ev.promotion, ev.color);
      promoted.position.copy(squarePos(ev.to));
      promoted.visible = false;
      this.#scene.add(promoted);
      this.#extras.push(promoted);
    }
    const king = ev.checkedKing && this.#pieces.get(ev.checkedKing);
    if (ev.mate && king) this.#doomed = king;
    const ctx: AnimCtx = {
      ev, level: settings.anim, mover, victim, rook, promoted, king,
      from: squarePos(ev.from), to: squarePos(ev.to),
      victimPos: ev.captured && squarePos(ev.captured.square),
      rookFrom: ev.castle && squarePos(ev.castle.rookFrom), rookTo: ev.castle && squarePos(ev.castle.rookTo),
      bystanders: [...this.#pieces.values()].filter((p) => p !== mover && p !== victim && p !== rook),
      fx: this.#fx,
      temp: (o) => { this.#temps.push(o); this.#scene.add(o); return o; },
      own: (p) => {
        const out: THREE.MeshStandardMaterial[] = [], fresh = !this.#owned.has(p);
        this.#owned.add(p);
        p.traverse((o) => { if (o instanceof THREE.Mesh) { if (fresh) o.material = o.material.clone(); out.push(o.material); } });
        return out;
      },
    };
    for (const p of [mover, victim, rook, king]) if (p) this.#acting.add(p);
    if (this.#dragged && this.#acting.has(this.#dragged)) { this.#dragged.position.y = 0; this.#dragged = null; mover.position.copy(ctx.from); if (victim) victim.position.copy(ctx.victimPos!); if (rook) rook.position.copy(ctx.rookFrom!); if (king) king.position.copy(squarePos(ev.checkedKing!)); }
    const main = ev.castle ? castle : ev.captured ? ((ev.captured.enPassant && enPassant) || captures[ev.piece]) : gaits[ev.piece];
    const parts: (() => Clip)[] = [() => main(ctx)];
    if (promoted) parts.push(() => { mover.position.copy(ctx.to); if (victim) victim.visible = false; return promote(ctx); });
    if (ev.check && king) parts.push(() => {
      // The show so far is over: leave the mover exactly on its square before the check scene.
      if (promoted) { mover.visible = false; promoted.visible = true; promoted.scale.setScalar(1); } else mover.position.copy(ctx.to);
      if (victim) victim.visible = false;
      return (ev.mate ? checkmate : check)(ctx);
    });
    this.#run(parts);
  }
  #run(parts: (() => Clip)[]) {
    // "Fast" compresses any clip into 0.35 s, so authors never write a second version.
    const fit = (c: Clip): Clip => {
      if (settings.anim !== 'fast' || c.duration <= 0.35) return c;
      const k = c.duration / 0.35;
      return { duration: 0.35, update: (t, dt) => c.update(Math.min(c.duration, t * k), dt * k), end: () => c.end?.() };
    };
    this.#clip = sequence(parts.map((p) => () => fit(p())));
  }

  /** The fallen king stays down until the next setPosition. */
  gameOver(winner: Color | null) {
    if (settings.anim === 'off') return;
    const king = (c: Color) => [...this.#pieces.values()].find((p) => p.userData.type === 'k' && p.userData.color === c);
    const w = king('w'), b = king('b');
    if (!w || !b) return;
    this.#skip();
    this.#fallen = null;
    this.#doomed = winner && (winner === 'w' ? b : w);
    this.#run([() => gameOver({ winner, kings: { w, b }, fx: this.#fx })]);
  }

  setOrientation(c: Color) { this.#orientation = c; this.#coords.draw(c); this.#aimRims(); this.#resize(); }
  /** Edge lights always sit behind the far side, so silhouettes stay readable for both players. */
  #aimRims() { for (const l of this.#rims) l.position.z = this.#orientation === 'w' ? -8 : 8; }

  setMarks(m: Marks) {
    this.#marks.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); o.material.dispose(); } });
    this.#marks.clear();
    const put = (s: Square, geo: THREE.BufferGeometry, color: number, opacity: number, y = 0.012) => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthWrite: false }));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.copy(squarePos(s)).y = y;
      this.#marks.add(mesh);
      return mesh;
    };
    const full = () => new THREE.PlaneGeometry(1, 1);
    if (m.last) { put(m.last.from, full(), 0xffc040, 0.28); put(m.last.to, full(), 0xffc040, 0.4); }
    for (const p of m.premoves) { put(p.from, full(), 0xff4d5e, 0.4, 0.014); put(p.to, full(), 0xff4d5e, 0.55, 0.014); }
    if (m.check) put(m.check, new THREE.CircleGeometry(0.5, 32), 0xff2010, 0.65, 0.016);
    if (m.selected) put(m.selected, full(), 0x59d0ff, 0.45, 0.018);
    if (m.hover) put(m.hover, new THREE.RingGeometry(0.4, 0.47, 4, 1, Math.PI / 4), 0xffffff, 0.8, 0.02);
    if (settings.dots) for (const t of m.targets)
      put(t.square, t.capture ? new THREE.RingGeometry(0.38, 0.47, 32) : new THREE.CircleGeometry(0.15, 24), 0x59d0ff, 0.75, 0.022);
    for (const s of m.circles) put(s, new THREE.RingGeometry(0.4, 0.47, 32), 0xffa020, 0.9, 0.024);
    for (const a of m.arrows) {
      const f = squarePos(a.from), d = squarePos(a.to).sub(f), len = d.length();
      if (!len) continue;
      const h = Math.max(0.1, len - 0.4), sh = new THREE.Shape();
      sh.moveTo(-0.09, 0.3).lineTo(-0.09, h).lineTo(-0.25, h).lineTo(0, h + 0.4).lineTo(0.25, h).lineTo(0.09, h).lineTo(0.09, 0.3);
      const mesh = put(a.from, new THREE.ShapeGeometry(sh), new THREE.Color(a.color ?? '#ffa020').getHex(), 0.8, 0.03);
      mesh.rotation.z = Math.atan2(-d.x, -d.z);
    }
  }

  #ray(x: number, y: number) {
    const b = this.el.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((x - b.left) / b.width) * 2 - 1, 1 - ((y - b.top) / b.height) * 2), this.#camera);
    return ray;
  }
  squareAt(x: number, y: number, hit: 'board' | 'piece' = 'board'): Square | null {
    const ray = this.#ray(x, y);
    if (hit === 'piece') {
      const top = ray.intersectObjects([...this.#pieces.values()], true)[0]?.object.parent;
      for (const [s, g] of this.#pieces) if (g === top) return s;
    }
    const p = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
    return p && squareOf(p.x, p.z);
  }
  drag(from: Square | null, x = 0, y = 0) {
    if (!from) {
      const g = this.#dragged;
      this.#dragged = null;
      if (g && !this.#acting.has(g)) for (const [s, p] of this.#pieces) if (p === g) g.position.copy(squarePos(s));
      return;
    }
    const g = this.#pieces.get(from), p = this.#ray(x, y).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
    if (!g || !p || this.#acting.has(g)) return;
    this.#dragged = g;
    g.position.set(THREE.MathUtils.clamp(p.x, -4.5, 4.5), 0.25, THREE.MathUtils.clamp(p.z, -4.5, 4.5));
  }

  dispose() {
    cancelAnimationFrame(this.#raf);
    for (const f of this.#off) f();
    this.#clip?.end?.();
    this.#fx.dispose();
    this.#factory.dispose();
    this.#arena.dispose();
    this.#coords.dispose();
    this.#renderer.dispose();
    this.#renderer.forceContextLoss();
    this.el.remove();
  }
}
