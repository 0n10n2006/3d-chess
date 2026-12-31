import { Chess } from 'chess.js';
import type {
  ChatLine, Clock, Color, EndReason, GameResult, GameSnapshot, MoveInput, Player, ServerMsg, TimeControl,
} from '../src/shared/protocol.ts';
import { applyMove, boardResult, canMate, timeoutResult } from '../src/shared/rules.ts';
import type { StoredGame } from './store.ts';

const FIRST_MOVE_MS = 30_000, GRACE_MS = 60_000, GRACE_UNTIMED_MS = 24 * 3_600_000, PREMOVE_MS = 100;
/** Extra patience for the owner of an invite who is still in the app they shared it from. */
const INVITE_GRACE_MS = 120_000;
/** Friends arrive by link, often while the other is looking elsewhere, so they get longer to make their first move. */
const INVITE_FIRST_MOVE_MS = 180_000;
export const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');

export function eloDelta(mine: number, theirs: number, score: number, ratedGames: number): number {
  const expected = 1 / (1 + 10 ** ((theirs - mine) / 400));
  return Math.round((ratedGames < 20 ? 32 : 16) * (score - expected));
}

/** What a game needs from the outside world. */
export interface GameHost {
  send(g: Game, msg: ServerMsg): void; // to everyone who has the game open
  resync(g: Game, only?: Color): void; // fresh snapshots
  lag(g: Game, c: Color): number; // ms of compensation per move
  rate(g: Game, winner: Color | null): GameResult['ratingDelta'];
}
type Err = string | null; // error code

/** One game's rules, clocks and offers. Every method is synchronous, so each message sees a settled state. */
export class Game {
  readonly id: string;
  readonly white: Player;
  readonly black: Player;
  readonly tc: TimeControl;
  readonly rated: boolean;
  readonly startedAt: number;
  readonly chess = new Chess();
  moves: MoveInput[] = [];
  /** Clocks after each ply; the last entry is the state when the current turn began. */
  clocks: [number, number][];
  result: GameResult | null = null;
  endedAt = 0;
  offers: GameSnapshot['offers'] = {};
  chat: ChatLine[] = [];
  /** Needs saving. */
  dirty = true;
  rematchId: string | null = null;
  private turnAt: number;
  private premoves: Record<Color, MoveInput[]> = { w: [], b: [] };
  private gone: Record<Color, number | null>; // offline since
  /** Not seen since the game was created or restored: their time does not run yet. */
  private waiting: Record<Color, boolean>;
  private lastDrawOffer: Record<Color, number> = { w: -1, b: -1 };
  private readonly host: GameHost;
  private readonly invite: boolean;

  constructor(host: GameHost, now: number, init: Pick<StoredGame, 'id' | 'white' | 'black' | 'tc' | 'rated' | 'startedAt'>, online: Record<Color, boolean>, invite = false) {
    this.host = host;
    this.invite = invite;
    this.id = init.id;
    this.white = init.white;
    this.black = init.black;
    this.tc = init.tc;
    this.rated = init.rated;
    this.startedAt = init.startedAt;
    this.clocks = [[init.tc.base, init.tc.base]];
    this.turnAt = now;
    this.waiting = { w: !online.w, b: !online.b };
    this.gone = { w: online.w ? null : now + INVITE_GRACE_MS, b: online.b ? null : now + INVITE_GRACE_MS };
  }

  /** Throws if the stored moves are not a legal game. */
  static restore(host: GameHost, now: number, s: StoredGame): Game {
    const g = new Game(host, now, s, { w: false, b: false });
    for (const m of s.moves) if (!applyMove(g.chess, m)) throw new Error('illegal stored move');
    g.moves = [...s.moves];
    if (s.clocks.length === s.moves.length + 1) g.clocks = s.clocks.map((c) => [...c]);
    else while (g.clocks.length <= s.moves.length) g.clocks.push([s.tc.base, s.tc.base]);
    g.gone = { w: now, b: now };
    g.result = s.result;
    g.endedAt = s.endedAt ?? 0;
    g.dirty = false;
    if (!g.result) g.settleBoard(now);
    return g;
  }

  get ply() { return this.moves.length; }
  get turn(): Color { return this.ply % 2 ? 'b' : 'w'; }
  colorOf(playerId: string): Color | null {
    return this.white.id === playerId ? 'w' : this.black.id === playerId ? 'b' : null;
  }

  /** Each side's first move is free, so clocks run from ply 2. */
  private get running(): Color | null {
    return this.tc.base && !this.result && this.ply >= 2 && !this.waiting[this.turn] ? this.turn : null;
  }
  private left(c: Color) { return this.clocks.at(-1)![c === 'w' ? 0 : 1]; }

  clock(now: number): Clock {
    const running = this.running, used = running ? now - this.turnAt : 0;
    const at = (c: Color) => Math.max(0, this.left(c) - (c === running ? used : 0));
    return { w: at('w'), b: at('b'), running, at: now };
  }

  toStored(now: number): StoredGame {
    const c = this.clock(now);
    return {
      id: this.id, white: this.white, black: this.black, tc: this.tc, rated: this.rated, startedAt: this.startedAt,
      moves: [...this.moves], clocks: [...this.clocks.slice(0, -1), [c.w, c.b]], result: this.result, endedAt: this.endedAt || null,
    };
  }

  // --- time ---

  private deadlines(): { at: number; end: () => void }[] {
    if (this.result) return [];
    const list: { at: number; end: () => void }[] = [], { turn, running } = this;
    const at = (t: number, winner: Color | null, reason: EndReason) => list.push({ at: t, end: () => this.end(winner, reason, t) });
    if (this.ply < 2 && !this.waiting[turn]) at(this.turnAt + (this.invite ? INVITE_FIRST_MOVE_MS : FIRST_MOVE_MS), null, 'aborted');
    if (running) {
      const r = timeoutResult(this.chess, running);
      at(this.turnAt + this.left(running) + this.host.lag(this, running), r.winner, r.reason);
    }
    const grace = this.tc.base ? GRACE_MS : GRACE_UNTIMED_MS;
    for (const c of ['w', 'b'] as const) {
      const since = this.gone[c];
      if (since === null) continue;
      const wins = canMate(this.chess, other(c)) && this.gone[other(c)] !== since; // both lost at once: nobody's fault
      if (this.ply < 2) at(since + Math.min(grace, GRACE_MS), null, 'aborted');
      else at(since + grace, wins ? other(c) : null, 'abandoned');
    }
    return list.sort((a, b) => a.at - b.at);
  }
  nextDeadline(): number | null { return this.deadlines()[0]?.at ?? null; }

  /** Ends the game if a deadline has passed. Runs before every action, so a late timer changes nothing. */
  tick(now: number) {
    const d = this.deadlines()[0];
    if (d && d.at <= now) d.end();
  }

  setOnline(c: Color, online: boolean, now: number) {
    this.tick(now);
    if (online === (this.gone[c] === null)) return;
    // A silent phone counts as online for a while, so an inviter who was already away may only be noticed now.
    const away = !online && this.invite && this.ply < (c === 'w' ? 1 : 2);
    if (away) this.waiting[c] = true;
    this.gone[c] = online ? null : now + (away ? INVITE_GRACE_MS : 0);
    if (!online || !this.waiting[c]) return;
    this.waiting[c] = false;
    if (this.result || this.turn !== c) return;
    this.turnAt = now;
    this.host.resync(this);
  }
  isOnline(c: Color) { return this.gone[c] === null; }

  // --- moves ---

  move(c: Color, ply: number, m: MoveInput, now: number): Err {
    this.tick(now);
    if (this.result) return 'game-over';
    if (ply !== this.ply + 1) return 'stale-move';
    if (this.turn !== c) return 'not-your-turn';
    const spent = this.spent(now);
    if (!this.play(m, spent, now)) return 'illegal-move';
    this.runPremoves(now);
    return null;
  }

  /** `ply` is the ply the first queued move will become. */
  setPremoves(c: Color, ply: number, moves: MoveInput[], now: number): Err {
    this.tick(now);
    if (!moves.length) { this.premoves[c] = []; return null; }
    if (this.result) return 'game-over';
    // Some of the queue may already have been played while this message was on its way.
    const next = this.ply + (this.turn === c ? 1 : 2), played = (next - ply) / 2;
    const same = (m: MoveInput, i: number) => {
      const p = this.moves[ply - 1 + 2 * i];
      return p?.from === m.from && p.to === m.to && (!p.promotion || p.promotion === m.promotion);
    };
    if (!Number.isInteger(played) || played < 0 || played > moves.length || !moves.slice(0, played).every(same)) return 'stale-move';
    this.premoves[c] = moves.slice(played);
    this.runPremoves(now);
    return null;
  }

  private spent(now: number) {
    return this.running ? Math.max(0, now - this.turnAt - this.host.lag(this, this.turn)) : 0;
  }

  private runPremoves(now: number) {
    while (!this.result && this.premoves[this.turn].length) {
      const c = this.turn, m = this.premoves[c].shift()!;
      const spent = this.running ? Math.max(PREMOVE_MS, this.spent(now)) : 0;
      if (this.running && spent >= this.left(c)) {
        const r = timeoutResult(this.chess, c);
        this.end(r.winner, r.reason, now, c);
      } else if (!this.play(m, spent, now)) {
        this.premoves[c] = [];
        this.host.resync(this, c);
        return;
      }
    }
  }

  private play(m: MoveInput, spent: number, now: number): boolean {
    const mover = this.turn, clocked = this.running !== null, ev = applyMove(this.chess, m);
    if (!ev) return false;
    // Taken from the event, so a promotion on a move that is not one is dropped.
    const move: MoveInput = ev.promotion ? { from: ev.from, to: ev.to, promotion: ev.promotion } : { from: ev.from, to: ev.to };
    const next: [number, number] = [...this.clocks.at(-1)!];
    if (clocked) next[mover === 'w' ? 0 : 1] += this.tc.inc - spent;
    this.moves.push(move);
    this.clocks.push(next);
    this.turnAt = now;
    this.dirty = true;
    const dropped = this.offers.draw === other(mover) || this.offers.takeback;
    if (this.offers.draw === other(mover)) delete this.offers.draw;
    delete this.offers.takeback;
    const over = boardResult(this.chess);
    const clock = this.clock(now);
    this.host.send(this, { t: 'moved', gameId: this.id, ply: this.ply, move, clock: over ? { ...clock, running: null } : clock });
    if (dropped) this.sendOffers();
    if (over) this.end(over.winner, over.reason, now);
    return true;
  }

  private settleBoard(now: number) {
    const over = boardResult(this.chess);
    if (over) this.end(over.winner, over.reason, now);
  }

  // --- ending and offers ---

  private end(winner: Color | null, reason: EndReason, now: number, flagged?: Color) {
    if (this.result) return;
    const c = this.clock(now);
    const loser = flagged ?? (reason === 'timeout' || reason === 'timeout-material' ? this.running : null);
    if (loser) c[loser] = 0;
    this.clocks[this.clocks.length - 1] = [c.w, c.b];
    this.result = { winner, reason };
    if (this.rated && reason !== 'aborted') this.result.ratingDelta = this.host.rate(this, winner);
    this.endedAt = now;
    this.offers = {};
    this.premoves = { w: [], b: [] };
    this.dirty = true;
    this.host.send(this, { t: 'ended', gameId: this.id, result: this.result, clock: { ...c, running: null } });
  }

  resign(c: Color, now: number): Err {
    this.tick(now);
    if (this.result) return 'game-over';
    this.end(other(c), 'resign', now);
    return null;
  }

  abort(now: number): Err {
    this.tick(now);
    if (this.result) return 'game-over';
    if (this.ply >= 2) return 'too-late';
    this.end(null, 'aborted', now);
    return null;
  }

  /** Draws and takebacks. Rematches are settled by the caller when this returns 'rematch'. */
  offer(c: Color, kind: 'draw' | 'takeback' | 'rematch', action: 'offer' | 'accept' | 'decline', now: number): Err | 'rematch' {
    this.tick(now);
    const them = other(c), standing = this.offers[kind];
    if (kind === 'rematch' ? !this.result : this.result) return kind === 'rematch' ? 'too-early' : 'game-over';
    if (action === 'decline') { // also withdraws your own offer
      if (standing) { delete this.offers[kind]; this.sendOffers(); }
      return null;
    }
    if (kind === 'takeback') {
      if (this.rated) return 'rated-game';
      if (this.ply < (c === 'w' ? 1 : 2) && standing !== them) return 'too-early';
    }
    if (kind === 'draw' && this.ply < 2) return 'too-early';
    if (standing === them) { // offering back is accepting
      if (kind === 'rematch') return 'rematch';
      if (kind === 'draw') this.end(null, 'agreement', now);
      else this.takeBack(them, now);
      return null;
    }
    if (action === 'accept') return 'no-offer';
    if (standing === c) return null;
    if (kind === 'draw') {
      if (this.lastDrawOffer[c] === this.ply) return 'offer-limit';
      this.lastDrawOffer[c] = this.ply;
    }
    this.offers[kind] = c;
    this.sendOffers();
    return null;
  }

  /** Undoes back to before `c`'s last move, with the clocks as they stood then. */
  private takeBack(c: Color, now: number) {
    const n = this.turn === c ? 2 : 1;
    for (let i = 0; i < n; i++) { this.chess.undo(); this.moves.pop(); this.clocks.pop(); }
    this.turnAt = now;
    this.offers = {};
    this.premoves = { w: [], b: [] };
    this.lastDrawOffer = { w: -1, b: -1 };
    this.dirty = true;
    this.host.resync(this);
  }

  private sendOffers() { this.host.send(this, { t: 'offers', gameId: this.id, offers: this.offers }); }

  snapshot(you: Color | null, watchers: number, now: number): GameSnapshot {
    return {
      id: this.id, white: this.white, black: this.black, tc: this.tc, rated: this.rated, moves: this.moves,
      clock: this.clock(now), result: this.result, offers: this.offers,
      online: { w: this.isOnline('w'), b: this.isOnline('b') }, watchers, chat: this.chat, you,
      premoves: you ? this.premoves[you] : [],
    };
  }
}
