import type { Color, MoveInput, Square } from '../../shared/protocol.ts';
import { noMarks, type Marks } from '../board/view.ts';
import { Stage } from '../ui/stage.ts';

/** The game board plus our own arrows and circles, drawn on top of whatever the user has selected or sketched. */
export class MarkedStage extends Stage {
  #theirs: Marks = noMarks();
  #arrows: Marks['arrows'] = [];
  #circles: Square[] = [];
  override setMarks(m: Marks) {
    this.#theirs = m;
    super.setMarks({ ...m, arrows: [...this.#arrows, ...m.arrows], circles: [...this.#circles, ...m.circles] });
  }
  annotate(arrow: MoveInput | null, circle?: Square, color = '#59d0ff') {
    const arrows = arrow ? [{ from: arrow.from, to: arrow.to, color }] : [], circles = circle ? [circle] : [];
    if (JSON.stringify([arrows, circles]) === JSON.stringify([this.#arrows, this.#circles])) return;
    this.#arrows = arrows;
    this.#circles = circles;
    this.setMarks(this.#theirs);
  }
}
export const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');
