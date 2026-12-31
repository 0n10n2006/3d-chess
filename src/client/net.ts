import type { ClientMsg, Player, Seek, ServerMsg } from '../shared/protocol.ts';

const KEY = 'chess.token';
let memory: string | undefined;
const readToken = () => { try { return localStorage.getItem(KEY) ?? memory; } catch { return memory; } };
const saveToken = (t: string) => { memory = t; try { localStorage.setItem(KEY, t); } catch { /* private mode: this visit only */ } };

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
  #opened = 0;

  start() {
    this.#connect();
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      if (this.online) this.#probe(); else this.#connect();
    };
    document.addEventListener('visibilitychange', wake);
    addEventListener('online', wake);
    addEventListener('pageshow', wake);
    setInterval(() => {
      if (this.#ws?.readyState === WebSocket.CONNECTING && Date.now() - this.#opened > 10_000) this.#drop();
      else if (this.online) this.#probe();
    }, 15_000);
  }
  now() { return Date.now() + this.#offset; }
  send(m: ClientMsg) { if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(m)); }
  on(fn: (m: ServerMsg) => void) { this.#msg.add(fn); return () => void this.#msg.delete(fn); }
  /** Runs now if connected, and again after every reconnect. */
  onReady(fn: () => void) { this.#ready.add(fn); if (this.online) fn(); return () => void this.#ready.delete(fn); }
  onStatus(fn: (online: boolean) => void) { this.#status.add(fn); return () => void this.#status.delete(fn); }

  /** Ping, and give up on a socket that stays silent: phones often keep dead ones "open". */
  #probe() {
    const ws = this.#ws, sent = Date.now();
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
    if (this.online) { this.online = false; for (const f of this.#status) f(false); }
    clearTimeout(this.#retry);
    const wait = Math.min(15_000, 500 * 2 ** this.#tries++) * (0.5 + Math.random() / 2);
    this.#retry = window.setTimeout(() => this.#connect(), wait);
  }
  #connect() {
    clearTimeout(this.#retry);
    if (this.#ws && this.#ws.readyState <= WebSocket.OPEN) return;
    this.#opened = Date.now();
    const ws = (this.#ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    ws.onopen = () => this.send({ t: 'hello', token: readToken() });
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
    // Somebody took our challenge while we were cut off, for example in the app the link was sent from.
    const missed = m.t === 'welcome' && this.seek ? m.activeGame : undefined;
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
    else if (m.t === 'seeking') this.seek = { seek: m.seek, private: m.private };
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
    for (const f of [...this.#msg]) f(m);
    if (m.t === 'welcome') { for (const f of [...this.#status]) f(true); for (const f of [...this.#ready]) f(); }
    if (missed) this.#receive({ t: 'start', gameId: missed });
  }
}
export const net = new Net();
