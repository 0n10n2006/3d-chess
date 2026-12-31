import type { ClientMsg, Player, Seek, ServerMsg } from '../shared/protocol.ts';

const KEY = 'chess.token';
let memory: string | undefined;
/** A tab keeps its own identity: two tabs opened together on a first visit are two guests, and must not swap in mid-game. */
const readToken = () => { try { return memory ?? sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? undefined; } catch { return memory; } };
const saveToken = (t: string) => { memory = t; try { sessionStorage.setItem(KEY, t); localStorage.setItem(KEY, t); } catch { /* private mode: this visit only */ } };
/** Things a person does once and expects to have happened. Everything else is asked for again after a reconnect. */
const ACTIONS: ClientMsg['t'][] = ['offer', 'resign', 'abort', 'chat', 'rename', 'quick', 'seek'];

/** One socket for the whole app. Nothing is queued while offline: whoever needs state asks again in `onReady`. */
class Net {
  me: Player | null = null;
  activeGame: string | undefined;
  /** Our own open challenge, wherever in the app we are. */
  seek: { seek: Seek; private: boolean } | null = null;
  online = false;
  #ws: WebSocket | null = null;
  #msg = new Set<(m: ServerMsg) => void>();
  #ready = new Set<() => void>();
  #status = new Set<(online: boolean) => void>();
  #tries = 0;
  #retry = 0;
  #samples: { rtt: number; offset: number }[] = [];
  #offset = 0;
  #lastSeen = 0;
  #actedAt = 0;
  #heardAt = 0; // last message on the connection before this one
  /** What to say if the server no longer knows our challenge. */
  #gone = '';
  /** The challenge we cancelled, until the server confirms it. */
  #cancelled: string | undefined;

  start() {
    this.#connect();
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      if (this.online) this.#probe(); else this.#connect();
    };
    document.addEventListener('visibilitychange', wake);
    addEventListener('online', wake);
    addEventListener('pageshow', wake);
    setInterval(() => { if (this.online) this.#probe(); }, 15_000);
  }
  now() { return Date.now() + this.#offset; }
  /** False if it could not be sent. `action`: tell the player if it may have been lost. */
  send(m: ClientMsg, action = ACTIONS.includes(m.t)): boolean {
    if (m.t === 'unseek' && m.id !== this.#cancelled) { this.#cancelled = m.id; this.seek = null; this.#emit({ t: 'unseeked', id: m.id }); }
    if (this.#ws?.readyState !== WebSocket.OPEN) {
      if (action) this.#warn('You are offline, so that was not sent. Try again in a moment.');
      return false;
    }
    this.#ws.send(JSON.stringify(m));
    if (action) this.#actedAt = Date.now();
    return true;
  }
  #warn(message: string) { this.#emit({ t: 'error', code: 'client', message }); }
  #emit(m: ServerMsg) { for (const f of [...this.#msg]) f(m); }
  on(fn: (m: ServerMsg) => void) { this.#msg.add(fn); return () => void this.#msg.delete(fn); }
  /** Runs now if connected, and again after every reconnect. */
  onReady(fn: () => void) { this.#ready.add(fn); if (this.online) fn(); return () => void this.#ready.delete(fn); }
  onStatus(fn: (online: boolean) => void) { this.#status.add(fn); return () => void this.#status.delete(fn); }

  /** Ping, and give up on a socket that stays silent: phones often keep dead ones "open". */
  #probe() {
    const ws = this.#ws, sent = Date.now();
    if (!ws) return; // already reconnecting: giving up again would only push the next try back
    this.send({ t: 'ping', c: sent });
    setTimeout(() => { if (ws === this.#ws && this.#lastSeen < sent) this.#drop(); }, 5000);
  }
  #drop() {
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.#lost();
  }
  #lost() {
    this.#heardAt = this.#lastSeen;
    if (this.online) { this.online = false; for (const f of this.#status) f(false); }
    clearTimeout(this.#retry);
    const wait = Math.min(15_000, 500 * 2 ** this.#tries++) * (0.5 + Math.random() / 2);
    this.#retry = window.setTimeout(() => this.#connect(), wait);
  }
  #connect() {
    clearTimeout(this.#retry);
    if (this.#ws && this.#ws.readyState <= WebSocket.OPEN) return;
    const ws = (this.#ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    // Ten seconds to open and ten more for the welcome. After that, #probe watches over it.
    const giveUp = () => { if (ws === this.#ws && !this.online) this.#drop(); };
    let limit = setTimeout(giveUp, 10_000);
    ws.onopen = () => {
      clearTimeout(limit);
      limit = setTimeout(giveUp, 10_000);
      this.send({ t: 'hello', token: readToken() });
      if (this.#cancelled) this.send({ t: 'unseek', id: this.#cancelled }); // the first thing after hello, before anybody can be matched with us
    };
    ws.onclose = () => { if (ws === this.#ws) { this.#ws = null; this.#lost(); } };
    ws.onmessage = (e) => {
      if (ws !== this.#ws) return;
      this.#lastSeen = Date.now();
      let m: ServerMsg;
      try { m = JSON.parse(e.data); } catch { return; }
      this.#receive(m);
    };
  }
  #receive(m: ServerMsg) {
    if (m.t === 'seeking' && m.seek.id === this.#cancelled) return; // already on its way out
    if (m.t === 'unseeked') {
      if (m.id === this.#cancelled) this.#cancelled = undefined;
      if (this.seek && m.id !== this.seek.seek.id) return; // about an older one
    }
    const { me: known, seek: sought, activeGame: before } = this;
    if (m.t === 'welcome') {
      saveToken(m.token);
      this.me = m.me;
      this.activeGame = m.activeGame;
      this.seek = null;
      this.#samples = [];
      this.#offset = m.now - Date.now(); // rough until the first pong
      this.#tries = 0;
      this.online = true;
      for (let i = 0; i < 3; i++) setTimeout(() => this.#probe(), i * 400);
    } else if (m.t === 'me') this.me = m.me;
    else if (m.t === 'seeking') { this.seek = { seek: m.seek, private: m.private }; this.#gone = ''; }
    else if (m.t === 'unseeked' || m.t === 'start') this.seek = null;
    else if (m.t === 'pong') {
      const rtt = Date.now() - m.c;
      this.#samples = [...this.#samples.slice(-7), { rtt, offset: m.now + rtt / 2 - Date.now() }];
      this.#offset = this.#samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
    }
    // We may have left the page when our game ended, so notice it wherever it shows.
    const a = this.activeGame;
    if (a && ((m.t === 'ended' && m.gameId === a) || (m.t === 'game' && m.game.id === a && m.game.result)
      || (m.t === 'lobby' && m.games.length < 50 && m.games.every((g) => g.id !== a)))) this.activeGame = undefined;
    if (m.t === 'start') this.activeGame = m.gameId;
    this.#emit(m);
    // A challenge that still stands is announced right after the welcome, so by the first pong we know.
    if (m.t === 'pong' && this.#gone) { this.#warn(this.#gone); this.#gone = ''; }
    if (m.t === 'welcome') { for (const f of [...this.#status]) f(true); for (const f of [...this.#ready]) f(); }
    if (m.t !== 'welcome' || !known) return;
    // Back after a lost connection. A game may have begun meanwhile: our invite was taken, or our rematch accepted.
    if (m.activeGame) { if (m.activeGame !== before) this.#receive({ t: 'start', gameId: m.activeGame }); }
    else if (sought) this.#gone = sought.private ? 'Your invite is no longer open. Create a new one to play.' : 'Your search for an opponent has ended. Start a new one to play.';
    if (this.#actedAt > this.#heardAt) this.#warn('The connection dropped. Check that your last action went through.');
    this.#actedAt = 0;
  }
}
export const net = new Net();
