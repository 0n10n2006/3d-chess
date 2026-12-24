import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { MIN5, mv, startServer } from './harness.ts';
import { MemoryStore } from './store.ts';
import { Turn, type TurnClient } from './turn.ts';

/** Just enough of PostgreSQL: one lock tied to a connection, and one channel. */
class Hub {
  owner: Fake | null = null;
  listeners = new Set<Fake>();
  client = () => new Fake(this);
}
class Fake implements TurnClient {
  readonly hub: Hub;
  handlers: Record<string, ((a?: any) => void)[]> = {};
  constructor(hub: Hub) { this.hub = hub; }
  async connect() {}
  on(e: string, fn: (a?: any) => void) { (this.handlers[e] ??= []).push(fn); }
  emit(e: string) { for (const f of this.handlers[e] ?? []) f({}); }
  async query(sql: string) {
    if (sql.includes('lock')) { this.hub.owner ??= this; return { rows: [{ ok: this.hub.owner === this }] }; }
    if (sql.startsWith('listen')) this.hub.listeners.add(this);
    if (sql.startsWith('notify')) for (const l of this.hub.listeners) l.emit('notification');
    return { rows: [] };
  }
  async end() { this.drop(); }
  drop() { this.hub.listeners.delete(this); if (this.hub.owner === this) this.hub.owner = null; this.emit('end'); }
}
const settle = (ms = 40) => new Promise((ok) => setTimeout(ok, ms));

describe('turn', () => {
  it('hands over only when players reach the new server, and only after the old one has saved', async () => {
    const hub = new Hub(), log: string[] = [];
    const old = new Turn(hub.client, async () => { log.push('asked'); await settle(20); log.push('saved'); await old.release(); }, 5);
    await old.take();
    const next = new Turn(hub.client, () => {}, 5), taken = next.take().then(() => log.push('taken'));
    await settle();
    expect(log).toEqual([]); // a new server nobody visits takes nothing
    next.ask();
    await taken;
    expect(log.filter((l, i) => log.indexOf(l) === i)).toEqual(['asked', 'saved', 'taken']);
  });

  it('takes over from a crashed server, survives a dropped connection, and yields if it was too slow', async () => {
    const hub = new Hub();
    let lost = 0;
    const one = new Turn(hub.client, () => { lost++; }, 5);
    await one.take();
    hub.owner!.drop(); // a blip: it gets the lock back
    await settle();
    expect([hub.owner !== null, lost]).toEqual([true, 0]);
    const before = hub.owner!, rival = hub.client();
    before.drop();
    hub.owner = rival; // somebody else was quicker
    await settle();
    expect(lost).toBe(1);
    const two = new Turn(hub.client, () => {}, 5), taken = two.take();
    rival.drop();
    await taken;
    expect(hub.owner).not.toBeNull();
    await Promise.all([one.release(), two.release()]);
  });

  it('opens anyway when the old server never answers', async () => {
    const hub = new Hub(), log = console.error;
    hub.owner = hub.client();
    console.error = () => {};
    const t = new Turn(hub.client, () => {}, 5, 30);
    t.ask();
    await t.take();
    console.error = log;
    await t.release();
  });

  it('a game goes on, with every move, when two servers overlap', async () => {
    const store = new MemoryStore(), one = await startServer({ store }), { w, b, id, play } = await one.pair(MIN5);
    await play('e2e4');
    let knocks = 0;
    const two = await startServer({ store, standby: true, onKnock: () => { knocks++; } }); // up while the first still plays
    await play('e7e5');
    const refused = new WebSocket(`ws://127.0.0.1:${two.port}/ws`);
    await new Promise<void>((ok) => refused.on('error', () => ok()));
    expect(knocks).toBe(1);
    expect((await fetch(`http://127.0.0.1:${two.port}/healthz`)).status).toBe(200);
    await one.stop();
    await two.app.start();
    const w2 = await two.connect(w.token), b2 = await two.connect(b.token);
    expect((await w2.open(id)).moves).toEqual([mv('e2e4'), mv('e7e5')]);
    await b2.open(id);
    w2.send({ t: 'move', gameId: id, ply: 3, ...mv('g1f3') });
    await b2.next('moved', (m) => m.ply === 3);
    await two.stop();
  });
});
