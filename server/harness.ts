import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import type { ClientMsg, GameSnapshot, MoveInput, Player, ServerMsg, TimeControl } from '../src/shared/protocol.ts';
import { createApp, type Options } from './app.ts';
import { MemoryStore } from './store.ts';
import type { Time } from './time.ts';

/** A clock that only moves when told to, firing timers in order on the way. */
export class FakeTime implements Time {
  private t = 1_800_000_000_000;
  private timers: { at: number; fn: () => void }[] = [];
  now() { return this.t; }
  after(ms: number, fn: () => void) {
    const timer = { at: this.t + Math.max(0, ms), fn };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter((x) => x !== timer); };
  }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

type Of<T extends ServerMsg['t']> = Extract<ServerMsg, { t: T }>;

export class Client {
  readonly ws: WebSocket;
  readonly raw: string[] = []; // everything ever received
  me!: Player;
  token = '';
  activeGame?: string;
  private inbox: ServerMsg[] = [];
  private wake: () => void = () => {};
  private pings = 0;

  constructor(url: string, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(url, { headers });
    this.ws.on('error', () => {});
    this.ws.on('message', (d) => {
      this.raw.push(String(d));
      this.inbox.push(JSON.parse(String(d)));
      this.wake();
    });
  }
  opened() { return new Promise<void>((ok, no) => { this.ws.once('open', ok); this.ws.once('error', no); }); }
  closed() { return new Promise<number>((ok) => (this.ws.readyState === WebSocket.CLOSED ? ok(0) : this.ws.once('close', ok))); }
  send(m: ClientMsg) { this.ws.send(JSON.stringify(m)); }

  /** The next message of this type, skipping (and dropping) others before it. */
  async next<T extends ServerMsg['t']>(t: T, ok: (m: Of<T>) => boolean = () => true): Promise<Of<T>> {
    const until = Date.now() + 3000;
    for (;;) {
      const i = this.inbox.findIndex((m) => m.t === t && ok(m as Of<T>));
      if (i >= 0) return this.inbox.splice(0, i + 1).at(-1) as Of<T>;
      const left = until - Date.now();
      if (left <= 0) throw new Error(`no '${t}' arrived; have: ${this.inbox.map((m) => JSON.stringify(m).slice(0, 200)).join('\n')}`);
      await new Promise<void>((done) => { const id = setTimeout(done, left); this.wake = () => { clearTimeout(id); done(); }; });
    }
  }
  /** Waits until the server has handled everything sent so far; returns what arrived meanwhile. */
  async sync(): Promise<ServerMsg[]> {
    const c = ++this.pings;
    this.send({ t: 'ping', c });
    for (;;) {
      const i = this.inbox.findIndex((m) => m.t === 'pong' && m.c === c);
      if (i >= 0) return this.inbox.splice(0, i + 1).slice(0, -1);
      await new Promise<void>((done) => { this.wake = done; });
    }
  }
  async hello(token?: string) {
    this.send(token ? { t: 'hello', token } : { t: 'hello' });
    const w = await this.next('welcome');
    this.me = w.me;
    this.token = w.token;
    this.activeGame = w.activeGame;
    return this;
  }
  async open(gameId: string): Promise<GameSnapshot> {
    this.send({ t: 'open', gameId });
    return (await this.next('game', (m) => m.game.id === gameId)).game;
  }
}

export const mv = (s: string) => {
  const m = { from: s.slice(0, 2), to: s.slice(2, 4) } as MoveInput;
  if (s[4]) m.promotion = s[4] as MoveInput['promotion'];
  return m;
};
export const MIN5: TimeControl = { base: 300_000, inc: 0 };

export async function startServer(extra: Partial<Options> = {}) {
  const time = new FakeTime(), store = extra.store ?? new MemoryStore();
  const app = await createApp({
    dist: mkdtempSync(path.join(tmpdir(), 'chess-')), lag: 0, rate: { size: 1e6, perSec: 1 }, time, store, ...extra,
  });
  const port = await app.listen(0, '127.0.0.1');
  const clients: Client[] = [];
  const connect = async (token?: string, headers?: Record<string, string>) => {
    const c = new Client(`ws://127.0.0.1:${port}/ws`, headers);
    clients.push(c);
    await c.opened();
    return c.hello(token);
  };
  /** Two players in one open game. */
  const pair = async (tc = MIN5, rated = false) => {
    const w = await connect(), b = await connect();
    w.send({ t: 'seek', tc, rated, color: 'w', private: false });
    b.send({ t: 'join', id: (await w.next('seeking')).seek.id });
    const id = (await w.next('start')).gameId;
    await b.next('start');
    await w.open(id);
    await b.open(id);
    /** Plays moves by whoever is to move, waiting for each to reach both. */
    let ply = 0;
    const play = async (line: string) => {
      for (const s of line.split(' ')) {
        (ply++ % 2 ? b : w).send({ t: 'move', gameId: id, ply, ...mv(s) });
        const p = ply;
        await Promise.all([w, b].map((c) => c.next('moved', (m) => m.ply === p)));
      }
    };
    const setPly = (n: number) => { ply = n; };
    return { w, b, id, play, setPly };
  };
  const stop = async () => { for (const c of clients) c.ws.terminate(); await app.close(2000); };
  return { app, time, store, port, connect, pair, stop, clients };
}
