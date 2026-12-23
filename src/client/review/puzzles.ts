import './review.css';
import type { Chess } from 'chess.js';
import { eloDelta } from '../../../server/game.ts';
import type { MoveEvent, MoveInput } from '../../shared/protocol.ts';
import { applyMove, replay } from '../../shared/rules.ts';
import { Interaction } from '../board/interaction.ts';
import { fromUci, uci } from '../engine.ts';
import { button, h } from '../ui/dom.ts';
import { MarkedStage, other } from './board.ts';

/** As in the Lichess database: the first move is the opponent's, the solver answers. */
export interface Puzzle { id: string; fen: string; moves: string; rating: number; themes: string[]; url: string }
export interface Progress { rating: number; played: number; streak: number; best: number; seen: string[] }

export const fresh = (): Progress => ({ rating: 1000, played: 0, streak: 0, best: 0, seen: [] });
/** A solved puzzle counts as a win against its rating. A hint makes it count for nothing. */
export function score(p: Progress, puzzle: Puzzle, outcome: 'solved' | 'hinted' | 'failed'): Progress {
  const streak = outcome === 'solved' ? p.streak + 1 : outcome === 'failed' ? 0 : p.streak;
  const rating = outcome === 'hinted' ? p.rating : Math.max(400, p.rating + eloDelta(p.rating, puzzle.rating, outcome === 'solved' ? 1 : 0, p.played));
  return { rating, streak, best: Math.max(p.best, streak), played: p.played + 1, seen: [...p.seen.filter((x) => x !== puzzle.id), puzzle.id] };
}
/** One of the five unseen puzzles nearest the player's rating. When all are done, the oldest come round again. */
export function choose(all: Puzzle[], p: Progress, random = Math.random): Puzzle {
  const seen = new Set(p.seen.slice(all.length <= p.seen.length ? Math.ceil(all.length / 2) : 0));
  const near = all.filter((x) => !seen.has(x.id)).sort((a, b) => Math.abs(a.rating - p.rating) - Math.abs(b.rating - p.rating)).slice(0, 5);
  return near[Math.floor(random() * near.length)]!;
}
/** The listed move is right, and so is any other checkmate. */
export const isRight = (ev: MoveEvent, wanted: string) => ev.mate || uci(ev) === wanted;

const KEY = 'chess.puzzles';
function read(): Progress {
  try {
    const p = { ...fresh(), ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } as Progress;
    return Array.isArray(p.seen) && [p.rating, p.played, p.streak, p.best].every(Number.isFinite) ? p : fresh();
  } catch { return fresh(); }
}
const themeName = (t: string) => { const s = t.replace(/In(\d)/, ' in $1').replace(/([A-Z])/g, ' $1').toLowerCase(); return s[0]!.toUpperCase() + s.slice(1); };

export function mountPuzzles(el: HTMLElement): () => void {
  let all: Puzzle[] = [], me = read(), puzzle: Puzzle | null = null, moves: string[] = [], chess: Chess | null = null, events: MoveEvent[] = [];
  /** wait = pieces are moving by themselves */
  let state: 'wait' | 'yours' | 'done' = 'wait', counted = false, hints = 0, usedHint = false, gone = false, timer = 0;

  const stage = new MarkedStage();
  const stats = h('p', { class: 'pz-stats' }), say = h('p', { class: 'pz-say', role: 'status' }), about = h('p', { class: 'pz-about' });
  const hint = button('Hint', giveHint), show = button('Show solution', reveal), again = button('Try again', () => begin(puzzle!), '', 'again'), next = button('Next puzzle', () => begin(choose(all, me)), 'hot', 'next');
  const root = h('div', { class: 'rv pz' }, h('div', { class: 'rv-board' }, h('div', { class: 'rv-stage' }, stage.el)),
    h('div', { class: 'rv-side' }, stats, say, about, h('div', { class: 'pz-acts' }, hint, show, again, next)));
  el.append(root);
  const interaction = new Interaction(stage, { move: tryMove, premoves: () => {}, illegal: () => stage.sound('illegal') });

  function render() {
    stats.replaceChildren('Puzzle rating ', h('b', {}, me.rating), ' Streak ', h('b', {}, me.streak), ' Best ', h('b', {}, me.best));
    const last = events.at(-1);
    if (chess) interaction.update({ chess, me: state === 'yours' ? chess.turn() : null, premove: false, premoves: [], last: last && { from: last.from, to: last.to } });
    hint.hidden = show.hidden = state === 'done' || !puzzle;
    hint.disabled = show.disabled = state !== 'yours';
    again.hidden = next.hidden = state !== 'done';
    about.replaceChildren(...(state === 'done' && puzzle ? [`Rated ${puzzle.rating}. ${puzzle.themes.map(themeName).join(', ')}. `, h('a', { href: puzzle.url, target: '_blank', rel: 'noopener' }, 'See the game on Lichess')] : []));
  }
  /** Waits for the board to come to rest, so no animation is cut short; `cap` covers a stalled tab. */
  function after(least: number, then: () => void, cap = 2500) {
    clearTimeout(timer);
    const began = Date.now();
    const poll = () => { if (gone) return; if (Date.now() - began < cap && stage.animating) timer = window.setTimeout(poll, 60); else then(); };
    timer = window.setTimeout(poll, least);
  }
  function push(m: MoveInput) {
    const ev = applyMove(chess!, m);
    if (!ev) return null;
    events.push(ev);
    stage.playMove(ev);
    return ev;
  }
  function begin(p: Puzzle) {
    if (p !== puzzle) counted = usedHint = false; // trying the same one again never changes the rating
    puzzle = p;
    moves = p.moves.split(' ');
    ({ chess } = replay([], p.fen));
    events = [];
    hints = 0;
    state = 'wait';
    const mine = other(chess.turn());
    stage.annotate(null);
    stage.setPosition(p.fen);
    stage.setOrientation(mine);
    interaction.setOrientation(mine);
    const side = mine === 'w' ? 'White' : 'Black';
    say.textContent = `You play ${side}.`;
    render();
    after(700, () => { push(fromUci(moves[0]!)); state = 'yours'; say.textContent = `Find the best move for ${side}.`; render(); });
  }
  function count(outcome: 'solved' | 'hinted' | 'failed') {
    if (counted || !puzzle) return;
    counted = true;
    me = score(me, puzzle, outcome);
    try { localStorage.setItem(KEY, JSON.stringify(me)); } catch { /* kept for this visit */ }
  }
  function tryMove(m: MoveInput) {
    if (state !== 'yours') return;
    const wanted = moves[events.length]!, ev = push(m);
    if (!ev) return;
    stage.annotate(null);
    if (isRight(ev, wanted)) {
      hints = 0;
      if (ev.mate || events.length === moves.length) {
        count(usedHint ? 'hinted' : 'solved');
        state = 'done';
        say.textContent = 'Solved.';
        return render();
      }
      state = 'wait';
      say.textContent = 'Right. Keep going.';
      render();
      return after(450, () => { push(fromUci(moves[events.length]!)); state = 'yours'; render(); });
    }
    count('failed');
    state = 'wait';
    say.textContent = `${ev.san} is not it. Try something else.`;
    render();
    after(700, () => { chess!.undo(); events.pop(); stage.setPosition(chess!.fen()); state = 'yours'; render(); });
  }
  function giveHint() {
    if (state !== 'yours') return;
    usedHint = true;
    const m = fromUci(moves[events.length]!);
    hints++;
    stage.annotate(hints > 1 ? m : null, m.from);
    say.textContent = hints > 1 ? 'That is the move.' : 'Move the piece in the circle.';
  }
  function reveal() {
    if (state !== 'yours') return;
    count('failed');
    state = 'wait';
    stage.annotate(null);
    say.textContent = 'Here is the solution.';
    render();
    const step = () => {
      if (events.length >= moves.length) { state = 'done'; return render(); }
      push(fromUci(moves[events.length]!));
      render();
      after(600, step);
    };
    step();
  }

  async function start() {
    say.textContent = 'Loading puzzles';
    render();
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}puzzles.json`);
      if (!r.ok) throw new Error(String(r.status));
      all = (await r.json()).puzzles;
      if (!gone) begin(choose(all, me));
    } catch {
      if (gone) return;
      say.replaceChildren('The puzzles did not load. ', button('Try again', () => void start()));
    }
  }
  void start();

  return () => { gone = true; clearTimeout(timer); interaction.dispose(); stage.dispose(); root.remove(); };
}
