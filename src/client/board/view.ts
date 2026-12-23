import type { Color, MoveEvent, Square } from '../../shared/protocol.ts';

export interface Marks {
  selected?: Square; hover?: Square; targets: { square: Square; capture: boolean }[];
  last?: { from: Square; to: Square }; check?: Square;
  premoves: { from: Square; to: Square }[];
  arrows: { from: Square; to: Square; color?: string }[]; circles: Square[];
}
export const noMarks = (): Marks => ({ targets: [], premoves: [], arrows: [], circles: [] });

/** Implemented by Board3D and Board2D. Views draw; they never decide legality. */
export interface BoardView {
  readonly el: HTMLElement;
  /** Jump to a position immediately, ending any running animation. */
  setPosition(fen: string): void;
  /** Animate one move from the current position. Fast-forwards whatever is still playing. */
  playMove(ev: MoveEvent): void;
  gameOver(winner: Color | null): void;
  setOrientation(c: Color): void;
  setMarks(m: Marks): void;
  /** 'board' (default) ignores pieces. 'piece' also hits tall pieces, so tapping a king's head finds the king. */
  squareAt(clientX: number, clientY: number, hit?: 'board' | 'piece'): Square | null;
  /** Lift a piece under the pointer; null puts it back. */
  drag(from: Square | null, clientX?: number, clientY?: number): void;
  dispose(): void;
}
