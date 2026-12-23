import type { Chess } from 'chess.js';
import type { Color, MoveInput, PieceSymbol, Square } from '../../shared/protocol.ts';
import { onSettings, settings } from '../settings.ts';
import { pieceSvg } from './board2d.ts';
import { noMarks, type BoardView, type Marks } from './view.ts';

export type Pieces = Map<Square, { type: PieceSymbol; color: Color }>;
export const piecesOf = (chess: Chess): Pieces => new Map(chess.board().flat().flatMap((p) => (p ? [[p.square, { type: p.type, color: p.color }]] : [])));

const at = (f: number, r: number): Square | null => (f < 0 || f > 7 || r < 0 || r > 7 ? null : ((String.fromCharCode(97 + f) + (r + 1)) as Square));
const RAYS: Record<'b' | 'r', number[][]> = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] };

/** Every square this piece could reach if the board were otherwise empty: anything may change before a premove runs. */
export function premoveTargets(pieces: Pieces, from: Square, castling: { k: boolean; q: boolean }): Square[] {
  const p = pieces.get(from);
  if (!p) return [];
  const f = from.charCodeAt(0) - 97, r = Number(from[1]) - 1, out: (Square | null)[] = [];
  const step = (df: number, dr: number) => out.push(at(f + df, r + dr));
  const slide = (dirs: number[][]) => { for (const [df, dr] of dirs) for (let i = 1; i < 8; i++) step(df! * i, dr! * i); };
  if (p.type === 'p') {
    const up = p.color === 'w' ? 1 : -1;
    step(0, up); step(1, up); step(-1, up);
    if (r === (p.color === 'w' ? 1 : 6)) step(0, 2 * up);
  } else if (p.type === 'n') for (const [a, b] of [[1, 2], [2, 1]]) for (const x of [1, -1]) for (const y of [1, -1]) step(a! * x, b! * y);
  else if (p.type === 'k') {
    for (const [df, dr] of [...RAYS.b, ...RAYS.r]) step(df!, dr!);
    const home = p.color === 'w' ? 0 : 7;
    if (f === 4 && r === home) {
      const rook = (file: number) => { const q = pieces.get(at(file, home)!); return q?.type === 'r' && q.color === p.color; };
      if (castling.k && rook(7)) step(2, 0);
      if (castling.q && rook(0)) step(-2, 0);
    }
  } else {
    if (p.type !== 'r') slide(RAYS.b);
    if (p.type !== 'b') slide(RAYS.r);
  }
  return out.filter((s) => s !== null);
}
/** The board as it would look if the premoves all worked. */
export function applyPremoves(pieces: Pieces, moves: MoveInput[]): Pieces {
  const b = new Map(pieces);
  for (const m of moves) {
    const p = b.get(m.from);
    if (!p) continue;
    b.delete(m.from);
    if (p.type === 'k' && Math.abs(m.from.charCodeAt(0) - m.to.charCodeAt(0)) === 2) {
      const rank = m.from[1]!, king = m.to[0] === 'g', corner = ((king ? 'h' : 'a') + rank) as Square, rook = b.get(corner);
      if (rook) { b.delete(corner); b.set(((king ? 'f' : 'd') + rank) as Square, rook); }
    }
    b.set(m.to, { type: m.promotion ?? p.type, color: p.color });
  }
  return b;
}
/** Castling rights left once these premoves have run. */
export function rightsAfter(rights: { k: boolean; q: boolean }, moves: MoveInput[], color: Color) {
  const home = color === 'w' ? '1' : '8', left = new Set(moves.map((m) => m.from as string));
  return { k: rights.k && !left.has(`e${home}`) && !left.has(`h${home}`), q: rights.q && !left.has(`e${home}`) && !left.has(`a${home}`) };
}

export interface Option { to: Square; promotion: boolean; capture: boolean; /** false for the castle-onto-rook shortcut */ show: boolean }
/** What a tap on each square means for the piece on `from`. */
export function optionsFor(chess: Chess, me: Color, premoves: MoveInput[], from: Square): Map<Square, Option> {
  const out = new Map<Square, Option>(), live = chess.turn() === me;
  const pieces = live ? piecesOf(chess) : applyPremoves(piecesOf(chess), premoves), p = pieces.get(from);
  if (p?.color !== me) return out;
  if (live) for (const m of chess.moves({ square: from, verbose: true })) out.set(m.to, { to: m.to, promotion: !!m.promotion, capture: !!m.captured, show: true });
  else {
    const c = chess.getCastlingRights(me);
    for (const to of premoveTargets(pieces, from, rightsAfter({ k: c.k, q: c.q }, premoves, me)))
      out.set(to, { to, promotion: p.type === 'p' && (to[1] === '1' || to[1] === '8'), capture: pieces.has(to), show: true });
  }
  // King onto its own rook also castles.
  if (p.type === 'k' && from[0] === 'e') for (const [dest, corner] of [['g', 'h'], ['c', 'a']]) {
    const o = out.get((dest! + from[1]) as Square), rook = (corner! + from[1]) as Square;
    if (o && pieces.get(rook)?.type === 'r' && !out.has(rook)) out.set(rook, { ...o, show: false });
  }
  return out;
}
/** Reads "Nf3", "nf3", "e2e4", "e7e8q" or "0-0" as a legal move. */
export function parseMove(chess: Chess, text: string): MoveInput | null {
  const clean = (s: string) => s.replace(/[+#x=\s-]/g, ''), t = clean(text).replace(/0/g, 'O'), all = chess.moves({ verbose: true });
  const pick = (list: typeof all) => (list.length === 1 ? list[0] : undefined);
  const m = pick(all.filter((x) => clean(x.san) === t)) ?? pick(all.filter((x) => x.from + x.to + (x.promotion ?? '') === t.toLowerCase()))
    ?? pick(all.filter((x) => clean(x.san).toLowerCase() === t.toLowerCase()));
  return m ? { from: m.from, to: m.to, promotion: m.promotion as MoveInput['promotion'] } : null;
}
/** Screen position of a square's centre, found by asking the view, so it works for any camera. */
export function squareCenter(view: BoardView, s: Square): { x: number; y: number; size: number } | null {
  const b = view.el.getBoundingClientRect(), n = 48;
  let x = 0, y = 0, hits = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const px = b.left + ((i + 0.5) / n) * b.width, py = b.top + ((j + 0.5) / n) * b.height;
    if (view.squareAt(px, py) === s) { x += px; y += py; hits++; }
  }
  return hits ? { x: x / hits, y: y / hits, size: Math.sqrt((hits * b.width * b.height) / (n * n)) } : null;
}

export interface PlayState {
  chess: Chess;
  /** Side the user moves, or null to allow only arrows. */
  me: Color | null;
  /** Allow queueing moves while it is the other side's turn. */
  premove: boolean;
  premoves: MoveInput[];
  last?: { from: Square; to: Square };
}
export interface InteractionEvents {
  move(m: MoveInput): void;
  premoves(list: MoveInput[]): void;
  illegal?(): void;
  /** Text typed so far for a keyboard move. */
  typing?(text: string): void;
}
type Gesture = { id: number; kind: 'target' | 'piece' | 'empty' | 'draw'; sq: Square | null; x: number; y: number; dragging: boolean; was: boolean };

/** Turns pointers and keys into legal moves, for any BoardView. Call `update` after every change of position. */
export class Interaction {
  #view: BoardView;
  #cb: InteractionEvents;
  #s: PlayState | null = null;
  #sel: Square | null = null;
  #opts = new Map<Square, Option>();
  #g: Gesture | null = null;
  #hover: Square | null = null;
  #cursor: Square = 'e2';
  #arrows: Marks['arrows'] = [];
  #circles: Square[] = [];
  #picker: { el: HTMLElement; from: Square; to: Square } | null = null;
  #typed = '';
  #orientation: Color = 'w';
  #sig = '';
  #ac = new AbortController();

  constructor(view: BoardView, cb: InteractionEvents) {
    this.#view = view;
    this.#cb = cb;
    const el = view.el, o = { signal: this.#ac.signal };
    el.tabIndex = 0;
    el.setAttribute('role', 'application');
    el.setAttribute('aria-label', 'Chess board. Arrow keys move the cursor, Enter picks up and puts down. You can also type a move, such as Nf3, and press Enter.');
    el.addEventListener('pointerdown', this.#down, o);
    el.addEventListener('pointermove', this.#move, o);
    el.addEventListener('pointerup', this.#up, o);
    el.addEventListener('pointercancel', () => this.#cancel(), o);
    el.addEventListener('lostpointercapture', (e) => { if (this.#g?.id === e.pointerId) this.#cancel(); }, o);
    el.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    for (const t of ['gesturestart', 'touchmove', 'dblclick']) el.addEventListener(t, (e) => e.cancelable && e.preventDefault(), { ...o, passive: false });
    el.addEventListener('blur', () => { if (!this.#g) { this.#hover = null; this.#draw(); } }, o);
    addEventListener('blur', () => this.#cancel(), o);
    document.addEventListener('keydown', this.#key, o);
    this.#ac.signal.addEventListener('abort', onSettings(() => { this.#sig = ''; this.#draw(); }));
  }
  dispose() { this.#cancel(); this.#closePicker(); this.#ac.abort(); }
  setOrientation(c: Color) { this.#orientation = c; this.#closePicker(); }

  update(s: PlayState) {
    const old = this.#s?.last;
    this.#s = s;
    if (old?.from !== s.last?.from || old?.to !== s.last?.to) { this.#arrows = []; this.#circles = []; }
    // A move can arrive while a piece is held or picked: keep it if it is still ours to move.
    if (this.#sel && !this.#own(this.#sel)) { this.#cancel(); this.#sel = null; }
    this.#opts = this.#sel ? this.#options(this.#sel) : new Map();
    if (this.#picker && !this.#options(this.#picker.from).get(this.#picker.to)?.promotion) this.#closePicker();
    if (this.#g?.dragging && this.#sel) { const r = this.#real(this.#sel); if (r) this.#view.drag(r, this.#g.x, this.#g.y); }
    this.#draw();
  }

  get #live() { return !!this.#s?.me && this.#s.chess.turn() === this.#s.me; }
  #virtual(): Pieces { const s = this.#s!; return this.#live ? piecesOf(s.chess) : applyPremoves(piecesOf(s.chess), s.premoves); }
  #own(sq: Square) {
    const s = this.#s;
    return !!s?.me && (this.#live || s.premove) && this.#virtual().get(sq)?.color === s.me;
  }
  #options(from: Square) {
    const s = this.#s;
    return s?.me && (this.#live || s.premove) ? optionsFor(s.chess, s.me, s.premoves, from) : new Map<Square, Option>();
  }
  /** Where the piece on virtual square `sq` is actually drawn. */
  #real(sq: Square): Square | null {
    if (this.#live) return sq;
    for (const m of [...this.#s!.premoves].reverse()) if (m.to === sq) sq = m.from;
    return piecesOf(this.#s!.chess).has(sq) ? sq : null;
  }
  /** The user's piece under the pointer. Views may report a stale square in mid-animation, so check it. */
  #pieceAt(x: number, y: number): Square | null {
    const board = this.#view.squareAt(x, y), hit = this.#view.squareAt(x, y, 'piece');
    if (hit && this.#own(hit)) return hit;
    if (hit && !this.#live && this.#s) {
      let sq = hit;
      for (const m of this.#s.premoves) if (m.from === sq) sq = m.to;
      if (sq !== hit && this.#own(sq)) return sq;
    }
    return board && this.#own(board) ? board : null;
  }
  #select(sq: Square | null) {
    this.#sel = sq;
    this.#opts = sq ? this.#options(sq) : new Map();
    this.#draw();
  }

  #down = (e: PointerEvent) => {
    if ((e.target as Element).closest?.('.promo')) return;
    e.preventDefault(); // no focus ring, text selection or synthetic mouse events
    if (this.#g || !e.isPrimary) return this.#cancel(); // a second finger is never a move
    if (this.#picker) return this.#closePicker();
    if (!this.#s) return;
    const x = e.clientX, y = e.clientY, sq = this.#view.squareAt(x, y), g: Gesture = { id: e.pointerId, kind: 'empty', sq, x, y, dragging: false, was: false };
    if (e.button === 2) {
      if (this.#sel || this.#s.premoves.length) {
        this.#select(null);
        if (this.#s.premoves.length && !this.#live) this.#cb.premoves([]);
        return;
      }
      g.kind = 'draw';
    } else if (e.button) return;
    else if (this.#sel && sq && this.#opts.has(sq)) g.kind = 'target';
    else {
      const p = this.#pieceAt(x, y);
      if (p) { g.kind = 'piece'; g.was = p === this.#sel; g.sq = p; this.#select(p); }
    }
    this.#g = g;
    try { this.#view.el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  };
  #move = (e: PointerEvent) => {
    const g = this.#g;
    if (!g || g.id !== e.pointerId) return;
    if (g.kind !== 'draw' && e.buttons & 2) return this.#cancel(); // right button while dragging
    if (!g.dragging) {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < (e.pointerType === 'mouse' ? 5 : 9)) return;
      if (g.kind === 'target' && g.sq && this.#own(g.sq)) { g.kind = 'piece'; this.#select(g.sq); } // dragging our rook, not castling
      if (g.kind !== 'piece') return;
      g.dragging = true;
    }
    g.x = e.clientX;
    g.y = e.clientY;
    const real = this.#sel && this.#real(this.#sel), over = this.#view.squareAt(g.x, g.y);
    if (real) this.#view.drag(real, g.x, g.y);
    const hover = over && this.#opts.has(over) ? over : null;
    if (hover !== this.#hover) { this.#hover = hover; this.#draw(); }
  };
  #up = (e: PointerEvent) => {
    const g = this.#g;
    if (!g || g.id !== e.pointerId) return;
    this.#g = null;
    const to = this.#view.squareAt(e.clientX, e.clientY);
    if (g.dragging) { this.#view.drag(null); this.#hover = null; }
    if (g.kind === 'draw') return this.#sketch(g.sq, to);
    if (this.#arrows.length || this.#circles.length) { this.#arrows = []; this.#circles = []; }
    if (g.kind === 'target') { if (to === g.sq && this.#sel && to) return this.#commit(this.#sel, to); }
    else if (g.kind === 'piece') {
      if (g.dragging) {
        if (to && this.#sel && this.#opts.has(to)) return this.#commit(this.#sel, to);
        if (to && to !== g.sq) this.#cb.illegal?.();
      } else if (g.was) return this.#select(null);
    } else if (to === g.sq) return this.#clear();
    this.#draw();
  };
  /** Tap on nothing: first drops the selection, then the premoves. */
  #clear() {
    if (this.#sel) return this.#select(null);
    if (this.#s?.premoves.length && !this.#live) this.#cb.premoves([]);
    this.#draw();
  }
  #cancel() {
    const g = this.#g;
    if (!g) return;
    this.#g = null;
    if (g.dragging) this.#view.drag(null);
    this.#hover = null;
    this.#draw();
  }
  #sketch(from: Square | null, to: Square | null) {
    if (from && to && from === to) this.#circles = this.#circles.includes(to) ? this.#circles.filter((s) => s !== to) : [...this.#circles, to];
    else if (from && to) {
      const rest = this.#arrows.filter((a) => a.from !== from || a.to !== to);
      this.#arrows = rest.length < this.#arrows.length ? rest : [...rest, { from, to }];
    }
    this.#draw();
  }

  #commit(from: Square, tap: Square) {
    const o = this.#options(from).get(tap);
    this.#select(null);
    if (!o) return;
    if (o.promotion && !settings.autoQueen) this.#openPicker(from, o.to);
    else this.#play({ from, to: o.to, ...(o.promotion && { promotion: 'q' as const }) });
  }
  /** The server accepts at most eight queued moves. */
  #play(m: MoveInput) {
    const s = this.#s;
    if (!s) return;
    if (this.#live) this.#cb.move(m); else if (s.premoves.length < 8) this.#cb.premoves([...s.premoves, m]);
    else this.#cb.illegal?.();
  }

  #openPicker(from: Square, to: Square) {
    this.#closePicker();
    const me = this.#s!.me!, host = this.#view.el, b = host.getBoundingClientRect(), c = squareCenter(this.#view, to);
    const el = document.createElement('div');
    el.className = 'promo';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Promote to');
    for (const [p, name] of [['q', 'Queen'], ['r', 'Rook'], ['b', 'Bishop'], ['n', 'Knight']] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', name);
      btn.append(pieceSvg(p, me));
      btn.onclick = () => {
        const ok = this.#options(from).get(to)?.promotion;
        this.#closePicker();
        if (ok) this.#play({ from, to, promotion: p });
      };
      el.append(btn);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'cancel';
    x.textContent = 'Cancel';
    x.onclick = () => this.#closePicker();
    el.append(x);
    host.append(el);
    const w = el.offsetWidth, h = el.offsetHeight, cx = (c?.x ?? b.left + b.width / 2) - b.left, cy = (c?.y ?? b.top) - b.top, gap = (c?.size ?? 40) * 0.6;
    el.style.left = `${Math.max(4, Math.min(b.width - w - 4, cx - w / 2))}px`;
    el.style.top = `${Math.max(4, Math.min(b.height - h - 4, cy < b.height / 2 ? cy + gap : cy - gap - h))}px`;
    this.#picker = { el, from, to };
    el.querySelector('button')!.focus({ preventScroll: true });
    this.#draw();
  }
  #closePicker() {
    if (!this.#picker) return;
    this.#picker.el.remove();
    this.#picker = null;
    this.#draw();
  }

  #type(text: string) { this.#typed = text; this.#cb.typing?.(text); }
  #key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !this.#s) return;
    const target = e.target as HTMLElement, k = e.key;
    if (this.#picker) {
      const buttons = [...this.#picker.el.querySelectorAll('button')], i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const quick = 'qrbn'.indexOf(k.toLowerCase());
      if (k === 'Escape') this.#closePicker();
      else if (k.length === 1 && quick >= 0) buttons[quick]!.click();
      else if (k === 'ArrowRight' || k === 'ArrowDown') buttons[(i + 1) % buttons.length]!.focus();
      else if (k === 'ArrowLeft' || k === 'ArrowUp') buttons[(i + buttons.length - 1) % buttons.length]!.focus();
      else return;
      e.preventDefault();
      return e.stopImmediatePropagation();
    }
    if (target.closest?.('input, textarea, select, dialog')) return;
    const onBoard = target === this.#view.el, eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (k === 'Enter' && this.#typed) {
      const m = this.#live ? parseMove(this.#s.chess, this.#typed) : null;
      this.#type('');
      if (m) this.#cb.move(m); else this.#cb.illegal?.();
      return eat();
    }
    if (k === 'Escape' && (this.#typed || this.#sel || this.#g || this.#s.premoves.length)) {
      if (this.#typed) this.#type('');
      else if (this.#g) this.#cancel();
      else this.#clear();
      return eat();
    }
    if (k === 'Backspace' && this.#typed) { this.#type(this.#typed.slice(0, -1)); return eat(); }
    if (this.#s.me && k.length === 1 && /[a-h1-8KQRBNOxo0=+#-]/.test(k) && this.#typed.length < 8) { this.#type(this.#typed + k); return eat(); }
    if (!onBoard) return;
    const d = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[k], flip = this.#orientation === 'w' ? 1 : -1;
    if (d) {
      const next = at(this.#cursor.charCodeAt(0) - 97 + d[0]! * flip, Number(this.#cursor[1]) - 1 + d[1]! * flip);
      if (next) this.#cursor = next;
      this.#hover = this.#cursor;
      this.#draw();
      return eat();
    }
    if (k === 'Enter' || k === ' ') {
      if (this.#sel && this.#opts.has(this.#cursor)) this.#commit(this.#sel, this.#cursor);
      else if (this.#own(this.#cursor) && this.#sel !== this.#cursor) this.#select(this.#cursor);
      else this.#clear();
      return eat();
    }
  };

  #draw() {
    const s = this.#s;
    if (!s) return;
    const m = noMarks();
    m.selected = this.#sel ?? this.#picker?.from;
    m.hover = this.#hover ?? undefined;
    for (const [square, o] of this.#opts) if (o.show) m.targets.push({ square, capture: o.capture });
    m.last = s.last;
    if (s.chess.inCheck()) m.check = s.chess.findPiece({ type: 'k', color: s.chess.turn() })[0];
    m.premoves = [...s.premoves, ...(this.#picker && !this.#live ? [{ from: this.#picker.from, to: this.#picker.to }] : [])].map(({ from, to }) => ({ from, to }));
    m.arrows = this.#arrows;
    m.circles = this.#circles;
    const sig = JSON.stringify(m);
    if (sig === this.#sig) return; // rebuilding 3D marks is not free
    this.#sig = sig;
    this.#view.setMarks(m);
  }
}
