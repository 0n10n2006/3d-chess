import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { Color, PieceSymbol } from '../../shared/protocol.ts';
import type { Settings } from '../settings.ts';

const FILES: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const HEIGHT: Record<PieceSymbol, number> = { p: 0.735, r: 0.86, n: 0.98, b: 1.08, q: 1.28, k: 1.45 };
type Slot = 'body' | 'trim' | 'felt' | 'accent';
type Look = { color: number; metalness: number; roughness: number; emissive?: number; emissiveIntensity?: number };
const slots = (body: Look, trim: Look, accent: Look): Record<Slot, Look> => ({ body, trim, accent, felt: { color: 0x0c1f16, metalness: 0, roughness: 1 } });
const gold = { color: 0xe0a94a, metalness: 1, roughness: 0.25 }, steel = { color: 0xb8c4d6, metalness: 1, roughness: 0.25 };
export const PIECE_THEMES: Record<Settings['pieces'], Record<Color, Record<Slot, Look>>> = {
  ivory: {
    w: slots({ color: 0xeadfc8, metalness: 0, roughness: 0.32 }, gold, { color: 0xc23b2e, metalness: 0.1, roughness: 0.3 }),
    b: slots({ color: 0x25222c, metalness: 0.15, roughness: 0.28 }, steel, { color: 0x7b2ff0, metalness: 0.1, roughness: 0.3 }),
  },
  metal: {
    w: slots({ color: 0xd9dde4, metalness: 1, roughness: 0.22 }, gold, { color: 0x3aa0ff, metalness: 0.2, roughness: 0.2 }),
    b: slots({ color: 0x5b3a24, metalness: 1, roughness: 0.3 }, { color: 0xc77b43, metalness: 1, roughness: 0.25 }, { color: 0xff5a2a, metalness: 0.2, roughness: 0.2 }),
  },
  neon: {
    w: slots({ color: 0x9fdcff, metalness: 0.1, roughness: 0.25, emissive: 0x0a5a86, emissiveIntensity: 0.6 }, { color: 0x20e0ff, metalness: 0, roughness: 0.3, emissive: 0x20e0ff, emissiveIntensity: 1.6 }, { color: 0xffffff, metalness: 0, roughness: 0.3, emissive: 0xffffff, emissiveIntensity: 1 }),
    b: slots({ color: 0x2a0d2e, metalness: 0.3, roughness: 0.3, emissive: 0x3a0530, emissiveIntensity: 0.6 }, { color: 0xff2fa0, metalness: 0, roughness: 0.3, emissive: 0xff2fa0, emissiveIntensity: 1.6 }, { color: 0xffb020, metalness: 0, roughness: 0.3, emissive: 0xffb020, emissiveIntensity: 1 }),
  },
  wood: {
    w: slots({ color: 0xd6a86a, metalness: 0, roughness: 0.5 }, { color: 0xf0d9ac, metalness: 0, roughness: 0.45 }, { color: 0x8a4a22, metalness: 0, roughness: 0.5 }),
    b: slots({ color: 0x4a2616, metalness: 0, roughness: 0.45 }, { color: 0x7a4526, metalness: 0, roughness: 0.45 }, { color: 0xc98a4a, metalness: 0, roughness: 0.5 }),
  },
};

type Proto = { slot: Slot; geometry: THREE.BufferGeometry }[];
/** Resting yaw. Black faces White; knights turn a little so you see a horse, not the back of a mane. */
export const homeYaw = (type: PieceSymbol, color: Color) => (color === 'b' ? Math.PI : 0) + (type === 'n' ? 0.75 : 0);
/** Loads each model once. A model that is missing or broken becomes a simple stand-in, never an error. */
export class PieceFactory {
  #protos = {} as Record<PieceSymbol, Proto>;
  #mats = {} as Record<Color, Record<Slot, THREE.MeshStandardMaterial>>;

  constructor(theme: Settings['pieces']) {
    for (const c of ['w', 'b'] as const) {
      this.#mats[c] = {} as Record<Slot, THREE.MeshStandardMaterial>;
      for (const s of ['body', 'trim', 'felt', 'accent'] as const) this.#mats[c][s] = new THREE.MeshStandardMaterial({ name: s });
    }
    this.setTheme(theme);
  }
  async load(): Promise<void> {
    const loader = new GLTFLoader();
    await Promise.all((Object.keys(FILES) as PieceSymbol[]).map(async (p) => {
      try {
        const { scene } = await loader.loadAsync(`/models/${FILES[p]}.glb`);
        scene.updateMatrixWorld(true);
        const parts: Proto = [];
        scene.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          const name = (o.material as THREE.Material).name as Slot;
          parts.push({ slot: name in this.#mats.w ? name : 'body', geometry: o.geometry.clone().applyMatrix4(o.matrixWorld) });
        });
        if (!parts.length) throw new Error('empty model');
        this.#protos[p] = parts;
      } catch {
        const h = HEIGHT[p];
        this.#protos[p] = [{ slot: 'body', geometry: new THREE.CylinderGeometry(0.12, 0.3, h, 24).translate(0, h / 2, 0) }];
      }
    }));
  }
  setTheme(theme: Settings['pieces']) {
    for (const c of ['w', 'b'] as const) for (const [slot, look] of Object.entries(PIECE_THEMES[theme][c]))
      this.#mats[c][slot as Slot].setValues({ emissive: 0x000000, emissiveIntensity: 1, ...look });
  }
  /** The front of every model is -Z. */
  make(type: PieceSymbol, color: Color): THREE.Group {
    const g = new THREE.Group();
    g.userData = { type, color, height: HEIGHT[type] };
    for (const { slot, geometry } of this.#protos[type]) {
      const m = new THREE.Mesh(geometry, this.#mats[color][slot]);
      m.name = slot;
      m.castShadow = slot === 'body' || slot === 'trim';
      m.receiveShadow = slot !== 'felt';
      g.add(m);
    }
    g.rotation.y = homeYaw(type, color);
    return g;
  }
  /** Undo ctx.own(). `keep` leaves the private materials alive, which keeps their shaders compiled. */
  restore(piece: THREE.Object3D, keep = false) {
    const mats = this.#mats[piece.userData.color as Color];
    piece.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !(o.name in mats) || o.material === mats[o.name as Slot]) return;
      if (!keep) (o.material as THREE.Material).dispose();
      o.material = mats[o.name as Slot];
    });
  }
  dispose() {
    for (const p of Object.values(this.#protos)) for (const { geometry } of p) geometry.dispose();
    for (const c of Object.values(this.#mats)) for (const m of Object.values(c)) m.dispose();
  }
}
