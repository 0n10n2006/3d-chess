import type { Color, MoveEvent, PieceSymbol, Square } from '../../shared/protocol.ts';
import type { FxSystem } from '../anim/fx.ts';
import { onSettings, settings } from '../settings.ts';
import type { BoardView, Marks } from './view.ts';

// 100x100 shapes. `d` elements are drawn in the line colour.
const FOOT = '<path d="M27 82h46q6 0 6 6v5H21v-5q0-6 6-6z"/>';
const SHAPES: Record<PieceSymbol, string> = {
  p: `<path d="M42 48h16c1 15 7 24 13 34H29c6-10 12-19 13-34z"/><rect x="35" y="42" width="30" height="8" rx="4"/><circle cx="50" cy="29" r="14.5"/>${FOOT}`,
  r: `<path d="M36 40h28l4 42H32z"/><path d="M26 15h12v9h7v-9h10v9h7v-9h12v19l-8 9H34l-8-9z"/><path class="d" d="M35 42h30"/>${FOOT}`,
  n: `<path d="M31 82c-1-15 14-22 16-37-6 5-11 5-15 9-3 4-6 8-11 6-6-2-8-8-5-13l13-21c1-5 4-9 8-11l1-10 9 7c19 1 31 17 31 40 0 12-3 20-3 30z"/><path class="d" d="M54 22c12 5 17 17 16 33"/><circle class="e" cx="37" cy="28" r="3"/><circle class="e" cx="21" cy="50" r="2"/>${FOOT}`,
  b: `<path d="M42 61h16c1 9 5 15 10 21H32c5-6 9-12 10-21z"/><path d="M50 17c14 10 20 21 16 33-2 5-5 8-9 10H43c-4-2-7-5-9-10-4-12 2-23 16-33z"/><rect x="35" y="57" width="30" height="7" rx="3.5"/><circle cx="50" cy="12" r="5.5"/><path class="d" d="M57 28L47 42"/>${FOOT}`,
  q: `<path d="M31 72L17 33l18 15 3-27 12 24 12-24 3 27 18-15-14 39z"/><path d="M31 72h38l4 10H27z"/><circle cx="16" cy="29" r="5"/><circle cx="37" cy="17" r="5"/><circle cx="63" cy="17" r="5"/><circle cx="84" cy="29" r="5"/>${FOOT}`,
  k: `<path d="M46 6h8v7h7v7h-7v12h-8V20h-7v-7h7z"/><path d="M50 40c4-13 33-14 33 7 0 12-9 18-13 28l3 7H27l3-7c-4-10-13-16-13-28 0-21 29-20 33-7z"/><path class="d" d="M50 41v25M31 73c12-4 26-4 38 0"/>${FOOT}`,
};
/** A flat piece drawing, coloured by the `pc-w` and `pc-b` classes. */
export function pieceSvg(type: PieceSymbol, color: Color): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="pc pc-${color}" viewBox="0 0 100 100" aria-hidden="true">${SHAPES[type]}</svg>`;
  return t.content.firstChild as SVGSVGElement;
}
export function* placement(fen: string): Generator<[Square, PieceSymbol, Color]> {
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
const cell = (s: Square, o: Color) => {
  const f = s.charCodeAt(0) - 97, r = Number(s[1]) - 1;
  return o === 'w' ? { x: f, y: 7 - r } : { x: 7 - f, y: r };
};
const place = (el: HTMLElement | SVGElement, s: Square, o: Color) => {
  const { x, y } = cell(s, o);
  el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
};
/** A small still picture of a position, for lists. */
export function miniBoard(fen: string, orientation: Color = 'w'): HTMLElement {
  const el = document.createElement('div');
  el.className = 'b2 mini';
  el.dataset.board = settings.board;
  el.dataset.pieces = settings.pieces;
  for (const [s, t, c] of placement(fen)) { const p = pieceSvg(t, c); place(p, s, orientation); el.append(p); }
  return el;
}

export class Board2D implements BoardView {
  readonly el = document.createElement('div');
  #board = document.createElement('div');
  #under = document.createElement('div');
  #over = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  #pieces = new Map<Square, SVGSVGElement>();
  #o: Color = 'w';
  #marks: Marks | null = null;
  #timer = 0;
  #dropped: Square | null = null;
  #off: () => void;
  #ro: ResizeObserver;
  fx: FxSystem | null = null;

  constructor() {
    this.el.className = 'board2d';
    this.#board.className = 'b2';
    this.#under.className = 'under';
    this.#over.setAttribute('viewBox', '0 0 8 8');
    this.#over.setAttribute('class', 'over');
    this.#board.append(this.#under, this.#over);
    this.el.append(this.#board);
    this.#ro = new ResizeObserver(() => {
      this.#board.style.width = this.#board.style.height = `${Math.floor(Math.min(this.el.clientWidth, this.el.clientHeight) / 8) * 8}px`;
    });
    this.#ro.observe(this.el);
    this.#off = onSettings(() => this.#theme());
    this.#theme();
    // Sounds and vibration live in the shared effects system. It needs a scene, not a GPU.
    let gone = false;
    const off = this.#off;
    this.#off = () => { gone = true; off(); };
    Promise.all([import('three'), import('../anim/fx.ts')]).then(([THREE, m]) => {
      if (!gone) this.fx = new m.FxSystem({ scene: new THREE.Scene(), settings: () => ({ sound: settings.sound, volume: settings.volume, haptics: settings.haptics, level: 'fast' }) });
    }).catch(() => { /* silent board */ });
  }
  get animating() { return this.#timer !== 0; }

  #theme() {
    this.#board.dataset.board = settings.board;
    this.#board.dataset.pieces = settings.pieces;
    this.#board.classList.toggle('still', settings.anim === 'off');
    this.#coords();
  }
  #coords() {
    this.#board.querySelectorAll('.co').forEach((e) => e.remove());
    if (!settings.coords) return;
    for (let i = 0; i < 8; i++) for (const axis of ['file', 'rank'] as const) {
      const e = document.createElement('span'), n = this.#o === 'w' ? i : 7 - i;
      e.className = `co ${axis} ${(axis === 'file' ? i % 2 : (i + 1) % 2) ? 'on-light' : 'on-dark'}`;
      e.textContent = axis === 'file' ? 'abcdefgh'[n]! : String(8 - n);
      e.style[axis === 'file' ? 'left' : 'top'] = `${i * 12.5}%`;
      this.#under.after(e);
    }
  }
  #busy(ms: number) {
    clearTimeout(this.#timer);
    this.#timer = settings.anim === 'off' ? 0 : window.setTimeout(() => { this.#timer = 0; }, ms);
  }
  setPosition(fen: string) {
    clearTimeout(this.#timer);
    this.#timer = 0;
    this.#dropped = null;
    for (const e of this.#board.querySelectorAll('.pc')) e.remove();
    this.#pieces.clear();
    for (const [s, t, c] of placement(fen)) this.#add(s, t, c);
  }
  #add(s: Square, t: PieceSymbol, c: Color) {
    const p = pieceSvg(t, c);
    place(p, s, this.#o);
    this.#over.before(p);
    this.#pieces.set(s, p);
  }
  playMove(ev: MoveEvent) {
    // Finish whatever is still sliding, then move from an exact position.
    this.#board.querySelectorAll('.taken').forEach((e) => e.remove());
    const mover = this.#pieces.get(ev.from), drop = this.#dropped === ev.to;
    this.#dropped = null;
    if (!mover) return this.setPosition(ev.fen);
    if (ev.captured) {
      const v = this.#pieces.get(ev.captured.square);
      this.#pieces.delete(ev.captured.square);
      if (v) { v.classList.add('taken'); setTimeout(() => v.remove(), settings.anim === 'off' ? 0 : 170); }
    }
    const slide = (p: SVGSVGElement, from: Square, to: Square, jump = false) => {
      this.#pieces.delete(from);
      this.#pieces.set(to, p);
      p.classList.toggle('jump', jump);
      if (jump) requestAnimationFrame(() => p.classList.remove('jump'));
      this.#over.before(p);
      void p.getBoundingClientRect(); // commit the start before the transition
      place(p, to, this.#o);
    };
    slide(mover, ev.from, ev.to, drop);
    if (ev.castle) { const r = this.#pieces.get(ev.castle.rookFrom); if (r) slide(r, ev.castle.rookFrom, ev.castle.rookTo); }
    if (ev.promotion) { mover.remove(); this.#add(ev.to, ev.promotion, ev.color); }
    this.#busy(180);
    this.fx?.sound(ev.mate ? 'mate' : ev.check ? 'check' : ev.promotion ? 'promote' : ev.captured ? 'hit' : ev.castle ? 'castle' : 'step');
    this.fx?.haptic(ev.captured ? 25 : 10);
  }
  gameOver(winner: Color | null) {
    this.#board.classList.add('ended');
    this.fx?.sound(winner ? 'mate' : 'draw');
    this.#busy(500);
    setTimeout(() => this.#board.classList.remove('ended'), 600);
  }
  setOrientation(c: Color) {
    this.#o = c;
    this.#board.classList.add('still');
    for (const [s, p] of this.#pieces) place(p, s, c);
    void this.#board.offsetWidth;
    this.#theme();
    if (this.#marks) this.setMarks(this.#marks);
  }
  setMarks(m: Marks) {
    this.#marks = m;
    const box = (s: Square, cls: string) => { const e = document.createElement('i'); e.className = cls; place(e, s, this.#o); return e; };
    const out: HTMLElement[] = [];
    if (m.last) out.push(box(m.last.from, 'last'), box(m.last.to, 'last'));
    for (const p of m.premoves) out.push(box(p.from, 'pre'), box(p.to, 'pre'));
    if (m.check) out.push(box(m.check, 'chk'));
    if (m.selected) out.push(box(m.selected, 'sel'));
    if (m.hover) out.push(box(m.hover, 'hov'));
    if (settings.dots) for (const t of m.targets) out.push(box(t.square, t.capture ? 'cap' : 'dot'));
    this.#under.replaceChildren(...out);
    let svg = '';
    const mid = (s: Square) => { const { x, y } = cell(s, this.#o); return [x + 0.5, y + 0.5] as const; };
    for (const s of m.circles) { const [x, y] = mid(s); svg += `<circle cx="${x}" cy="${y}" r=".44"/>`; }
    for (const a of m.arrows) {
      const [x, y] = mid(a.from), [u, v] = mid(a.to), len = Math.hypot(u - x, v - y), deg = (Math.atan2(v - y, u - x) * 180) / Math.PI;
      if (len) svg += `<path transform="translate(${x} ${y}) rotate(${deg})" d="M.3-.09H${len - 0.4}V-.25L${len} 0 ${len - 0.4} .25V.09H.3z"${a.color && /^#[0-9a-f]{3,8}$/i.test(a.color) ? ` fill="${a.color}"` : ''}/>`;
    }
    this.#over.innerHTML = svg;
  }
  squareAt(cx: number, cy: number): Square | null {
    const b = this.#board.getBoundingClientRect(), x = Math.floor(((cx - b.left) / b.width) * 8), y = Math.floor(((cy - b.top) / b.height) * 8);
    if (!(x >= 0 && x < 8 && y >= 0 && y < 8)) return null;
    return ('abcdefgh'[this.#o === 'w' ? x : 7 - x]! + (this.#o === 'w' ? 8 - y : y + 1)) as Square;
  }
  drag(from: Square | null, cx = 0, cy = 0) {
    const held = this.#board.querySelector<SVGSVGElement>('.held');
    if (!from) {
      if (!held) return;
      held.classList.remove('held');
      held.classList.add('jump');
      for (const [s, p] of this.#pieces) if (p === held) place(p, s, this.#o);
      const sq = this.#dropped;
      // Remember the drop only for the move played in this same turn of the event loop.
      setTimeout(() => { held.classList.remove('jump'); if (this.#dropped === sq) this.#dropped = null; });
      return;
    }
    const p = this.#pieces.get(from), b = this.#board.getBoundingClientRect();
    if (!p || !b.width) return;
    p.classList.add('held');
    this.#over.before(p);
    this.#at = [cx, cy];
    this.#dropped = this.squareAt(cx, cy);
    p.style.transform = `translate(${((cx - b.left) / b.width) * 800 - 50}%, ${((cy - b.top) / b.height) * 800 - 50}%) scale(1.25)`;
  }
  #at: [number, number] = [0, 0];
  dispose() {
    clearTimeout(this.#timer);
    this.#off();
    this.#ro.disconnect();
    this.fx?.dispose();
    this.el.remove();
  }
}
