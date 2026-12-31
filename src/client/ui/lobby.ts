import type { Color, HistoryItem, LiveGame, Seek, ServerMsg, TimeControl } from '../../shared/protocol.ts';
import { replay } from '../../shared/rules.ts';
import { miniBoard } from '../board/board2d.ts';
import { net } from '../net.ts';
import { button, copy, fmtTc, h, icon, iconButton, keyed, reasonText, segmented, share, sheet, toast, toggle } from './dom.ts';
import { localGames } from './local-games.ts';
import { mountDemo } from './demo.ts';
import { openSettings } from './settings-sheet.ts';

const min = 60_000, tc = (m: number, s: number): TimeControl => ({ base: m * min, inc: s * 1000 });
const TILES = [tc(1, 0), tc(2, 1), tc(3, 0), tc(3, 2), tc(5, 0), tc(10, 0), tc(15, 10)];
const prefs = { rated: true };

/** Time, and whatever else the kind of game needs. */
function setup(kind: 'custom' | 'open' | 'private' | 'bot') {
  let minutes = 10, inc = kind === 'bot' ? 0 : 5, timed = kind !== 'bot', rated = kind === 'private' ? false : prefs.rated, color: Color | 'random' = 'random', level = 3;
  const range = (label: string, lo: number, hi: number, value: number, unit: string, set: (n: number) => void) => {
    const out = h('output', {}, `${value} ${unit}`);
    const input: HTMLInputElement = h('input', { type: 'range', min: lo, max: hi, value, oninput: () => { set(Number(input.value)); out.textContent = `${input.value} ${unit}`; } });
    return h('label', { class: 'range' }, h('span', {}, label), input, out);
  };
  const strength = h('p', { class: 'strength' }), showStrength = () => {
    import('../session/bot.ts').then(({ BOT_LEVELS }) => { const b = BOT_LEVELS[level - 1]; strength.textContent = b ? `${b.name}, ${b.strength}` : ''; }).catch(() => { /* the name is a nicety */ });
  };
  if (kind === 'bot') showStrength();
  const time = h('div', { class: 'time-fields', hidden: !timed }, range('Minutes each', 1, 60, minutes, 'min', (n) => { minutes = n; }), range('Added per move', 0, 60, inc, 's', (n) => { inc = n; }));
  const go = () => {
    const t = timed ? tc(minutes, inc) : tc(0, 0);
    if (kind === 'bot') { d.close(); location.hash = `#/bot?level=${level}&color=${color}&base=${t.base}&inc=${t.inc}`; return; }
    if (!net.online) return toast('You are offline. Try again in a moment.');
    net.send(kind === 'custom' ? { t: 'quick', tc: t, rated } : { t: 'seek', tc: t, rated, color, private: kind === 'private' });
    d.close();
  };
  const d: HTMLDialogElement = sheet({ custom: 'Custom time', open: 'Create an open game', private: 'Invite a friend', bot: 'Play the computer' }[kind], [
    kind === 'bot' && h('div', {}, range('Strength', 1, 8, level, 'of 8', (n) => { level = n; showStrength(); }), strength),
    toggle('Use clocks', timed, (v) => { timed = v; time.hidden = !v; }), time,
    kind !== 'custom' && segmented<Color | 'random'>('You play', [['w', 'White'], ['random', 'Random'], ['b', 'Black']], color, (v) => { color = v; }),
    kind !== 'bot' && toggle('Rated', rated, (v) => { rated = v; }),
    button({ custom: 'Find an opponent', open: 'Create game', private: 'Create link', bot: 'Start game' }[kind], go, 'hot wide'),
  ]);
}
function rename() {
  const input = h('input', { type: 'text', maxlength: 20, value: net.me?.name ?? '', 'aria-label': 'Your name', autocomplete: 'off', spellcheck: 'false' });
  const d: HTMLDialogElement = sheet('Your name', [h('form', { class: 'say', onsubmit: (e: Event) => {
    e.preventDefault();
    if (!net.online) return toast('You are offline. Try again in a moment.');
    if (input.value.trim()) net.send({ t: 'rename', name: input.value.trim() });
    d.close();
  } }, input, h('button', { class: 'btn hot', type: 'submit' }, 'Save'))]);
  input.select();
}

export function mountLobby(root: HTMLElement): () => void {
  root.classList.add('lobby');
  const me = h('button', { class: 'who-am-i', type: 'button', onclick: rename }), resume = h('div', { class: 'resume', hidden: true });
  const seeks = h('div', { class: 'rows' }), games = h('div', { class: 'boards' }), past = h('div', { class: 'rows' }), count = h('span', { class: 'count' });
  const demo = mountDemo();
  const waiting = h('div', { class: 'waiting', hidden: true, role: 'status' });
  const tile = (big: string, small: string, fn: () => void, cls = '') => h('button', { class: `tile ${cls}`, type: 'button', onclick: fn }, h('b', {}, big), h('span', {}, small));
  let pressed = 0;
  const quick = (t: TimeControl) => {
    if (Date.now() - pressed < 800) return; // the second half of a double tap
    pressed = Date.now();
    if (net.online) net.send({ t: 'quick', tc: t, rated: prefs.rated }); else toast('You are offline. Try again in a moment.');
  };
  const speed = (t: TimeControl) => (t.base < 3 * min ? 'Bullet' : t.base < 10 * min ? 'Blitz' : 'Rapid');
  const section = (title: string, box: HTMLElement, empty: string, extra?: HTMLElement) => h('section', {}, h('h2', {}, title, extra), box, h('p', { class: 'empty' }, empty));

  root.append(
    h('header', { class: 'mast' }, h('h1', {}, 'Dramatic Chess'), me, iconButton('gear', 'Settings', openSettings)),
    resume,
    demo.el,
    h('div', { class: 'play' },
        h('div', { class: 'play-head' }, h('h2', {}, 'Play now'), segmented('Game type', [['rated', 'Rated'], ['casual', 'Casual']], prefs.rated ? 'rated' : 'casual', (v) => { prefs.rated = v === 'rated'; })),
        h('div', { class: 'tiles' }, ...TILES.map((t) => tile(fmtTc(t), speed(t), () => quick(t))), tile('Custom', 'Your own time', () => setup('custom'), 'word'), tile('Untimed', 'No clock', () => quick(tc(0, 0)), 'word')),
        h('div', { class: 'ways' }, button('Invite a friend', () => setup('private'), 'hot', 'share'), button('Play the computer', () => setup('bot'), '', 'chip')),
        h('nav', { class: 'more-ways', 'aria-label': 'More' }, h('button', { class: 'link', type: 'button', onclick: () => setup('open') }, 'Create open game'), h('a', { class: 'link', href: '#/puzzles' }, 'Puzzles'), h('a', { class: 'link', href: '#/review' }, 'Analysis board'))),
    h('div', { class: 'lists' },
        section('Open games', seeks, 'Nobody is waiting. Create a game and be the first.', count),
        section('Watch live', games, 'No games are being played right now'),
        section('Your games', past, 'Games you finish are kept here to review')),
    waiting);

  const showMe = () => me.replaceChildren(h('span', {}, net.me?.name ?? 'Connecting'), h('b', {}, net.me ? String(net.me.rating) : ''), icon('edit'));
  const showResume = () => {
    if (resume.hidden === !net.activeGame && resume.dataset.id === net.activeGame) return;
    resume.hidden = !net.activeGame;
    resume.dataset.id = net.activeGame ?? '';
    if (net.activeGame) resume.replaceChildren(h('span', {}, 'You have a game in progress'), button('Resume', () => { location.hash = `#/game/${net.activeGame}`; }, 'hot'));
  };
  function showSeek() {
    const s = net.seek?.seek, priv = !!net.seek?.private;
    waiting.hidden = !s;
    if (!s) return;
    const url = `${location.origin}${location.pathname}#/join/${s.id}`, cancel = button('Cancel', () => net.send({ t: 'unseek', id: s.id }));
    waiting.replaceChildren(h('div', { class: 'text' }, h('strong', {}, priv ? 'Your invite is ready' : 'Looking for an opponent'), h('span', {}, `${fmtTc(s.tc)} ${s.rated ? 'rated' : 'casual'}${priv ? '. Keep this page open.' : ''}`), priv && h('code', {}, url)),
      h('div', { class: 'buttons' }, ...(priv ? [button('Copy link', () => void copy(url, 'Link'), 'hot', 'copy'), ...('share' in navigator ? [button('Share', () => void share(url), '', 'share')] : [])] : []), cancel));
  }
  const seekRow = (s: Seek) => h('button', { class: 'row', type: 'button', onclick: () => net.send({ t: 'join', id: s.id }, true) },
    h('b', { class: 'tc' }, fmtTc(s.tc)), h('span', { class: 'grow' }, s.by.name, h('small', {}, `${s.by.rating}`)), h('small', {}, `${s.rated ? 'Rated' : 'Casual'}${s.color === 'random' ? '' : `, you play ${s.color === 'w' ? 'Black' : 'White'}`}`), h('span', { class: 'go' }, 'Join'));
  const gameCard = (g: LiveGame) => h('a', { class: 'card', href: `#/game/${g.id}` }, miniBoard(g.fen), h('span', { class: 'names' },
    h('span', {}, g.black.name, h('small', {}, g.black.rating)), h('span', {}, g.white.name, h('small', {}, g.white.rating)), h('small', {}, `${fmtTc(g.tc)}, move ${Math.floor(g.ply / 2) + 1}`)));
  const pastRow = (g: HistoryItem) => {
    const mine: Color = g.white.id === net.me?.id || g.white.id === 'me' ? 'w' : 'b', opp = mine === 'w' ? g.black : g.white, r = g.result, d = r.ratingDelta?.[mine];
    const word = r.reason === 'aborted' ? 'Aborted' : !r.winner ? 'Draw' : r.winner === mine ? 'Won' : 'Lost';
    let fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
    try { fen = replay(g.moves).chess.fen(); } catch { /* show the start position */ }
    return h('a', { class: 'row past', href: `#/review/${g.id}` }, miniBoard(fen, mine), h('b', { class: `res ${word.toLowerCase()}` }, word),
      h('span', { class: 'grow' }, opp.name, h('small', {}, reasonText(r, mine))), h('small', {}, fmtTc(g.tc)), typeof d === 'number' && h('b', { class: d < 0 ? 'down' : 'up' }, `${d < 0 ? '−' : '+'}${Math.abs(d)}`));
  };
  const showPast = (items: HistoryItem[]) => {
    const all = [...items, ...localGames()].sort((a, b) => b.endedAt - a.endedAt).slice(0, 30);
    keyed(past, all, (g) => g.id, (g) => String(g.endedAt), pastRow);
  };
  const onMsg = (m: ServerMsg) => {
    if (m.t === 'welcome' || m.t === 'me') { showMe(); if (m.t === 'welcome') showResume(); }
    else if (m.t === 'lobby') {
      showResume();
      count.textContent = `${m.online} online`;
      keyed(seeks, m.seeks.filter((s) => s.by.id !== net.me?.id), (s) => s.id, (s) => JSON.stringify(s), seekRow);
      keyed(games, m.games.slice(0, 12), (g) => g.id, (g) => g.fen + g.watchers, gameCard);
    } else if (m.t === 'seeking' || m.t === 'unseeked') showSeek();
    else if (m.t === 'history') showPast(m.items);
    else if (m.t === 'error') toast(m.message);
  };
  showMe();
  showResume();
  showPast([]);
  const off = [net.on(onMsg), net.onReady(() => { showSeek(); net.send({ t: 'lobby', on: true }); net.send({ t: 'history' }); })];
  return () => { net.send({ t: 'lobby', on: false }); for (const f of off) f(); demo.dispose(); };
}
