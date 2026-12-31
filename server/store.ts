import type { Color, GameResult, HistoryItem, MoveInput, Player, TimeControl } from '../src/shared/protocol.ts';
import type { Time } from './time.ts';

export interface StoredPlayer extends Player { hash: string; ratedGames: number }
export interface StoredGame {
  id: string; white: Player; black: Player; tc: TimeControl; rated: boolean; startedAt: number;
  moves: MoveInput[]; clocks: [number, number][]; result: GameResult | null; endedAt: number | null;
}

/** A private challenge somebody may have sent to a friend. */
export interface StoredInvite { id: string; owner: string; tc: TimeControl; rated: boolean; color: Color | 'random' }

export interface Store {
  init(): Promise<void>;
  player(by: { hash: string } | { id: string }): Promise<StoredPlayer | null>;
  /** Inserts, or updates the name. Ratings only ever change through saveGame. */
  savePlayer(p: StoredPlayer): Promise<void>;
  /** Saves the whole game. Saving a finished game twice changes ratings once. */
  saveGame(g: StoredGame): Promise<void>;
  liveGames(): Promise<StoredGame[]>;
  game(id: string): Promise<StoredGame | null>;
  history(playerId: string): Promise<StoredGame[]>; // finished, newest first
  saveInvite(i: StoredInvite): Promise<void>;
  dropInvite(id: string): Promise<void>;
  invites(): Promise<StoredInvite[]>;
}
export const HISTORY_LIMIT = 50;

export const toHistory = (g: StoredGame): HistoryItem => ({
  id: g.id, white: g.white, black: g.black, tc: g.tc, rated: g.rated, result: g.result!, endedAt: g.endedAt!, moves: g.moves,
});

export interface Db { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }

const SCHEMA = [
  `create table if not exists players (
    id text primary key, token_hash text not null unique, name text not null,
    rating integer not null, rated_games integer not null, created_at timestamptz not null default now())`,
  `create table if not exists games (
    id text primary key, white_id text not null, black_id text not null, white text not null, black text not null,
    base integer not null, inc integer not null, rated boolean not null, started_at double precision not null,
    moves text not null, clocks text not null, result text, ended_at double precision)`,
  `create index if not exists games_white on games (white_id, ended_at desc) where result is not null`,
  `create index if not exists games_black on games (black_id, ended_at desc) where result is not null`,
  `create index if not exists games_live on games (id) where result is null`,
  `create table if not exists invites (
    id text primary key, owner_id text not null, base integer not null, inc integer not null, rated boolean not null, color text not null)`,
];

const packMoves = (ms: MoveInput[]) => ms.map((m) => m.from + m.to + (m.promotion ?? '')).join(' ');
const unpackMoves = (s: string) => s.split(' ').filter(Boolean).map((u) => {
  const m = { from: u.slice(0, 2), to: u.slice(2, 4) } as MoveInput;
  if (u[4]) m.promotion = u[4] as MoveInput['promotion'];
  return m;
});
const toPlayer = (r: any): StoredPlayer => ({ id: r.id, hash: r.token_hash, name: r.name, rating: r.rating, ratedGames: r.rated_games });
const toGame = (r: any): StoredGame => ({
  id: r.id, white: JSON.parse(r.white), black: JSON.parse(r.black), tc: { base: r.base, inc: r.inc }, rated: r.rated,
  startedAt: r.started_at, moves: unpackMoves(r.moves), clocks: JSON.parse(r.clocks),
  result: r.result ? JSON.parse(r.result) : null, endedAt: r.ended_at,
});

export class SqlStore implements Store {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  async init() { for (const sql of SCHEMA) await this.db.query(sql); }

  async player(by: { hash: string } | { id: string }) {
    const [col, value] = 'hash' in by ? ['token_hash', by.hash] : ['id', by.id];
    const { rows } = await this.db.query(`select * from players where ${col} = $1`, [value]);
    return rows[0] ? toPlayer(rows[0]) : null;
  }

  async savePlayer(p: StoredPlayer) {
    await this.db.query(
      `insert into players (id, token_hash, name, rating, rated_games) values ($1, $2, $3, $4, $5)
       on conflict (id) do update set name = excluded.name`, [p.id, p.hash, p.name, p.rating, p.ratedGames]);
  }

  async saveGame(g: StoredGame) {
    const params = [
      g.id, g.white.id, g.black.id, JSON.stringify(g.white), JSON.stringify(g.black), g.tc.base, g.tc.inc, g.rated,
      g.startedAt, packMoves(g.moves), JSON.stringify(g.clocks), g.result && JSON.stringify(g.result), g.endedAt,
    ];
    const save = `insert into games (id, white_id, black_id, white, black, base, inc, rated, started_at, moves, clocks, result, ended_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      on conflict (id) do update set moves = excluded.moves, clocks = excluded.clocks, result = excluded.result, ended_at = excluded.ended_at
      where games.result is null`;
    const d = g.result?.ratingDelta;
    if (!d) { await this.db.query(save, params); return; }
    // One statement, so the result and both ratings are saved together or not at all.
    await this.db.query(
      `with saved as (${save} returning white_id, black_id)
       update players p set rated_games = p.rated_games + 1,
         rating = p.rating + case when p.id = saved.white_id then $14::integer else $15::integer end
       from saved where p.id in (saved.white_id, saved.black_id)`, [...params, d.w, d.b]);
  }

  async liveGames() { return (await this.db.query('select * from games where result is null')).rows.map(toGame); }

  async game(id: string) {
    const { rows } = await this.db.query('select * from games where id = $1', [id]);
    return rows[0] ? toGame(rows[0]) : null;
  }

  async history(playerId: string) {
    const { rows } = await this.db.query(
      `select * from games where result is not null and (white_id = $1 or black_id = $1) order by ended_at desc limit ${HISTORY_LIMIT}`, [playerId]);
    return rows.map(toGame);
  }

  async saveInvite(i: StoredInvite) {
    await this.db.query('insert into invites (id, owner_id, base, inc, rated, color) values ($1, $2, $3, $4, $5, $6) on conflict (id) do nothing',
      [i.id, i.owner, i.tc.base, i.tc.inc, i.rated, i.color]);
  }
  async dropInvite(id: string) { await this.db.query('delete from invites where id = $1', [id]); }
  async invites() {
    const { rows } = await this.db.query('select * from invites');
    return rows.map((r): StoredInvite => ({ id: r.id, owner: r.owner_id, tc: { base: r.base, inc: r.inc }, rated: r.rated, color: r.color }));
  }
}

/** For local development and tests: the same behaviour, kept as JSON so nothing is shared by reference. */
export class MemoryStore implements Store {
  private readonly players = new Map<string, string>();
  private readonly games = new Map<string, string>();
  private readonly open = new Map<string, string>(); // invites

  async init() {}
  // Reads are synchronous inside each write, so two writes can never interleave.
  private read<T>(from: Map<string, string>, id: string) { return JSON.parse(from.get(id) ?? 'null') as T | null; }
  async player(by: { hash: string } | { id: string }) {
    if ('id' in by) return this.read<StoredPlayer>(this.players, by.id);
    for (const s of this.players.values()) {
      const p = JSON.parse(s) as StoredPlayer;
      if (p.hash === by.hash) return p;
    }
    return null;
  }
  async savePlayer(p: StoredPlayer) {
    const old = this.read<StoredPlayer>(this.players, p.id);
    this.players.set(p.id, JSON.stringify(old ? { ...old, name: p.name } : p));
  }
  async saveGame(g: StoredGame) {
    if (this.read<StoredGame>(this.games, g.id)?.result) return;
    this.games.set(g.id, JSON.stringify(g));
    const d = g.result?.ratingDelta;
    if (d) for (const [c, id] of [['w', g.white.id], ['b', g.black.id]] as [Color, string][]) {
      const p = this.read<StoredPlayer>(this.players, id);
      if (p) this.players.set(id, JSON.stringify({ ...p, rating: p.rating + d[c], ratedGames: p.ratedGames + 1 }));
    }
  }
  private all() { return [...this.games.values()].map((s) => JSON.parse(s) as StoredGame); }
  async liveGames() { return this.all().filter((g) => !g.result); }
  async game(id: string) { return this.read<StoredGame>(this.games, id); }
  async history(id: string) {
    return this.all().filter((g) => g.result && (g.white.id === id || g.black.id === id))
      .sort((a, b) => b.endedAt! - a.endedAt!).slice(0, HISTORY_LIMIT);
  }
  async saveInvite(i: StoredInvite) { this.open.set(i.id, JSON.stringify(i)); }
  async dropInvite(id: string) { this.open.delete(id); }
  async invites() { return [...this.open.values()].map((s) => JSON.parse(s) as StoredInvite); }
}

/**
 * Background writes: one at a time per key, newest wins, retried until they succeed.
 * Every write carries the full state, so skipping a superseded one loses nothing.
 */
export class Writer {
  private readonly waiting = new Map<string, () => Promise<void>>();
  private readonly busy = new Set<string>();
  private readonly time: Time;
  constructor(time: Time) { this.time = time; }

  get idle() { return !this.busy.size && !this.waiting.size; }

  put(key: string, write: () => Promise<void>) {
    this.waiting.set(key, write);
    if (!this.busy.has(key)) void this.run(key);
  }

  private async run(key: string) {
    this.busy.add(key);
    for (let fails = 0; this.waiting.has(key);) {
      const write = this.waiting.get(key)!;
      this.waiting.delete(key);
      try {
        await write();
        fails = 0;
      } catch (e) {
        if (!this.waiting.has(key)) this.waiting.set(key, write);
        if (fails++ % 10 === 0) console.error(`save failed (${key.split(':')[0]}), retrying:`, errorText(e));
        await new Promise<void>((ok) => this.time.after(Math.min(30_000, 500 * 2 ** Math.min(fails, 6)), ok));
      }
    }
    this.busy.delete(key);
  }
}

/** Never logs the error object itself: database errors carry row contents. */
export const errorText = (e: unknown) => {
  const err = e as { code?: unknown; name?: unknown; message?: unknown };
  return `${err?.code ?? err?.name ?? 'Error'} ${err?.message ?? ''}`.trim();
};
