import type { Color, MoveEvent, Square } from '../../shared/protocol.ts';
import { Board2D } from '../board/board2d.ts';
import { noMarks, type BoardView, type Marks } from '../board/view.ts';
import type { SoundName } from '../anim/types.ts';
import { onSettings, settings } from '../settings.ts';

type View = BoardView & { readonly animating: boolean; readonly fx: { sound(n: SoundName, o?: { volume?: number }): void } | null };

/** A board that is ready to use at once: it loads 3D behind the scenes, falls back to 2D, and can swap views in mid-game. */
export class Stage implements BoardView {
  readonly el = document.createElement('div');
  #view: View | null = null;
  #kind = '';
  #failed = false;
  #gone = false;
  #fen = '';
  #o: Color = 'w';
  #marks: Marks = noMarks();
  #off: () => void;
  #silent: boolean;

  /** `silent`: a board to look at, with no sound or vibration. */
  constructor(silent = false) {
    this.#silent = silent;
    this.el.className = 'stage loading';
    this.#off = onSettings(() => void this.#load());
    void this.#load();
  }
  async #load(): Promise<void> {
    const want = this.#failed ? '2d' : settings.view;
    if (want === this.#kind || this.#gone) return;
    this.#kind = want;
    let v: View;
    if (want === '3d') {
      try { v = await (await import('../board/board3d.ts')).Board3D.create(this.#silent); } catch (e) {
        console.warn('3D board unavailable, using 2D', e);
        this.#failed = true;
        return this.#load();
      }
    } else v = new Board2D();
    if (this.#gone || this.#kind !== want) return v.dispose(); // left the page or switched again while loading
    this.#view?.dispose();
    this.#view = v;
    this.el.prepend(v.el);
    v.setOrientation(this.#o);
    if (this.#fen) v.setPosition(this.#fen);
    v.setMarks(this.#marks);
    this.el.classList.remove('loading');
    this.el.dataset.view = want;
  }
  get ready() { return this.#view !== null; }
  get animating() { return this.#view?.animating ?? false; }
  sound(n: SoundName, volume?: number) { this.#view?.fx?.sound(n, volume === undefined ? undefined : { volume }); }
  setPosition(fen: string) { this.#fen = fen; this.#view?.setPosition(fen); }
  playMove(ev: MoveEvent) { this.#fen = ev.fen; this.#view?.drag(null); this.#view?.playMove(ev); }
  gameOver(w: Color | null) { this.#view?.gameOver(w); }
  setOrientation(c: Color) { this.#o = c; this.#view?.setOrientation(c); }
  setMarks(m: Marks) { this.#marks = m; this.#view?.setMarks(m); }
  squareAt(x: number, y: number, hit?: 'board' | 'piece') { return this.#view?.squareAt(x, y, hit) ?? null; }
  drag(from: Square | null, x?: number, y?: number) { this.#view?.drag(from, x, y); }
  dispose() { this.#gone = true; this.#off(); this.#view?.dispose(); this.el.remove(); }
}
