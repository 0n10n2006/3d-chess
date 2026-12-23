import type * as THREE from 'three';
import type { MoveEvent, PieceSymbol } from '../../shared/protocol.ts';

/** Full: whole show. Fast: at most ~350 ms, no camera moves. Off never reaches an animation. */
export type AnimLevel = 'full' | 'fast';

/**
 * A clip is a pure function of time. The Director owns the clock, so a clip can be fast-forwarded,
 * skipped or scrubbed. Never use setTimeout, promises, or your own requestAnimationFrame.
 */
export interface Clip {
  duration: number; // seconds
  /** t is clamped to [0, duration] and the final call is always t === duration unless skipped. dt >= 0. */
  update(t: number, dt: number): void;
  /** Optional clean-up of things not made with ctx.temp/ctx.own. Runs once, on finish or skip. */
  end?(): void;
}

export interface AnimCtx {
  ev: MoveEvent;
  level: AnimLevel;
  mover: THREE.Object3D; // stands at `from`, y = 0. Children are meshes whose names are material slots.
  victim?: THREE.Object3D; // stands at `victimPos` (not `to` for en passant)
  rook?: THREE.Object3D; // castling rook, stands at rookFrom
  promoted?: THREE.Object3D; // hidden at `to`; the view shows it when the clip finishes
  king?: THREE.Object3D; // the checked king, if ev.check
  from: THREE.Vector3;
  to: THREE.Vector3;
  victimPos?: THREE.Vector3;
  rookFrom?: THREE.Vector3;
  rookTo?: THREE.Vector3;
  /** Pieces standing on the board that are not part of this move (for flinches, shockwaves). */
  bystanders: THREE.Object3D[];
  fx: Fx;
  /** Adds an object to the scene for this clip only: removed and its geometry/materials disposed at the end. */
  temp<T extends THREE.Object3D>(obj: T): T;
  /** Gives a piece private material copies so you may fade or tint it. The view restores the originals. */
  own(piece: THREE.Object3D): THREE.MeshStandardMaterial[];
}

export type ClipFactory = (ctx: AnimCtx) => Clip;

export type SoundName =
  | 'step' | 'slide' | 'gallop' | 'whoosh' | 'land' | 'hit' | 'shatter' | 'burn' | 'magic'
  | 'castle' | 'promote' | 'check' | 'mate' | 'draw' | 'start' | 'tick' | 'click' | 'illegal';

export interface BurstOpts {
  count?: number; color?: number; color2?: number; speed?: number; spread?: number; // spread 0..1: jet..sphere
  dir?: THREE.Vector3; gravity?: number; life?: number; size?: number; glow?: boolean;
}

/** Shared effects. Every call is fire-and-forget and is cleared when a clip is skipped. */
export interface Fx {
  burst(at: THREE.Vector3, o?: BurstOpts): void;
  ring(at: THREE.Vector3, o?: { color?: number; radius?: number; life?: number }): void; // shockwave on the board
  flash(at: THREE.Vector3, o?: { color?: number; intensity?: number; life?: number }): void; // one pooled light
  shake(amount: number, life?: number): void; // 0.02 subtle .. 0.25 huge
  /** Cinematic camera offset. Eases there and back by itself; ignored at level fast. */
  punchIn(at: THREE.Vector3, o?: { zoom?: number; orbit?: number; life?: number }): void;
  slowmo(scale: number, life: number): void; // scales Director time, life in real seconds
  sound(name: SoundName, o?: { volume?: number; rate?: number }): void;
  haptic(pattern: number | number[]): void;
}

/** What each animation module exports. The Director picks: castle > capture > move, then appends promotion, then check/mate. */
export type GaitMap = Record<PieceSymbol, ClipFactory>;
