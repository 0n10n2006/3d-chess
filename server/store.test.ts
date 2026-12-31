import { beforeAll, describe, expect, it } from 'vitest';
import { MemoryStore, SqlStore, type Db, type Store, type StoredGame, type StoredPlayer } from './store.ts';

// Real PostgreSQL in process, if the integrator has installed it. A variable keeps the import optional.
const name = '@electric-sql/pglite';
const pglite = await import(/* @vite-ignore */ name).catch(() => null);

const people: StoredPlayer[] = ['a', 'b'].map((id) => ({ id, hash: `hash-${id}`, name: id, rating: 1200, ratedGames: 0 }));
const [a, b] = people.map(({ id, name, rating }) => ({ id, name, rating }));
const live: StoredGame = {
  id: 'g1', white: a!, black: b!, tc: { base: 60_000, inc: 1000 }, rated: true, startedAt: 1_800_000_000_123,
  moves: [{ from: 'a7', to: 'a8', promotion: 'q' }, { from: 'e7', to: 'e5' }], clocks: [[60_000, 60_000], [60_000, 60_000], [60_000, 60_000]],
  result: null, endedAt: null,
};

describe.each([
  ['memory', async (): Promise<Store> => new MemoryStore(), true],
  ['postgres', async (): Promise<Store> => new SqlStore(new pglite.PGlite() as Db), !!pglite],
] as const)('%s store', (_n, make, available) => { describe.skipIf(!available)('contract', () => {
  let store: Store;
  beforeAll(async () => {
    store = await make();
    await store.init();
    await store.init(); // safe on every boot
  }, 60_000);

  it('keeps players, and a rename never touches the rating', async () => {
    for (const p of people) await store.savePlayer(p);
    await store.savePlayer({ ...people[0]!, name: 'renamed', rating: 9999 });
    expect(await store.player({ hash: 'hash-a' })).toEqual({ ...people[0]!, name: 'renamed' });
    expect(await store.player({ id: 'nobody' })).toBeNull();
  });
  it('round-trips a live game and overwrites it on each move', async () => {
    await store.saveGame({ ...live, moves: [], clocks: [[60_000, 60_000]] });
    await store.saveGame(live);
    expect(await store.liveGames()).toEqual([live]);
    expect(await store.game('g1')).toEqual(live);
    expect(await store.history('a')).toEqual([]);
  });
  it('finishes a game once: result and both ratings together, safe to retry', async () => {
    const done: StoredGame = { ...live, result: { winner: 'b', reason: 'resign', ratingDelta: { w: -16, b: 16 } }, endedAt: 1_800_000_100_456 };
    await store.saveGame(done);
    await store.saveGame(done);
    await store.saveGame(live); // a late write cannot reopen it
    expect(await store.liveGames()).toEqual([]);
    expect(await store.history('b')).toEqual([done]);
    expect(await store.player({ id: 'a' })).toMatchObject({ rating: 1184, ratedGames: 1 });
    expect(await store.player({ id: 'b' })).toMatchObject({ rating: 1216, ratedGames: 1 });
  });
  it('keeps invites until they are dropped', async () => {
    const i = { id: 'i1', owner: 'a', tc: { base: 60_000, inc: 1000 }, rated: true, color: 'random' as const };
    await store.saveInvite(i);
    await store.saveInvite(i);
    expect(await store.invites()).toEqual([i]);
    await store.dropInvite('i1');
    await store.dropInvite('i1');
    expect(await store.invites()).toEqual([]);
  });
  it('orders history newest first', async () => {
    for (const [id, endedAt] of [['g2', 5], ['g3', 9]] as const) {
      await store.saveGame({ ...live, id, rated: false, result: { winner: null, reason: 'agreement' }, endedAt });
    }
    expect((await store.history('a')).map((g) => g.id)).toEqual(['g1', 'g3', 'g2']);
  });
}); });
