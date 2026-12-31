import type { GameResult, TimeControl } from '../../shared/protocol.ts';

type Kid = Node | string | number | null | undefined | false;
/** Builds an element. Strings become text nodes, so names and chat can never inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  el.append(...kids.filter((x) => x !== null && x !== undefined && x !== false).map((x) => (x instanceof Node ? x : String(x))));
  return el;
}

const ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>', flip: '<path d="M7 4v15M3 8l4-4 4 4M17 20V5M13 16l4 4 4-4"/>',
  gear: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="3"/><circle cx="8" cy="17" r="3"/>',
  chat: '<path d="M4 5h16v11H11l-5 4v-4H4z"/>', flag: '<path d="M6 21V4M6 4h12l-3 4.5L18 13H6"/>',
  draw: '<path d="M5 9h14M5 15h14"/>', undo: '<path d="M8 5L4 9l4 4M4 9h10a5.5 5.5 0 010 11H8"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  first: '<path d="M18 6l-7 6 7 6M7 6v12"/>', prev: '<path d="M15 6l-7 6 7 6"/>', next: '<path d="M9 6l7 6-7 6"/>', last: '<path d="M6 6l7 6-7 6M17 6v12"/>',
  copy: '<path d="M9 9h11v11H9zM15 9V4H4v11h5"/>', share: '<path d="M12 15V4M8 7l4-4 4 4M5 12v8h14v-8"/>',
  full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
  edit: '<path d="M4 20l1-5L16 4l4 4L9 19z"/>', again: '<path d="M20 12a8 8 0 11-2.5-5.8M20 3v4.5h-4.5"/>',
  play: '<path d="M8 5l11 7-11 7z"/>', pause: '<path d="M8 5v14M16 5v14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', review: '<path d="M4 19l5-7 4 4 7-10"/>', eye: '<path d="M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
  chip: '<path d="M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  idea: '<path d="M9.5 21h5M9 17.5h6c0-2 3-3.500 3-8a6 6 0 00-12 0c0 4.500 3 6 3 8z"/>',
};
export type IconName = keyof typeof ICONS;
export function icon(name: IconName): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return t.content.firstChild as SVGSVGElement;
}
export const iconButton = (name: IconName, label: string, onclick: () => void, cls = '') =>
  h('button', { class: `icon-btn ${cls}`, type: 'button', 'aria-label': label, title: label, onclick }, icon(name));
export const button = (label: string, onclick: () => void, cls = '', ic?: IconName) =>
  h('button', { class: `btn ${cls}`, type: 'button', onclick }, ic && icon(ic), label);

let n = 0;
/** A row of radio buttons drawn as one control. */
export function segmented<T extends string>(label: string, options: [T, string][], value: T, onchange: (v: T) => void) {
  const name = `seg${n++}`;
  return h('fieldset', { class: 'seg' }, h('legend', {}, label), h('div', {}, ...options.map(([v, text]) => {
    const input = h('input', { type: 'radio', name, value: v, onchange: () => onchange(v) });
    input.checked = v === value;
    return h('label', {}, input, h('span', {}, text));
  })));
}
export function toggle(label: string, value: boolean, onchange: (v: boolean) => void) {
  const input: HTMLInputElement = h('input', { type: 'checkbox', role: 'switch', onchange: () => onchange(input.checked) });
  input.checked = value;
  return h('label', { class: 'switch' }, h('span', {}, label), input);
}

/** Native modal sheet. `onclose` also runs for Escape and for a tap outside. */
export function sheet(title: string, body: Kid[], onclose?: () => void) {
  const d: HTMLDialogElement = h('dialog', { class: 'sheet', 'aria-label': title },
    h('header', {}, h('h2', {}, title), iconButton('close', 'Close', () => d.close())), h('div', { class: 'sheet-body' }, ...body));
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => { d.remove(); onclose?.(); });
  document.body.append(d);
  d.showModal();
  return d;
}

let toastBox: HTMLElement | null = null;
export function toast(message: string) {
  toastBox?.remove();
  const el = (toastBox = h('div', { class: 'toast', role: 'status' }, message));
  (document.querySelector('dialog[open]') ?? document.body).append(el);
  setTimeout(() => el.remove(), 3200);
}
export async function copy(text: string, what: string) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const t = h('textarea', { style: 'position:fixed;opacity:0' });
    t.value = text;
    (document.querySelector('dialog[open]') ?? document.body).append(t);
    t.select();
    try { ok = document.execCommand('copy'); } catch { /* reported below */ }
    t.remove();
  }
  toast(ok ? `${what} copied` : 'Your browser blocked copying');
}
export async function share(url: string) {
  if (!navigator.share) return copy(url, 'Link');
  try { await navigator.share({ title: 'Dramatic Chess', url }); } catch (e) { if ((e as Error).name !== 'AbortError') await copy(url, 'Link'); }
}
/** Updates a list in place: an element survives while its signature is unchanged, so a tap or focus is never lost. */
export function keyed<T>(box: HTMLElement, items: T[], id: (t: T) => string, sig: (t: T) => string, render: (t: T) => HTMLElement) {
  const old = new Map([...box.children].map((c) => [(c as HTMLElement).dataset.key, c as HTMLElement]));
  const next = items.map((t) => {
    const had = old.get(id(t));
    if (had?.dataset.sig === sig(t)) return had;
    const el = render(t);
    el.dataset.key = id(t);
    el.dataset.sig = sig(t);
    return el;
  });
  if (next.length !== box.children.length || next.some((e, i) => box.children[i] !== e)) box.replaceChildren(...next);
}

export function fmtClock(ms: number): string {
  ms = Math.max(0, ms);
  if (ms < 10_000) return `0:0${(Math.floor(ms / 100) / 10).toFixed(1)}`;
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60), p = (x: number) => String(x).padStart(2, '0');
  return m >= 60 ? `${Math.floor(m / 60)}:${p(m % 60)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}
export const fmtTc = (tc: TimeControl) => (tc.base ? `${tc.base / 60000 === 0.5 ? '½' : +(tc.base / 60000).toFixed(2)}+${tc.inc / 1000}` : 'Untimed');

const REASONS: Record<GameResult['reason'], string> = {
  checkmate: 'by checkmate', resign: 'by resignation', timeout: 'on time', abandoned: 'opponent left', stalemate: 'by stalemate',
  repetition: 'by repetition', fifty: 'by the fifty-move rule', material: 'neither side can mate', agreement: 'by agreement',
  'timeout-material': 'time ran out, but no mate was possible', aborted: 'called off before both sides had moved',
};
export const reasonText = (r: GameResult, you?: 'w' | 'b' | null) =>
  r.reason === 'abandoned' && you && r.winner !== you ? 'you left the game' : r.reason === 'abandoned' && !you ? 'by abandonment' : REASONS[r.reason];
