import { errorText } from './store.ts';

/** The part of pg.Client used here. */
export interface TurnClient {
  connect(): Promise<unknown>;
  query(sql: string): Promise<{ rows: any[] }>;
  end(): Promise<void>;
  on(event: string, fn: (arg?: any) => void): unknown;
}
const TRY = 'select pg_try_advisory_lock(726301) as ok', wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });

/**
 * One server owns the live games. Ownership is a database lock that lives as long as this connection, so a crashed
 * server lets go by itself. A waiting server that players already reach asks the owner to save, leave and release.
 */
export class Turn {
  readonly #make: () => TurnClient;
  readonly #lost: () => void;
  readonly #pollMs: number;
  readonly #patienceMs: number;
  #client: TurnClient | null = null;
  #askedAt = 0;
  #over = false;
  #held = false;

  /** `lost` runs when another server has asked for, or already has, the games. */
  constructor(make: () => TurnClient, lost: () => void, pollMs = 500, patienceMs = 45_000) {
    this.#make = make; this.#lost = lost; this.#pollMs = pollMs; this.#patienceMs = patienceMs;
  }

  /** Players are knocking here, so the host has switched over to us. */
  ask() { this.#askedAt ||= Date.now(); }

  async take() {
    while (!this.#over && !(await this.#attempt(this.#askedAt > 0))) {
      // An owner that is cut off but not dead could hold the lock for hours. Players come first.
      if (this.#askedAt && Date.now() - this.#askedAt > this.#patienceMs) { console.error('the previous server did not let go: opening anyway'); return; }
      await wait(this.#pollMs);
    }
  }

  async release() {
    this.#over = true;
    const c = this.#client;
    this.#client = null;
    await c?.end().catch(() => {});
  }

  /** True once the lock is ours. Never throws: a database hiccup is just another try. */
  async #attempt(ask: boolean): Promise<boolean> {
    try {
      if (!this.#client) {
        const c = this.#make();
        const gone = () => {
          if (this.#client !== c) return;
          this.#client = null;
          if (this.#held) { this.#held = false; void this.#regain(); }
        };
        c.on('error', gone);
        c.on('end', gone);
        c.on('notification', () => { if (this.#held) this.#lost(); });
        await c.connect();
        this.#client = c;
      }
      const c = this.#client;
      if ((await c.query(TRY)).rows[0]?.ok) { await c.query('listen chess_turn'); return (this.#held = true); }
      if (ask) await c.query('notify chess_turn');
    } catch (e) {
      console.error('waiting for the database lock:', errorText(e));
      const c = this.#client;
      this.#client = null;
      c?.end().catch(() => {});
    }
    return false;
  }

  /** Our connection dropped and the lock with it. Take it back, unless somebody else was quicker. */
  async #regain() {
    while (!this.#over) {
      if (await this.#attempt(false)) return;
      if (this.#client) return this.#lost(); // connected, but the lock is taken
      await wait(this.#pollMs);
    }
  }
}
