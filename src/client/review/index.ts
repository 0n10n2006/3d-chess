import './review.css';
import type { Color, MoveEvent, MoveInput } from '../../shared/protocol.ts';
import { applyMove, replay } from '../../shared/rules.ts';
import { Interaction } from '../board/interaction.ts';
import { EngineError, fromUci, isAbort, uci } from '../engine.ts';
import type { ReviewGame } from '../session/types.ts';
import { button, copy, h, iconButton, reasonText, sheet } from '../ui/dom.ts';
import { analyse, evaluate, judge, LABELS, playerAccuracy, scoreText, winPct, type Eval, type Judged, type Label } from './analysis.ts';
import { MarkedStage, other } from './board.ts';
import { importText, toPgn, type Pasted } from './notation.ts';
export { mountPuzzles } from './puzzles.ts';

const GLYPH: Record<Label, string> = { best: '', excellent: '', good: '', inaccuracy: '?!', mistake: '?', blunder: '??' };
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

export function mountReview(el: HTMLElement, first: ReviewGame): () => void {
  let game!: Pasted, main: MoveEvent[] = [], side: { at: number; events: MoveEvent[] } | null = null;
  /** The line on screen: the game, or the game up to `side.at` followed by the user's own moves. */
  let inSide = false, cursor = 0, own = false, startFen = '', orientation: Color = 'w', engineOn = true, engineError = '';
  let evals: (Eval | undefined)[] = [], judged: (Judged | undefined)[] = [];
  let run: AbortController | null = null, live: AbortController | null = null, timer = 0;
  const cache = new Map<string, Eval>(); // by moves played, for the engine panel

  const stage = new MarkedStage();
  const barFill = h('div', {}), barText = h('span', {}), bar = h('div', { class: 'rv-bar', role: 'img' }, barFill, barText);
  const title = h('p', { class: 'rv-title' }), score = h('b', { class: 'rv-score' }), pv = h('span', { class: 'rv-pv' }), verdict = h('p', { class: 'rv-verdict', 'aria-live': 'polite' });
  const engineBtn = h('button', { class: 'link', type: 'button', onclick: () => { engineOn = !engineOn; engineError = ''; look(); } });
  const graph = h('div', { class: 'rv-graph', role: 'slider', tabindex: 0, 'aria-label': 'Position in the game', 'aria-valuemin': 0 });
  const list = h('div', { class: 'rv-moves', 'aria-label': 'Moves' });
  const progress = h('progress', { 'aria-label': 'Analysis progress' }), summary = h('div', { class: 'rv-summary' });
  const nav = {
    first: iconButton('first', 'First position', () => go(0)), prev: iconButton('prev', 'Previous move', () => go(cursor - 1)),
    next: iconButton('next', 'Next move', () => go(cursor + 1)), last: iconButton('last', 'Last position', () => go(path().length)),
  };
  const controls = h('div', { class: 'rv-nav' }, nav.first, nav.prev, nav.next, nav.last, iconButton('flip', 'Flip board', () => { orientation = other(orientation); orient(); renderEval(); }));
  const root = h('div', { class: 'rv' },
    h('div', { class: 'rv-board' }, bar, h('div', { class: 'rv-stage' }, stage.el)),
    h('div', { class: 'rv-side' }, controls,
      h('section', { class: 'rv-info', 'aria-label': 'Engine' }, h('div', { class: 'rv-line' }, score, pv, engineBtn), verdict),
      graph, title, list, summary,
      h('div', { class: 'rv-tools' }, button('Paste a game', openImport), button('Copy PGN', () => void copy(toPgn({ ...game, moves: path(), ...(inSide && { result: undefined, score: undefined }) }), 'PGN')), button('Copy FEN', () => void copy(fenAt(cursor), 'FEN')))));
  el.append(root);

  const interaction = new Interaction(stage, { move: play, premoves: () => {}, illegal: () => stage.sound('illegal') });

  // --- the line being looked at ---
  const path = () => (inSide && side ? [...main.slice(0, side.at), ...side.events] : main);
  const fenAt = (n: number) => path()[n - 1]?.fen ?? startFen;
  const inputs = (n: number): MoveInput[] => path().slice(0, n).map(({ from, to, promotion }) => ({ from, to, ...(promotion && { promotion }) }));
  const key = () => inputs(cursor).map(uci).join(' ');

  function load(g: Pasted) {
    stopRun();
    let start: string, events: MoveEvent[];
    try { events = replay(g.moves, g.startFen).events; start = replay([], g.startFen).chess.fen(); } catch { g = { ...g, moves: [], startFen: undefined }; events = []; start = replay([]).chess.fen(); }
    game = g; main = events; startFen = start;
    own = !events.length;
    side = null; inSide = false; cursor = 0;
    evals = []; judged = []; cache.clear();
    stage.setPosition(startFen);
    orientation = 'w';
    orient();
    render();
  }
  function orient() { stage.setOrientation(orientation); interaction.setOrientation(orientation); }
  /** Moves to a ply of the current line, or of the line given. */
  function go(ply: number, toSide = inSide) {
    const wasFen = fenAt(cursor), jumped = toSide !== inSide;
    inSide = toSide && !!side;
    const was = cursor;
    cursor = Math.max(0, Math.min(path().length, ply));
    if (!jumped && cursor === was) return;
    if (!jumped && cursor === was + 1) stage.playMove(path()[was]!);
    else if (fenAt(cursor) !== wasFen) stage.setPosition(fenAt(cursor));
    render();
  }
  function play(m: MoveInput) {
    const { chess } = replay(inputs(cursor), game.startFen), ev = applyMove(chess, m);
    if (!ev) return;
    const next = path()[cursor];
    if (next && uci(next) === uci(ev)) return go(cursor + 1);
    if (own && !inSide && cursor === main.length) { stopRun(); main.push(ev); evals = []; judged = []; }
    else if (inSide && side && cursor >= side.at) side.events = [...side.events.slice(0, cursor - side.at), ev];
    else { side = { at: cursor, events: [ev] }; inSide = true; }
    cursor++;
    stage.playMove(ev);
    render();
  }

  // --- drawing ---
  function render() {
    const line = path(), last = line[cursor - 1], r = game.result;
    const { chess } = replay(inputs(cursor), game.startFen);
    interaction.update({ chess, me: chess.turn(), premove: false, premoves: [], last: last && { from: last.from, to: last.to } });
    nav.first.disabled = nav.prev.disabled = !cursor;
    nav.next.disabled = nav.last.disabled = cursor === line.length;
    const name = (p: ReviewGame['white']) => (p.rating ? `${p.name} (${p.rating})` : p.name);
    title.textContent = own && !main.length ? 'Move the pieces to explore, or paste a game' : `${name(game.white)} against ${name(game.black)}${r ? `. ${r.winner ? `${r.winner === 'w' ? 'White' : 'Black'} won ${reasonText(r)}` : r.reason === 'aborted' ? 'Aborted' : `Draw, ${reasonText(r)}`}` : game.score ? `. ${game.score}` : ''}`;
    renderMoves();
    renderGraph();
    renderSummary();
    look();
  }
  const number = (ev: MoveEvent, force: boolean) => { const n = Number(ev.fen.split(' ')[5]) - (ev.color === 'b' ? 1 : 0); return ev.color === 'w' ? `${n}.` : force ? `${n}…` : ''; };
  function moveButton(ev: MoveEvent, ply: number, inSideLine: boolean, force: boolean) {
    const j = inSideLine ? undefined : judged[ply - 1], n = number(ev, force), here = ply === cursor && inSide === inSideLine;
    return h('span', { class: 'mv' }, n && h('span', { class: 'num' }, n),
      h('button', { type: 'button', class: j ? `j-${j.label}` : '', 'aria-current': here ? 'step' : null, 'aria-label': `${n || '…'} ${ev.san}${j ? `, ${j.label}` : ''}`, onclick: () => go(ply, inSideLine) }, ev.san, j && GLYPH[j.label] && h('i', {}, GLYPH[j.label])));
  }
  function renderMoves() {
    const out: HTMLElement[] = [];
    const branch = () => side && h('div', { class: 'rv-var' }, ...side.events.map((ev, i) => moveButton(ev, side!.at + i + 1, true, !i)), iconButton('close', 'Remove this variation', () => { const at = side!.at; go(Math.min(cursor, at), false); side = null; render(); }));
    // The variation sits after the game move it replaces.
    main.forEach((ev, i) => {
      out.push(moveButton(ev, i + 1, false, !i || (!!side && side.at === i - 1)));
      if (side?.at === i) out.push(branch()!);
    });
    if (side && side.at >= main.length) out.push(branch()!);
    list.replaceChildren(...out);
    list.hidden = !out.length;
    const cur = list.querySelector<HTMLElement>('[aria-current]');
    if (cur) { const a = cur.getBoundingClientRect(), b = list.getBoundingClientRect(); if (a.top < b.top || a.bottom > b.bottom) list.scrollBy(0, a.top - b.top - b.height / 2); } else list.scrollTop = 0;
  }
  function renderGraph() {
    const n = main.length, known = evals.filter(Boolean).length, H = 80; // slips are marked in the strip under the curve
    graph.hidden = !run && known < 2;
    if (graph.hidden) return;
    const s = svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }), x = (i: number) => ((i / Math.max(1, n)) * 100).toFixed(2);
    const pts = evals.flatMap((e, i) => (e ? [`${x(i)},${(H * (1 - winPct(e.cp) / 100)).toFixed(1)}`] : []));
    if (pts.length) s.append(svg('path', { class: 'white', d: `M0,${H} L${pts.join(' L')} L${x(known - 1)},${H} Z` }));
    s.append(svg('path', { class: 'mid', d: `M0,${H / 2} H100` }));
    judged.forEach((j, i) => { if (j?.label === 'blunder' || j?.label === 'mistake') s.append(svg('path', { class: `tick j-${j.label}`, d: `M${x(i + 1)},${H + 4} V100` })); });
    const at = inSide && side ? Math.min(cursor, side.at) : cursor;
    s.append(svg('path', { class: 'at', d: `M${x(at)},0 V100` }));
    graph.replaceChildren(s);
    graph.setAttribute('aria-valuemax', String(n));
    graph.setAttribute('aria-valuenow', String(at));
    graph.setAttribute('aria-valuetext', at ? `Move ${Math.ceil(at / 2)}, ${main[at - 1]!.san}${evals[at] ? `, ${scoreText(evals[at])}` : ''}` : 'Start');
  }
  function renderSummary() {
    if (run) {
      progress.max = main.length + 1;
      progress.value = evals.filter(Boolean).length;
      if (!progress.isConnected) summary.replaceChildren(h('div', { class: 'rv-run' }, h('span', {}, 'Analysing the game'), progress, button('Cancel', () => { stopRun(); render(); })));
      return;
    }
    const done = main.length > 0 && evals.filter(Boolean).length === main.length + 1;
    if (!done) return summary.replaceChildren(...(main.length ? [button(judged.length ? 'Analyse again' : 'Analyse whole game', () => void analyseAll(), 'hot wide', 'review')] : []));
    const count = (c: Color, l: Label) => judged.filter((j, i) => j?.label === l && main[i]!.color === c).length, pct = (c: Color) => { const a = playerAccuracy(main, judged, c); return a === null ? '–' : `${a.toFixed(1)}%`; };
    summary.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, h('td', {}), h('th', { scope: 'col' }, 'White'), h('th', { scope: 'col' }, 'Black'))),
      h('tbody', {}, h('tr', { class: 'acc' }, h('th', { scope: 'row' }, 'Accuracy'), h('td', {}, pct('w')), h('td', {}, pct('b'))),
        ...LABELS.map((l) => h('tr', { class: `j-${l}` }, h('th', { scope: 'row' }, l[0]!.toUpperCase() + l.slice(1)), h('td', {}, count('w', l)), h('td', {}, count('b', l)))))));
  }
  function renderEval() {
    const e = engineOn ? (cache.get(key()) ?? (inSide ? undefined : evals[cursor])) : undefined, pct = e ? winPct(e.cp) : 50;
    barFill.style.transform = `scaleY(${(orientation === 'w' ? pct : 100 - pct) / 100})`;
    bar.classList.toggle('flip', orientation === 'b');
    bar.classList.toggle('off', !engineOn);
    barText.textContent = e ? scoreText(e) : '';
    bar.setAttribute('aria-label', e ? `Evaluation ${scoreText(e)}` : 'No evaluation');
    score.textContent = engineError ? '' : e ? scoreText(e) : engineOn ? '…' : '';
    engineBtn.textContent = engineError ? 'Try again' : engineOn ? 'Hide engine' : 'Show engine';
    if (engineError) pv.textContent = engineError;
    else if (!engineOn) pv.textContent = 'Engine hidden';
    else if (!e) pv.textContent = 'Thinking';
    else if (e.over) pv.textContent = e.over;
    else {
      const { chess } = replay(inputs(cursor), game.startFen), words: string[] = [];
      for (const s of e.pv.slice(0, 8)) { const ev = applyMove(chess, fromUci(s)); if (!ev) break; words.push(`${number(ev, !words.length)}${number(ev, !words.length) && ' '}${ev.san}`); }
      pv.textContent = words.join(' ');
    }
    stage.annotate(e?.pv[0] ? fromUci(e.pv[0]) : null);
    const j = !inSide && cursor ? judged[cursor - 1] : undefined, before = evals[cursor - 1];
    let text = '';
    if (j) {
      text = `${main[cursor - 1]!.san} is ${j.label === 'best' ? 'the best move' : j.label === 'good' ? 'a good move' : j.label === 'excellent' ? 'an excellent move' : j.label === 'inaccuracy' ? 'an inaccuracy' : `a ${j.label}`}`;
      if (j.loss >= 5 && before?.pv[0]) { const alt = applyMove(replay(inputs(cursor - 1), game.startFen).chess, fromUci(before.pv[0])); if (alt) text += `. ${alt.san} was better.`; }
    }
    verdict.className = `rv-verdict ${j ? `j-${j.label}` : ''}`;
    if (verdict.textContent !== text) verdict.textContent = text;
  }

  // --- engine ---
  /** Shows what is known about this position at once, then looks deeper. */
  function look() {
    live?.abort();
    live = null;
    clearTimeout(timer);
    renderEval();
    if (!engineOn || engineError) return;
    const k = key(), known = cache.get(k) ?? (inSide ? undefined : evals[cursor]);
    // While the whole game is being analysed only unknown positions are worth interrupting for.
    if (known && (run || known.over || known.depth >= 18)) return;
    const mine = (live = new AbortController()), moves = inputs(cursor), fen = game.startFen;
    timer = window.setTimeout(async () => {
      let shown = 0;
      const keep = (e: Eval) => { if (e.depth >= (known?.depth ?? 0)) cache.set(k, e); };
      try {
        keep(await evaluate(fen, moves, { movetime: run ? 500 : 5000, depth: 22, signal: mine.signal, onInfo: (e) => { if (mine.signal.aborted || e.depth < 8 || Date.now() - shown < 150) return; shown = Date.now(); keep(e); renderEval(); } }));
        if (!mine.signal.aborted) renderEval();
      } catch (e) { if (!isAbort(e) && !mine.signal.aborted) failed(e); }
    }, 160);
  }
  function failed(e: unknown) {
    if (!(e instanceof EngineError)) console.error(e);
    engineError = e instanceof EngineError ? e.message : 'The analysis ran into a problem.';
    stopRun();
    renderSummary();
    renderEval();
  }
  function stopRun() { run?.abort(); run = null; }
  async function analyseAll() {
    stopRun();
    live?.abort();
    const mine = (run = new AbortController());
    evals = []; judged = [];
    engineError = '';
    engineOn = true;
    render();
    try {
      await analyse(game.startFen, main.map(({ from, to, promotion }) => ({ from, to, ...(promotion && { promotion }) })), mine.signal, (ply, e) => {
        if (mine.signal.aborted) return;
        evals[ply] = e;
        if (ply) judged[ply - 1] = judge(evals[ply - 1]!, e, main[ply - 1]!);
        renderGraph();
        renderSummary();
        if (ply && !inSide && ply === cursor) renderEval();
      });
      if (run === mine) { run = null; render(); }
    } catch (e) { if (!isAbort(e) && !mine.signal.aborted) failed(e); }
  }

  // --- import ---
  function openImport() {
    const text = h('textarea', { class: 'rv-paste', rows: 8, 'aria-label': 'PGN or FEN', placeholder: '1. e4 e5 2. Nf3 …', spellcheck: 'false', autocapitalize: 'off' }), error = h('p', { class: 'rv-error', role: 'alert' });
    const d: HTMLDialogElement = sheet('Paste a game', [h('p', {}, 'Paste a game in PGN, or a position in FEN'), text, error, button('Open', () => {
      let g: Pasted;
      try { g = importText(text.value); } catch (e) { error.textContent = (e as Error).message; text.focus(); return; }
      d.close();
      load(g);
    }, 'hot wide')]);
    text.focus();
  }

  // --- moving through the game ---
  const ac = new AbortController(), o = { signal: ac.signal };
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest?.('input, textarea, dialog')) return;
    const to = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: path().length }[e.key];
    if (to !== undefined) { e.preventDefault(); go(to); }
  }, o);
  const seek = (e: PointerEvent) => { const b = graph.getBoundingClientRect(); go(Math.round(((e.clientX - b.left) / b.width) * main.length), false); };
  graph.addEventListener('pointerdown', (e) => { graph.setPointerCapture(e.pointerId); seek(e); }, o);
  graph.addEventListener('pointermove', (e) => { if (graph.hasPointerCapture(e.pointerId)) seek(e); }, o);
  // The board itself is for moving pieces, so swipes are read on the controls and the engine line.
  for (const zone of [controls, root.querySelector<HTMLElement>('.rv-info')!]) {
    let x = 0, y = 0;
    zone.addEventListener('touchstart', (e) => { x = e.touches[0]!.clientX; y = e.touches[0]!.clientY; }, { ...o, passive: true });
    zone.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0]!.clientX - x, dy = e.changedTouches[0]!.clientY - y;
      if (Math.abs(dx) < 40 || Math.abs(dx) < 2 * Math.abs(dy)) return;
      if (e.cancelable) e.preventDefault(); // not also a tap on the button underneath
      go(cursor + (dx < 0 ? 1 : -1));
    }, { ...o, passive: false });
  }
  load(first);

  return () => {
    ac.abort();
    clearTimeout(timer);
    stopRun();
    live?.abort();
    interaction.dispose();
    stage.dispose();
    root.remove();
  };
}
