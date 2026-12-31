import type { Chess } from 'chess.js';
import type { Color, GameSnapshot, MoveEvent, PieceSymbol, Player } from '../../shared/protocol.ts';
import { applyMove, replay } from '../../shared/rules.ts';
import { pieceSvg } from '../board/board2d.ts';
import { Interaction } from '../board/interaction.ts';
import type { GameSession, ReviewGame } from '../session/types.ts';
import { onSettings, settings, updateSettings } from '../settings.ts';
import { button, copy, fmtClock, fmtTc, h, icon, iconButton, reasonText, share, sheet, toast } from './dom.ts';
import { openSettings } from './settings-sheet.ts';
import { Stage } from './stage.ts';

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAMES: Record<PieceSymbol, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export function describe(ev: MoveEvent): string {
  const side = ev.color === 'w' ? 'White' : 'Black';
  let s = ev.castle ? `${side} castles ${ev.castle.side === 'k' ? 'kingside' : 'queenside'}` : `${side} ${NAMES[ev.piece]} ${ev.from} to ${ev.to}`;
  if (ev.captured) s += `, takes ${NAMES[ev.captured.piece]}${ev.captured.enPassant ? ' en passant' : ''}`;
  if (ev.promotion) s += `, becomes a ${NAMES[ev.promotion]}`;
  return s + (ev.mate ? '. Checkmate.' : ev.check ? '. Check.' : '.');
}

export interface GameHooks {
  goto(gameId: string): void;
  review(g: ReviewGame): void;
  finished?(g: GameSnapshot): void;
}

export function mountGame(root: HTMLElement, session: GameSession, hooks: GameHooks): () => void {
  let g: GameSnapshot | null = null, chess: Chess | null = null, events: MoveEvent[] = [];
  let viewPly: number | null = null; // null follows the game
  let orientation: Color = 'w', flipped = false, confirming = false, panel = false, unread = 0, seenChat = -1, finale = 0, lastTick = 0;
  const stage = new Stage();

  // --- fixed parts ---
  const bar = (cls: string) => {
    const dot = h('span', { class: 'dot' }), name = h('span', { class: 'name' }), rating = h('span', { class: 'rating' });
    const taken = h('span', { class: 'taken-row' }), clock = h('time', { class: 'clock', role: 'timer' });
    return { el: h('div', { class: `player ${cls}` }, dot, h('div', { class: 'who' }, h('div', { class: 'id' }, name, rating), taken), clock), dot, name, rating, taken, clock };
  };
  const top = bar('opp'), bottom = bar('me');
  const meta = h('span', { class: 'meta' }), live = h('div', { class: 'sr', 'aria-live': 'polite' }), typed = h('div', { class: 'typed', hidden: true });
  const list = h('ol', { class: 'moves', 'aria-label': 'Moves' }), notice = h('div', { class: 'notice', role: 'status', hidden: true });
  const toLive = button('Back to live', () => browse(null), 'live-btn');
  const nav = {
    first: iconButton('first', 'First position', () => browse(0)), prev: iconButton('prev', 'Previous move', () => step(-1)),
    next: iconButton('next', 'Next move', () => step(1)), last: iconButton('last', 'Latest position', () => browse(null)),
  };
  const record = h('div', { class: 'record' }, nav.first, nav.prev, list, nav.next, nav.last);
  const acts = h('div', { class: 'acts' });
  const badge = h('span', { class: 'badge', hidden: true });

  // --- chat ---
  const lines = h('ul', { class: 'lines' }), say = h('input', { type: 'text', maxlength: 200, placeholder: 'Say something', 'aria-label': 'Message', autocomplete: 'off', enterkeyhint: 'send' });
  const form = h('form', { class: 'say', onsubmit: (e: Event) => { e.preventDefault(); if (!say.value.trim() || session.chat(say.value.trim())) say.value = ''; } }, say, h('button', { class: 'btn', type: 'submit' }, 'Send'));
  const muteBtn = h('button', { class: 'link', type: 'button', onclick: () => updateSettings({ chat: !settings.chat }) });
  const chat = h('section', { class: 'chat', 'aria-label': 'Chat' }, lines, form, muteBtn), chatSlot = h('div', { class: 'chat-slot' }, chat);
  let chatOpen = false;
  const openChat = () => {
    chatOpen = true;
    unread = 0;
    sheet('Chat', [chat], () => { chatOpen = false; chatSlot.append(chat); renderActs(); });
    lines.scrollTop = lines.scrollHeight;
    renderActs();
  };

  root.classList.add('game');
  root.append(
    h('header', { class: 'top' }, iconButton('back', 'Back to lobby', () => { location.hash = '#/'; }), meta, iconButton('gear', 'Settings', openSettings)),
    h('div', { class: 'board-area' }, stage.el, toLive, typed), top.el, bottom.el, record, notice, chatSlot, acts, live);

  const interaction = new Interaction(stage, {
    move: (m) => session.move(m),
    premoves: (l) => session.setPremoves(l),
    illegal: () => stage.sound('illegal'),
    typing: (t) => { typed.hidden = !t; typed.textContent = t && `${t} ⏎`; },
  });

  // --- position ---
  const shown = () => viewPly ?? events.length;
  const fenAt = (ply: number) => events[ply - 1]?.fen ?? START;
  function refreshBoard() {
    if (!g || !chess) return;
    const ply = shown(), ev = events[ply - 1], browsing = viewPly !== null;
    const position = browsing ? replay(g.moves.slice(0, ply)).chess : chess;
    interaction.update({
      chess: position, me: browsing || g.result ? null : g.you, premove: !browsing && !g.result,
      premoves: browsing ? [] : g.premoves, last: ev && { from: ev.from, to: ev.to },
    });
  }
  function browse(ply: number | null) {
    if (!g) return;
    const was = shown();
    viewPly = ply === null || ply >= events.length ? null : Math.max(0, ply);
    const now = shown();
    if (now === was + 1) stage.playMove(events[was]!);
    else if (now !== was) stage.setPosition(fenAt(now));
    render();
  }
  const step = (d: number) => browse(shown() + d);

  // --- rendering ---
  const side = (c: Color): Player | null => (g ? (c === 'w' ? g.white : g.black) : null);
  function renderBars() {
    if (!g) return;
    const board = new Map<Color, PieceSymbol[]>([['w', []], ['b', []]]);
    let diff = 0;
    for (const ev of events.slice(0, shown())) if (ev.captured) board.get(ev.color)!.push(ev.captured.piece);
    for (const ch of fenAt(shown()).split(' ')[0]!) { const v = VALUE[ch.toLowerCase() as PieceSymbol]; if (v) diff += ch === ch.toLowerCase() ? -v : v; }
    for (const [b, c] of [[top, other(orientation)], [bottom, orientation]] as const) {
      const p = side(c), on = session.kind === 'bot' || g.online[c], lead = c === 'w' ? diff : -diff;
      b.name.textContent = p?.name ?? 'Waiting for a player';
      b.rating.textContent = p ? String(p.rating) : '';
      b.dot.className = `dot ${on ? 'on' : ''}`;
      b.dot.title = on ? 'Online' : 'Offline';
      b.dot.setAttribute('aria-label', b.dot.title);
      b.dot.setAttribute('role', 'img');
      const won = board.get(c)!.sort((x, y) => VALUE[x] - VALUE[y]);
      b.taken.replaceChildren(...won.map((t) => pieceSvg(t, other(c))), ...(lead > 0 ? [h('b', {}, `+${lead}`)] : []),
        ...(!on && !g.result && p ? [h('em', {}, c === g.you ? 'Reconnecting' : 'Disconnected')] : []));
      b.clock.hidden = !g.tc.base;
      b.el.classList.toggle('turn', !g.result && chess?.turn() === c);
    }
    tick();
  }
  function tick() {
    if (!g?.tc.base) return;
    const now = session.now();
    for (const [b, c] of [[top, other(orientation)], [bottom, orientation]] as const) {
      const run = g.clock.running === c, ms = Math.max(0, g.clock[c] - (run ? Math.max(0, now - g.clock.at) : 0)), text = fmtClock(ms);
      if (b.clock.textContent !== text) {
        // The display face has no fixed-width figures, so each one gets its own slot and the clock never shifts.
        if (b.clock.childElementCount !== text.length) b.clock.replaceChildren(...[...text].map(() => h('span')));
        [...text].forEach((ch, i) => { const s = b.clock.children[i]!; if (s.textContent !== ch) { s.textContent = ch; s.className = /\d/.test(ch) ? '' : 'sep'; } });
        b.clock.setAttribute('aria-label', text);
      }
      b.clock.classList.toggle('run', run);
      b.clock.classList.toggle('low', ms < 10_000 && !g.result);
      const sec = Math.ceil(ms / 1000);
      if (run && c === g.you && ms < 10_000 && ms > 0 && sec !== lastTick) { lastTick = sec; stage.sound('tick', 0.5); }
    }
  }
  function renderMoves() {
    const now = shown();
    if (list.dataset.n !== String(events.length) || list.dataset.last !== events.at(-1)?.fen) {
      list.dataset.n = String(events.length);
      list.dataset.last = events.at(-1)?.fen;
      const rows: HTMLElement[] = [];
      for (let i = 0; i < events.length; i += 2) rows.push(h('li', {}, h('span', { class: 'num' }, `${i / 2 + 1}.`), ...[i, i + 1].filter((k) => events[k]).map((k) =>
        h('button', { type: 'button', 'data-ply': k + 1, 'aria-label': describe(events[k]!), onclick: () => browse(k + 1) }, events[k]!.san))));
      list.replaceChildren(...rows);
    }
    list.classList.toggle('none', !events.length);
    list.dataset.empty = g?.result ? 'No moves were played' : g?.you && chess?.turn() === g.you ? 'Your move' : `${chess?.turn() === 'w' ? 'White' : 'Black'} to move`;
    for (const b of list.querySelectorAll('button')) {
      const cur = Number(b.dataset.ply) === now;
      if (cur) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      if (cur) { // scroll the list only, never the page
        const r = b.getBoundingClientRect(), l = list.getBoundingClientRect();
        list.scrollBy(r.left - l.left - l.width / 2 + r.width / 2, r.top - l.top - l.height / 2 + r.height / 2);
      }
    }
    nav.first.disabled = nav.prev.disabled = now === 0;
    nav.next.disabled = nav.last.disabled = viewPly === null;
    toLive.hidden = viewPly === null || !!g?.result;
  }
  const act = (ic: Parameters<typeof icon>[0], label: string, fn: () => void, cls = '') =>
    h('button', { class: `act ${cls}`, type: 'button', onclick: fn }, icon(ic), h('span', {}, label));
  function flip() { flipped = !flipped; orient(); render(); }
  function orient() {
    const base = g?.you ?? 'w', next = flipped ? other(base) : base;
    if (next !== orientation || !stage.el.dataset.oriented) {
      orientation = next;
      stage.el.dataset.oriented = next;
      stage.setOrientation(next);
      interaction.setOrientation(next);
    }
  }
  function more() {
    const run = (fn: () => void) => () => { d.close(); fn(); };
    const d: HTMLDialogElement = sheet('More', [h('div', { class: 'menu' },
      button('Flip board', run(flip), '', 'flip'),
      (document.fullscreenEnabled ?? false) && button(document.fullscreenElement ? 'Leave full screen' : 'Full screen', run(() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => toast('Full screen is not available'))), '', 'full'),
      session.kind === 'online' && button('Share game link', () => void share(location.href), '', 'share'),
      session.kind === 'online' && button('Copy game link', () => void copy(location.href, 'Link'), '', 'copy'),
      button('Copy PGN', () => void copy(pgn(), 'PGN'), '', 'copy'),
      button('Copy FEN', () => void copy(fenAt(shown()), 'FEN'), '', 'copy'),
      button('Settings', run(openSettings), '', 'gear'))]);
  }
  function pgn() {
    const c = replay(g!.moves).chess, r = g!.result;
    const tags = { Event: g!.rated ? 'Rated game' : 'Casual game', Site: location.origin, White: g!.white?.name ?? '?', Black: g!.black?.name ?? '?',
      Result: !r || r.reason === 'aborted' ? '*' : r.winner === 'w' ? '1-0' : r.winner === 'b' ? '0-1' : '1/2-1/2', TimeControl: g!.tc.base ? `${g!.tc.base / 1000}+${g!.tc.inc / 1000}` : '-' };
    for (const [k, v] of Object.entries(tags)) c.setHeader(k, v.replace(/["\\]/g, ''));
    return c.pgn();
  }
  const rematch = () => session.offer('rematch', 'offer');
  const review = () => g && hooks.review({ id: g.id, white: g.white ?? unknown, black: g.black ?? unknown, moves: g.moves, tc: g.tc, rated: g.rated, ...(g.result && { result: g.result }) });
  const unknown: Player = { id: '', name: 'Unknown', rating: 0 };

  function renderActs() {
    if (!g) return;
    const you = g.you, plies = events.length, chatBtn = session.kind === 'online' && act('chat', 'Chat', openChat, 'chat-btn');
    if (chatBtn) { badge.hidden = !unread || !settings.chat; badge.textContent = String(unread); }
    const next = [
      ...(g.result ? panel ? [] : [you && act('again', 'Rematch', rematch), act('plus', 'New game', () => { location.hash = '#/'; }), act('review', 'Review', review)]
        : you ? [
          plies < 2 ? act('close', 'Abort', () => session.abort()) : act('flag', 'Resign', () => { if (settings.confirmResign) { confirming = true; render(); } else session.resign(); }),
          plies >= 2 && act('draw', 'Draw', () => session.offer('draw', 'offer')),
          (session.kind === 'bot' || !g.rated) && plies >= (you === 'w' ? 1 : 2) && act('undo', 'Take back', () => session.offer('takeback', 'offer')),
        ] : [act('flip', 'Flip', flip)]),
      chatBtn, act('more', 'More', more)].filter((x) => !!x);
    // Swapping a button for its twin would lose a press or the focus.
    const sig = next.map((b) => b.querySelector('span')!.textContent).join();
    if (acts.dataset.sig === sig) return;
    acts.dataset.sig = sig;
    acts.replaceChildren(...next);
    if (chatBtn) chatBtn.append(badge);
  }
  /** The result on two squares of the board: the pale one is White's, the dark one Black's. */
  function score(winner: Color | null) {
    const of = (c: Color) => (!winner ? '½' : winner === c ? '1' : '0');
    return h('div', { class: winner ? 'score' : 'score half', role: 'img', 'aria-label': `White ${of('w')}, Black ${of('b')}` },
      h('span', {}, h('b', {}, of('w')), 'White'), h('span', {}, h('b', {}, of('b')), 'Black'));
  }
  function renderNotice() {
    if (!g) return;
    const say = (cls: string, text: (Node | string)[], ...buttons: HTMLElement[]) => {
      const sig = cls + text.map((t) => (typeof t === 'string' ? t : t.textContent)).join('') + buttons.map((b) => b.textContent).join();
      if (notice.dataset.sig === sig && !notice.hidden) return;
      notice.dataset.sig = sig;
      notice.className = `notice ${cls}`;
      notice.replaceChildren(...(cls === 'end' && g?.result?.reason !== 'aborted' ? [score(g!.result!.winner)] : []), h('div', { class: 'text' }, ...text), h('div', { class: 'buttons' }, ...buttons));
      notice.hidden = false;
    };
    const you = g.you, o = g.offers, r = g.result;
    if (r) {
      if (!panel) { notice.hidden = true; return; }
      const delta = you && r.ratingDelta?.[you];
      const title = r.reason === 'aborted' ? 'Game aborted' : !r.winner ? 'Draw' : you ? (r.winner === you ? 'You won' : 'You lost') : `${r.winner === 'w' ? 'White' : 'Black'} won`;
      const text = [h('strong', {}, title), h('span', {}, reasonText(r, you)), ...(typeof delta === 'number' ? [h('b', { class: delta < 0 ? 'down' : 'up' }, `${delta < 0 ? '−' : '+'}${Math.abs(delta)} rating`)] : [])];
      const close = iconButton('close', 'Close', () => { panel = false; render(); }, 'dismiss');
      if (you && o.rematch === other(you)) say('end', [...text, h('span', {}, 'Opponent wants a rematch'), close], button('Accept', () => session.offer('rematch', 'accept'), 'hot'), button('Decline', () => session.offer('rematch', 'decline')));
      else say('end', [...text, close], ...(you ? [o.rematch === you ? button('Cancel rematch', () => session.offer('rematch', 'decline')) : button('Rematch', rematch, 'hot')] : []), button('New game', () => { location.hash = '#/'; }), button('Review', review));
      return;
    }
    if (you) {
      const them = other(you), name = side(them)?.name ?? 'Your opponent';
      if (confirming) return say('ask', ['Resign this game?'], button('Resign', () => { confirming = false; session.resign(); render(); }, 'danger'), button('Keep playing', () => { confirming = false; render(); }));
      for (const [kind, text] of [['draw', 'offers a draw'], ['takeback', 'asks to take back']] as const) {
        if (o[kind] === them) return say('ask', [`${name} ${text}`], button('Accept', () => session.offer(kind, 'accept'), 'hot'), button('Decline', () => session.offer(kind, 'decline')));
        if (o[kind] === you) return say('sent', [kind === 'draw' ? 'Draw offered' : 'Takeback requested'], button('Cancel', () => session.offer(kind, 'decline')));
      }
      if (session.kind === 'online' && events.length < 2 && !g.online[them]) return say('sent', [`Waiting for ${name} to come back`]);
      if (session.kind === 'online' && events.length < 2 && chess?.turn() === you) return say('sent', ['Your move. Play soon or the game is called off']);
    }
    notice.hidden = true;
  }
  function renderChat() {
    if (!g) return;
    chatSlot.hidden = session.kind === 'bot';
    muteBtn.textContent = settings.chat ? 'Mute chat' : 'Unmute chat';
    lines.hidden = form.hidden = !settings.chat;
    if (seenChat !== g.chat.length || lines.childElementCount !== g.chat.length) {
      if (seenChat >= 0 && !chatOpen && chatSlot.offsetParent === null) unread += Math.max(0, g.chat.length - seenChat);
      seenChat = g.chat.length;
      lines.replaceChildren(...g.chat.map((l) => h('li', { class: l.from === (g!.you && side(g!.you)?.id) ? 'mine' : '' }, h('b', {}, l.name), ` ${l.text}`)));
      lines.scrollTop = lines.scrollHeight;
    }
  }
  function render() {
    if (!g) return;
    const speed = g.tc.base ? fmtTc(g.tc) : 'Untimed';
    meta.replaceChildren(h('b', {}, speed), ` ${session.kind === 'bot' ? 'against the computer' : g.rated ? 'rated' : 'casual'}`,
      ...(g.you ? [] : [h('span', { class: 'tag' }, 'Watching')]), ...(g.watchers ? [h('span', { class: 'watchers', title: `${g.watchers} watching` }, icon('eye'), String(g.watchers))] : []));
    refreshBoard();
    renderBars();
    renderChat();
    renderActs();
    renderNotice();
    renderMoves(); // last: it scrolls to the current move, and the notice above changes the room it has
  }

  // --- endings: the finale plays out first, but a stalled tab can never hold back the result ---
  function whenIdle(cap: number, then: () => void) {
    clearInterval(finale);
    const until = Date.now() + cap;
    finale = window.setInterval(() => { if (stage.animating && Date.now() < until) return; clearInterval(finale); then(); }, 100);
  }
  function ended() {
    const r = g!.result!, show = () => { panel = true; render(); };
    confirming = false;
    hooks.finished?.(g!);
    live.textContent = `${!r.winner ? (r.reason === 'aborted' ? 'Game aborted' : 'Draw') : r.winner === 'w' ? 'White wins' : 'Black wins'}, ${reasonText(r)}.`;
    if (viewPly !== null || r.reason === 'aborted') return show();
    whenIdle(9000, () => {
      if (r.reason === 'checkmate' || viewPly !== null) return show(); // the mate clip already told that story
      stage.gameOver(r.winner);
      whenIdle(6000, show);
    });
  }

  function load(game: GameSnapshot) {
    root.querySelector('.missing')?.remove();
    clearInterval(finale);
    const before = events.length ? events.at(-1)!.fen : null;
    g = game;
    ({ chess, events } = replay(game.moves));
    viewPly = null;
    panel = !!game.result;
    confirming = false;
    orient();
    if (before !== (events.at(-1)?.fen ?? null) || before === null) stage.setPosition(fenAt(events.length));
    render();
  }
  const offSession = session.on((e) => {
    if (e.t === 'sync') load(e.game);
    else if (e.t === 'move') {
      if (!chess || !g) return load(e.game);
      const ev = e.game.moves.length === events.length + 1 ? applyMove(chess, e.move) : null;
      if (!ev) return load(e.game);
      g = e.game;
      events.push(ev);
      if (viewPly === null) stage.playMove(ev);
      live.textContent = describe(ev);
      render();
    } else if (e.t === 'change') { if (!g) load(e.game); else { g = e.game; render(); } }
    else if (e.t === 'end') { g = e.game; ended(); render(); }
    else if (e.t === 'goto') hooks.goto(e.gameId);
    else if (e.t === 'error') { if (g) toast(e.message); else fail(e.message); }
  });
  function fail(message: string) {
    if (root.querySelector('.missing')) return;
    root.append(h('div', { class: 'missing' }, h('p', { role: 'alert' }, message), button('Back to lobby', () => { location.hash = '#/'; }, 'hot')));
  }
  if (session.game) load(session.game);
  const timer = setInterval(tick, 100), offSettings = onSettings(() => { renderChat(); renderActs(); });
  const keys = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest?.('input, textarea, dialog')) return;
    const f = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), Home: () => browse(0), End: () => browse(null) }[e.key];
    if (f) { e.preventDefault(); f(); }
  };
  document.addEventListener('keydown', keys);

  return () => {
    clearInterval(timer);
    clearInterval(finale);
    document.removeEventListener('keydown', keys);
    offSettings();
    offSession();
    interaction.dispose();
    stage.dispose();
    session.close();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
}
