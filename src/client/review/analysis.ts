/*
 * How moves are judged. Everything about accuracy and labels is defined here.
 *
 * 1. Every position gets an engine score in centipawns for White. Mates count as about ±10000.
 * 2. A score becomes a chance of winning: win% = 100 / (1 + e^(-0.00368208 * cp)). This is Lichess's published curve, fitted to
 *    real games. It makes losing a pawn matter in an equal position and hardly at all when a queen ahead.
 * 3. A move's loss is the mover's win% before it (with best play) minus after it, never below 0.
 * 4. Labels: best = the engine's own choice or checkmate; excellent < 2 points lost; good < 5; inaccuracy < 10; mistake < 20; blunder 20 or more.
 * 5. Move accuracy = 103.1668 * e^(-0.04354 * loss) - 3.1669, limited to 0..100 (Lichess's formula).
 * 6. A player's accuracy is the average of the plain and the harmonic mean of their moves, so a few blunders are not hidden by many easy moves.
 * The search is short (NODES per position), so labels are a good guide, not a verdict.
 */
import type { Color, MoveEvent, MoveInput } from '../../shared/protocol.ts';
import { boardResult, replay } from '../../shared/rules.ts';
import { search, uci, type SearchOptions } from '../engine.ts';

export const NODES = 80_000;
export type Label = 'best' | 'excellent' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';
export const LABELS: Label[] = ['best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'];
/** A score from White's point of view. `over` means the board itself decided the game. */
export interface Eval { cp: number; mate?: number; depth: number; pv: string[]; over?: string }
export interface Judged { label: Label; loss: number; accuracy: number }

export const winPct = (cp: number) => 100 / (1 + Math.exp(-0.00368208 * cp));

export function judge(before: Eval, after: Eval, ev: Pick<MoveEvent, 'color' | 'from' | 'to' | 'promotion' | 'mate'>): Judged {
  const side = ev.color === 'w' ? 1 : -1, best = ev.mate || before.pv[0] === uci(ev);
  const loss = best ? 0 : Math.max(0, winPct(before.cp * side) - winPct(after.cp * side));
  const label = best ? 'best' : loss < 2 ? 'excellent' : loss < 5 ? 'good' : loss < 10 ? 'inaccuracy' : loss < 20 ? 'mistake' : 'blunder';
  return { label, loss, accuracy: Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669)) };
}
export function playerAccuracy(events: MoveEvent[], judged: (Judged | undefined)[], color: Color): number | null {
  const all = judged.filter((j, i): j is Judged => !!j && events[i]!.color === color).map((j) => j.accuracy);
  if (!all.length) return null;
  const mean = all.reduce((a, b) => a + b, 0) / all.length, harmonic = all.length / all.reduce((a, b) => a + 1 / Math.max(1, b), 0);
  return (mean + harmonic) / 2;
}

const OVER: Record<string, string> = { checkmate: 'Checkmate', stalemate: 'Draw by stalemate', material: 'Draw: neither side can mate', repetition: 'Draw by repetition', fifty: 'Draw by the fifty-move rule' };
/** Scores the position after `moves`. Finished games never reach the engine. */
export async function evaluate(startFen: string | undefined, moves: MoveInput[], o: Pick<SearchOptions, 'nodes' | 'depth' | 'movetime' | 'signal'> & { onInfo?: (e: Eval) => void }): Promise<Eval> {
  const { chess } = replay(moves, startFen), done = boardResult(chess), side = chess.turn() === 'w' ? 1 : -1;
  if (done) return { cp: done.winner === 'w' ? 10_000 : done.winner === 'b' ? -10_000 : 0, depth: 99, pv: [], over: OVER[done.reason] ?? 'Game over' };
  const read = (l?: { cp: number; mate?: number; depth: number; pv: string[] }): Eval =>
    l ? { cp: l.cp * side, ...(l.mate !== undefined && { mate: l.mate * side }), depth: l.depth, pv: l.pv } : { cp: 0, depth: 0, pv: [] };
  const r = await search({ ...o, startFen, moves, onInfo: o.onInfo && ((lines) => lines[0] && o.onInfo!(read(lines[0]))) });
  const last = read(r.lines[0]);
  return r.best && last.pv[0] !== r.best ? { ...last, pv: [r.best] } : last;
}

/** Scores every position of a game in order. Cancel through `signal`. */
export async function analyse(startFen: string | undefined, moves: MoveInput[], signal: AbortSignal, onEval: (ply: number, e: Eval) => void) {
  for (let ply = 0; ply <= moves.length; ply++) onEval(ply, await evaluate(startFen, moves.slice(0, ply), { nodes: NODES, movetime: 3000, signal }));
}

export function scoreText(e: Eval): string {
  if (e.over) return e.cp > 0 ? '1-0' : e.cp < 0 ? '0-1' : '½-½';
  if (e.mate !== undefined) return `${e.mate < 0 ? '−' : ''}M${Math.abs(e.mate)}`;
  return `${e.cp > 0 ? '+' : e.cp < 0 ? '−' : ''}${(Math.abs(e.cp) / 100).toFixed(1)}`;
}
