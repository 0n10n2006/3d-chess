import { Chess } from 'chess.js';
import type { MoveEvent } from '../../shared/protocol.ts';
import { applyMove } from '../../shared/rules.ts';
import { noMarks } from '../board/view.ts';
import { settings } from '../settings.ts';
import { h, icon } from './dom.ts';
import { Stage } from './stage.ts';

const OPERA = 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#';
/** The loop opens here, one move before the sacrifices start. */
const START = 16;

function moves(): MoveEvent[] {
  const read = new Chess(), play = new Chess();
  return OPERA.split(' ').map((san) => { const m = read.move(san); return applyMove(play, { from: m.from, to: m.to })!; });
}

/** The lobby's stage: a real board playing Morphy's Opera Game, silently, for as long as someone is looking. */
export function mountDemo(): { el: HTMLElement; dispose(): void } {
  const events = moves(), stage = new Stage(true), still = settings.anim === 'off';
  let ply = START, rest = 0, paused = still, seen = true;
  const line = h('span', { class: 'demo-move' });
  const show = () => {
    const e = events[ply - 1]!;
    stage.setMarks({ ...noMarks(), last: { from: e.from, to: e.to } });
    line.textContent = `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '...'} ${e.san}`;
  };
  const reset = () => { ply = START; stage.setPosition(events[ply - 1]!.fen); show(); };
  const pause = h('button', { class: 'icon-btn', type: 'button', onclick: () => { paused = !paused; label(); } });
  const label = () => { pause.replaceChildren(icon(paused ? 'play' : 'pause')); pause.title = paused ? 'Play the demo' : 'Pause the demo'; pause.setAttribute('aria-label', pause.title); };
  label();
  stage.el.setAttribute('aria-hidden', 'true');
  const el = h('section', { class: 'demo', 'aria-label': 'Demo game' }, stage.el,
    h('div', { class: 'demo-cap' }, h('p', {}, h('b', {}, 'Morphy’s Opera Game'), ' Paris, 1858'), line, pause));
  reset();
  const io = new IntersectionObserver(([e]) => { seen = !!e?.isIntersecting; });
  io.observe(el);
  // Each move waits for the last scene to finish, then a beat; the final position stays up longer.
  const timer = setInterval(() => {
    if (paused || !seen || document.hidden || document.querySelector('dialog[open]') || !stage.ready || stage.animating) return;
    if ((rest += 100) < (ply === events.length ? 3500 : 700)) return;
    rest = 0;
    if (ply === events.length) return reset();
    stage.playMove(events[ply++]!);
    show();
  }, 100);
  return { el, dispose() { clearInterval(timer); io.disconnect(); stage.dispose(); } };
}
