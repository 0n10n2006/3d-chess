import './styles.css';
import type { ServerMsg } from '../shared/protocol.ts';
import { net } from './net.ts';
import { OnlineSession } from './session/online.ts';
import type { ReviewGame } from './session/types.ts';
import { button, h, iconButton } from './ui/dom.ts';
import { mountGame, type GameHooks } from './ui/game.ts';
import { mountLobby } from './ui/lobby.ts';
import { localGames, saveLocalGame } from './ui/local-games.ts';

type Dispose = () => void;
const app = document.querySelector<HTMLElement>('#app')!;
const go = (hash: string) => { location.hash = hash; };
/** The game being handed to the review screen, so it opens without another round trip. */
let handoff: ReviewGame | null = null;
const hooks: GameHooks = {
  goto: (id) => location.replace(`#/game/${id}`),
  review: (g) => { handoff = g; go(`#/review/${g.id ?? ''}`); },
};

function message(root: HTMLElement, text: string) {
  const back = button('Back to lobby', () => go('#/'), 'hot');
  root.replaceChildren(h('div', { class: 'missing' }, h('p', { role: 'alert' }, text), net.activeGame ? button('Resume your game', () => go(`#/game/${net.activeGame}`)) : '', back));
  back.focus({ preventScroll: true });
}
/** A page with a title bar, for screens other people write. */
function page(root: HTMLElement, title: string) {
  const body = h('div', { class: 'page-body' });
  root.classList.add('page');
  root.append(h('header', { class: 'top' }, iconButton('back', 'Back to lobby', () => go('#/')), h('h1', {}, title)), body);
  return body;
}

/** Only a tap takes the seat: messaging apps open links by themselves for previews, and would join in the friend's place. */
function join(root: HTMLElement, id: string): Dispose {
  let wanted = false;
  const ask = () => { if (wanted) net.send({ t: 'join', id }); };
  root.append(h('div', { class: 'missing' }, h('p', {}, 'You are invited to a game of chess'), button('Join game', () => {
    wanted = true;
    root.replaceChildren(h('div', { class: 'missing', role: 'status' }, h('p', {}, 'Joining the game')));
    ask();
  }, 'hot')));
  const off = [net.on((m) => { if (m.t === 'error' && m.code !== 'client' && wanted) { wanted = false; message(root, m.message); } }), net.onReady(ask)];
  return () => off.forEach((f) => f());
}

/** Our own finished games come from history; any other id is asked for directly. */
function findGame(id: string, found: (g: ReviewGame | null) => void): Dispose {
  const kept = handoff?.id === id ? handoff : localGames().find((g) => g.id === id);
  if (kept) { found(kept); return () => {}; }
  const finish = (g: ReviewGame | null) => { stop(); found(g); };
  const off = [
    net.on((m: ServerMsg) => {
      if (m.t === 'history') { const g = m.items.find((x) => x.id === id); if (g) finish(g); else net.send({ t: 'open', gameId: id }); }
      else if (m.t === 'game' && m.game.id === id) {
        const { white, black, result, ...rest } = m.game;
        net.send({ t: 'leave', gameId: id });
        finish(white && black && result ? { ...rest, white, black, result } : null);
      } else if (m.t === 'error') finish(null);
    }),
    net.onReady(() => net.send({ t: 'history' })),
  ];
  const stop = () => off.forEach((f) => f());
  return stop;
}

// Lazy pages end in .catch, never .then(ok, fail): Vite's wrapper skips the second form when a stylesheet is what failed.
function review(root: HTMLElement, id: string): Dispose {
  const body = page(root, id ? 'Review' : 'Analysis board'), nobody = (name: string) => ({ id: '', name, rating: 0 });
  let gone = false, inner: Dispose | undefined;
  const open = (g: ReviewGame | null) => {
    if (gone) return;
    if (!g) return message(root, 'That game is still being played, or does not exist');
    import('./review/index.ts').then((m) => { if (!gone) inner = m.mountReview(body, g); }).catch((e) => { console.error(e); if (!gone) message(root, 'The review page did not load. Check your connection.'); });
  };
  const stop = id ? findGame(id, open) : (open({ white: nobody('White'), black: nobody('Black'), moves: [] }), () => {});
  return () => { gone = true; stop(); inner?.(); };
}
function puzzles(root: HTMLElement): Dispose {
  const body = page(root, 'Puzzles');
  let gone = false, inner: Dispose | undefined;
  import('./review/index.ts').then((m) => { if (!gone) inner = m.mountPuzzles(body); }).catch((e) => { console.error(e); if (!gone) message(root, 'Puzzles did not load. Check your connection.'); });
  return () => { gone = true; inner?.(); };
}
function bot(root: HTMLElement, q: URLSearchParams): Dispose {
  const color = q.get('color'), num = (k: string, d: number) => { const n = Number(q.get(k) ?? d); return Number.isFinite(n) && n >= 0 ? n : d; };
  let gone = false, inner: Dispose | undefined;
  import('./session/bot.ts').then(({ createBotSession }) => {
    if (gone) return;
    const session = createBotSession({
      level: num('level', 3), color: color === 'w' || color === 'b' ? color : 'random',
      tc: { base: num('base', 0), inc: num('inc', 0) }, me: net.me ?? { id: 'me', name: 'You', rating: 1200 },
    });
    inner = mountGame(root, session, {
      ...hooks,
      finished: (g) => { if (g.white && g.black && g.result && g.moves.length) saveLocalGame({ id: g.id, white: g.white, black: g.black, tc: g.tc, rated: false, result: g.result, endedAt: Date.now(), moves: g.moves }); },
    });
  }).catch((e) => { console.error(e); if (!gone) message(root, 'The computer opponent did not load. Check your connection.'); });
  return () => { gone = true; inner?.(); };
}

let dispose: Dispose | undefined;
function route() {
  dispose?.();
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?'), [name = '', rest = ''] = path!.split('/');
  const id = /^[\w-]*/.exec(rest)![0]; // apps often add the full stop that followed a link
  const root = h('main', {});
  app.replaceChildren(root);
  scrollTo(0, 0);
  dispose = name === 'game' && id ? mountGame(root, new OnlineSession(id), hooks)
    : name === 'join' && id ? join(root, id)
    : name === 'bot' ? bot(root, new URLSearchParams(query))
    : name === 'review' ? review(root, id)
    : name === 'puzzles' ? puzzles(root)
    : mountLobby(root);
}
addEventListener('hashchange', route);

// Being paired takes you to the board from anywhere. An invite link is replaced, so Back does not rejoin.
// So does opening the site while a game waits: a phone may have closed the page in the meantime.
let greeted = false;
net.on((m) => {
  if (m.t === 'welcome' && !greeted) { greeted = true; if (m.activeGame && ['', '#', '#/', `#/join/${m.activeGame}`].includes(location.hash)) location.replace(`#/game/${m.activeGame}`); }
  if (m.t === 'start') { if (location.hash.startsWith('#/join')) location.replace(`#/game/${m.gameId}`); else go(`#/game/${m.gameId}`); }
});
const offline = h('div', { class: 'offline', role: 'status', hidden: true }, 'Connection lost. Reconnecting');
document.body.append(offline);
let bannerTimer = 0;
const status = (on: boolean) => { clearTimeout(bannerTimer); if (on) offline.hidden = true; else bannerTimer = window.setTimeout(() => { offline.textContent = net.me ? 'Connection lost. Reconnecting' : 'Connecting'; offline.hidden = false; }, 700); };
net.onStatus(status);
status(false); // stays hidden if the first connection is quick
// A tab left open across a deploy asks for files that no longer exist: load the new version instead, but never in a loop.
// Without a connection a reload would replace the game with the browser's error page, so then the page copes by itself.
addEventListener('vite:preloadError', () => {
  fetch('/healthz', { cache: 'no-store' }).then((r) => {
    if (!r.ok || sessionStorage.getItem('chess.retry')) return;
    sessionStorage.setItem('chess.retry', '1');
    location.reload();
  }).catch(() => {}); // offline, or no storage to count reloads in
});
setTimeout(() => { try { sessionStorage.removeItem('chess.retry'); } catch { /* nothing was stored */ } }, 20_000);
net.start();
route();
