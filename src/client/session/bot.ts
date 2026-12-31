import { Game, other, type GameHost } from '../../../server/game.ts';
import type { StoredGame } from '../../../server/store.ts';
import type { Color, GameSnapshot, MoveInput, OfferKind, Player, ServerMsg, TimeControl } from '../../shared/protocol.ts';
import { applyMove, replay } from '../../shared/rules.ts';
import { EngineError, engineSupported, fromUci, isAbort, search, type Line } from '../engine.ts';
import type { GameSession, SessionEvent } from './types.ts';

interface Level {
  name: string;
  /** Approximate. Never measured against rated people. */
  rating: number;
  nodes: number;
  /** Stockfish's own strength limiter; its lowest setting is 1320. */
  elo?: number;
  /** Below that we choose among `width` candidate moves: a higher `slip` picks worse ones more often, but never worse than `worst` centipawns. */
  human?: { width: number; slip: number; worst: number; seesMate: number };
}
// Tuned by matches between neighbours: each level wins roughly three games in four, or more, against the one below.
const LEVELS: Level[] = [
  { name: 'Pebble', rating: 400, nodes: 4_000, human: { width: 24, slip: 250, worst: 650, seesMate: 0.5 } },
  { name: 'Clover', rating: 700, nodes: 5_000, human: { width: 20, slip: 195, worst: 520, seesMate: 0.75 } },
  { name: 'Wren', rating: 1000, nodes: 8_000, human: { width: 16, slip: 150, worst: 430, seesMate: 0.95 } },
  { name: 'Juniper', rating: 1300, nodes: 20_000, elo: 1320 },
  { name: 'Flint', rating: 1600, nodes: 40_000, elo: 1650 },
  { name: 'Marlowe', rating: 1900, nodes: 60_000, elo: 1950 },
  { name: 'Obsidian', rating: 2300, nodes: 300_000, elo: 2700 },
  { name: 'Leviathan', rating: 2800, nodes: 1_500_000 },
];
/** For menus: "Wren, approximate rating 1000". */
export const BOT_LEVELS = LEVELS.map((l, i) => ({ level: i + 1, name: l.name, strength: `approximate rating ${l.rating}` }));

/** Picks a move the way a weaker player might: usually sensible, sometimes careless, rarely absurd. */
export function pickHuman(lines: Line[], h: NonNullable<Level['human']>, random = Math.random): string {
  const top = lines[0]!;
  if (top.mate === 1 && random() < h.seesMate) return top.pv[0]!;
  // Far ahead, small differences stop mattering, but quicker mates stay slightly better so the game still ends.
  const worth = (l: Line) => (l.mate ? Math.sign(l.mate) * (1500 + Math.max(0, 200 - 10 * Math.abs(l.mate))) : Math.max(-1500, Math.min(1500, l.cp)));
  const best = Math.max(...lines.map(worth));
  const pool = lines.map((l) => ({ l, loss: best - worth(l) })).filter((x) => x.loss <= h.worst).map((x) => ({ move: x.l.pv[0]!, w: Math.exp(-x.loss / h.slip) }));
  let r = random() * pool.reduce((s, x) => s + x.w, 0);
  return (pool.find((x) => (r -= x.w) <= 0) ?? pool[0]!).move;
}
/** A move from the position after `moves`. Exported so levels can be tested against each other. */
export async function chooseMove(level: number, moves: MoveInput[], movetime: number, signal?: AbortSignal): Promise<{ move: MoveInput; cp: number | null }> {
  const l = LEVELS[level - 1]!, r = await search({ moves, nodes: l.nodes, movetime, elo: l.elo, multipv: l.human?.width, signal });
  const best = l.human && r.lines.length ? pickHuman(r.lines, l.human) : r.best;
  if (!best) throw new EngineError('The chess engine found no move. Try again.', true);
  return { move: fromUci(best), cp: r.lines[0]?.cp ?? null };
}
/** Whether to accept a draw, given the computer's own score: when worse, or when nothing is happening late in the game. */
export const acceptsDraw = (cp: number | null, ply: number) => cp !== null && (cp <= -100 || (ply >= 60 && Math.abs(cp) <= 40));

/** Milliseconds the computer may spend on a move: a human-looking pause, cut down so it can never run out of time. */
export function budgets(left: number, tc: TimeControl, ply: number, random = Math.random) {
  const spare = tc.base ? left * 0.03 + tc.inc * 0.5 : Infinity;
  const pause = Math.min(spare, (ply < 10 ? 450 : 700) + random() * random() * (ply < 10 ? 600 : 1800));
  return { pause, think: Math.max(20, Math.min(1500, spare)), total: Math.min(Math.max(pause, 1500) + 250, left * 0.1) };
}

/** Game time. It stands still at `limit`, so neither a slow phone nor the first move costs anybody clock time. */
export class GameTime {
  #base: number;
  #anchor: number;
  #limit = Infinity;
  #real: () => number;
  constructor(base = Date.now(), real: () => number = Date.now) { this.#base = base; this.#real = real; this.#anchor = real(); }
  now() { return Math.min(this.#limit, this.#base + Math.max(0, this.#real() - this.#anchor)); }
  /** Lets time run for at most `ms` more. */
  allow(ms: number) { this.#base = this.now(); this.#anchor = this.#real(); this.#limit = this.#base + ms; }
}

const KEY = 'chess.bot';
type Opts = { level: number; color: Color | 'random'; tc: TimeControl; me: Player };
/** `for` holds the options the game was started with: the actual colour changes with "random" and with rematches. */
interface Save { for: string; you: Color; game: StoredGame }
const store = {
  read(): Save | null { try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; } },
  write(s: Save | null) { try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* private mode: lost on refresh */ } },
};

const ERRORS: Record<string, string> = {
  'illegal-move': 'That move is not legal.', 'too-late': 'It is too late to abort. You can resign instead.', 'too-early': 'It is too early for that.',
  'offer-limit': 'You have already offered a draw. Make a move first.',
};

/** A local game with the server's own rules, clocks and offers. Only the wire is missing. */
class BotSession implements GameSession {
  readonly kind = 'bot';
  #level: number;
  #opts: Opts;
  #key: string;
  #you: Color = 'w';
  #g: Game | null = null;
  #time = new GameTime();
  #subs = new Set<(e: SessionEvent) => void>();
  #think: AbortController | null = null;
  #flag: ReturnType<typeof setTimeout> | undefined;
  #reply: ReturnType<typeof setTimeout> | undefined;
  #cp: number | null = null;
  #ac = new AbortController();

  constructor(opts: Opts) {
    this.#opts = opts;
    this.#level = Math.max(1, Math.min(LEVELS.length, Math.round(opts.level) || 1));
    this.#key = JSON.stringify([this.#level, opts.color, opts.tc.base, opts.tc.inc]);
    if (!engineSupported()) return;
    if (!this.#resume()) this.#start(opts.color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : opts.color);
    const save = () => this.#save();
    addEventListener('pagehide', save, { signal: this.#ac.signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) save(); else this.#turn(); }, { signal: this.#ac.signal });
    this.#turn();
  }

  get game(): GameSnapshot | null { return this.#g && this.#snap(); }
  now() { return this.#time.now(); }
  on(fn: (e: SessionEvent) => void) {
    this.#subs.add(fn);
    if (!this.#g) queueMicrotask(() => fn({ t: 'error', message: 'This browser cannot run the computer player' }));
    return () => void this.#subs.delete(fn);
  }
  #emit(e: SessionEvent) { for (const f of [...this.#subs]) f(e); }
  #snap(): GameSnapshot {
    const g = this.#g!, s = g.snapshot(this.#you, 0, this.now());
    return { ...s, moves: [...s.moves], premoves: [...s.premoves], offers: { ...s.offers } };
  }

  #host: GameHost = {
    send: (_g, m: ServerMsg) => {
      const game = this.#snap();
      if (m.t === 'moved') this.#emit({ t: 'move', move: m.move, game: { ...game, clock: m.clock } });
      else if (m.t === 'ended') this.#emit({ t: 'end', game });
      else if (m.t === 'offers') this.#emit({ t: 'change', game });
    },
    resync: (_g, only) => this.#emit({ t: only ? 'change' : 'sync', game: this.#snap() }),
    lag: () => 0,
    rate: () => undefined,
  };

  #start(you: Color) {
    this.#you = you;
    this.#cp = null;
    this.#time.allow(0);
    const l = LEVELS[this.#level - 1]!, bot: Player = { id: 'bot', name: l.name, rating: l.rating }, { me, tc } = this.#opts, now = this.now();
    this.#g = new Game(this.#host, now, {
      id: `bot-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      white: you === 'w' ? me : bot, black: you === 'w' ? bot : me, tc, rated: false, startedAt: now,
    }, { w: true, b: true });
    this.#save();
  }
  #resume(): boolean {
    const s = store.read();
    if (s?.for !== this.#key || (s.you !== 'w' && s.you !== 'b')) return false;
    try {
      this.#time.allow(0);
      const now = this.now(), g = Game.restore(this.#host, now, s.game);
      if (g.result) return false;
      this.#you = s.you;
      this.#g = g;
      g.setOnline('w', true, now);
      g.setOnline('b', true, now);
      return true;
    } catch { return false; } // damaged save: start afresh
  }
  #save() { const g = this.#g; if (g) store.write(g.result ? null : { for: this.#key, you: this.#you, game: g.toStored(this.now()) }); }

  /** Runs one action on the game, reports a refusal, then carries on with whoever is to move. */
  #do(act: (g: Game, now: number) => string | null) {
    const g = this.#g;
    if (!g) return;
    const err = act(g, this.now());
    if (err && ERRORS[err]) this.#emit({ t: 'error', message: ERRORS[err] });
    this.#turn();
  }
  #running: { game: Game; ply: number } | null = null;
  /** Starts the clock limits, flag timer and thinking that fit the current position. Safe to call at any time. */
  #turn() {
    const g = this.#g;
    if (!g || this.#ac.signal.aborted) return;
    g.tick(this.now());
    clearTimeout(this.#flag);
    const thinking = !g.result && g.turn !== this.#you;
    if (!thinking || this.#running?.game !== g || this.#running.ply !== g.ply) { this.#think?.abort(); this.#think = this.#running = null; }
    this.#save();
    if (g.result) return this.#time.allow(0);
    if (thinking) { if (!this.#think) void this.#play(g); return; }
    this.#time.allow(g.ply < 2 ? 0 : Infinity);
    const due = g.ply < 2 ? null : g.nextDeadline();
    // A timer may fire a little early, and very long ones overflow, so just look again.
    if (due !== null) this.#flag = setTimeout(() => this.#turn(), Math.min(60_000, Math.max(5, due - this.now() + 1)));
  }

  async #play(g: Game) {
    const ply = g.ply, mine = (this.#think = new AbortController()), bot = other(this.#you);
    this.#running = { game: g, ply };
    const clock = g.clock(this.now()), b = budgets(clock[bot], g.tc, ply);
    this.#time.allow(ply < 2 ? 0 : b.total);
    const began = performance.now();
    try {
      const { move, cp } = await chooseMove(this.#level, [...g.moves], b.think, mine.signal);
      const legal = replay(g.moves).chess, quick = legal.moves().length === 1;
      if (!applyMove(legal, move)) throw new EngineError('The chess engine suggested an impossible move. Try again.', true);
      await new Promise((r) => setTimeout(r, (quick ? b.pause / 2 : b.pause) - (performance.now() - began)));
      if (mine.signal.aborted) return;
      this.#cp = cp;
      this.#think = this.#running = null;
      if (g.offers.draw === this.#you && this.#answerDraw(g)) return this.#turn();
      this.#do((_, now) => g.move(bot, ply + 1, move, now));
    } catch (e) {
      if (isAbort(e) || mine.signal.aborted) return;
      this.#time.allow(0); // the player should not pay for our failure
      this.#emit({ t: 'error', message: e instanceof EngineError ? e.message : 'The computer player ran into a problem' });
      if (e instanceof EngineError && !e.retry) return;
      setTimeout(() => { if (this.#think === mine) { this.#think = this.#running = null; this.#turn(); } }, 6000);
    }
  }

  /** True if the game ended in a draw. */
  #answerDraw(g: Game): boolean {
    const bot = other(this.#you), yes = acceptsDraw(this.#cp, g.ply);
    g.offer(bot, 'draw', yes ? 'accept' : 'decline', this.now());
    if (!yes) this.#emit({ t: 'error', message: `${LEVELS[this.#level - 1]!.name} would rather play on.` });
    return yes;
  }

  move(m: MoveInput) { this.#do((g, now) => (g.result ? null : g.move(this.#you, g.ply + 1, m, now))); }
  setPremoves(moves: MoveInput[]) {
    this.#do((g, now) => {
      const err = g.setPremoves(this.#you, g.ply + (g.turn === this.#you ? 1 : 2), moves, now);
      this.#emit({ t: 'change', game: this.#snap() });
      return err;
    });
  }
  offer(kind: OfferKind, action: 'offer' | 'accept' | 'decline') {
    const g = this.#g, bot = other(this.#you);
    if (!g) return;
    if (kind === 'rematch') {
      if (!g.result || action === 'decline') return;
      this.#start(bot);
      this.#emit({ t: 'sync', game: this.#snap() });
      return this.#turn();
    }
    this.#do((_, now) => {
      const err = g.offer(this.#you, kind, action, now);
      if (err || g.offers[kind] !== this.#you) return err;
      if (kind === 'takeback') return g.offer(bot, 'takeback', 'accept', now);
      // While it is thinking, the computer answers once it has judged the position.
      clearTimeout(this.#reply);
      if (g.turn === this.#you) this.#reply = setTimeout(() => { if (!g.result && g.offers.draw === this.#you && g.turn === this.#you) { this.#answerDraw(g); this.#turn(); } }, 900);
      return null;
    });
  }
  resign() { this.#do((g, now) => g.resign(this.#you, now)); }
  abort() { this.#do((g, now) => g.abort(now)); }
  chat() { return false; } // nobody to talk to
  close() {
    this.#save();
    this.#ac.abort();
    this.#think?.abort();
    clearTimeout(this.#flag);
    clearTimeout(this.#reply);
    this.#subs.clear();
  }
}

/** Continues this browser's unfinished game if it was started with the same options, otherwise starts a new one. */
export function createBotSession(opts: Opts): GameSession { return new BotSession(opts); }
