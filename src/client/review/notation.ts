import { Chess } from 'chess.js';
import type { Color, GameResult, MoveInput, Player } from '../../shared/protocol.ts';
import type { ReviewGame } from '../session/types.ts';

const START = new Chess().fen();
/** Says why a position cannot be analysed, or returns it cleaned up. chess.js lets through some that would crash the engine. */
export function readFen(text: string): string {
  const parts = text.trim().split(/\s+/);
  const fen = [parts[0], parts[1] ?? 'w', parts[2] ?? '-', parts[3] ?? '-', parts[4] ?? '0', parts[5] ?? '1'].join(' ');
  let c: Chess;
  try { c = new Chess(fen); } catch { throw new Error('That position is not valid. Check that you copied the whole FEN.'); }
  const turn = c.turn(), waiting: Color = turn === 'w' ? 'b' : 'w';
  for (const color of ['w', 'b'] as const) {
    const mine = c.board().flat().filter((p) => p?.color === color), n = (t: string) => mine.filter((p) => p!.type === t).length;
    const extra = Math.max(0, n('q') - 1) + Math.max(0, n('r') - 2) + Math.max(0, n('b') - 2) + Math.max(0, n('n') - 2);
    if (n('p') + extra > 8) throw new Error('That position has more pieces than a real game can have.');
  }
  if (c.isAttacked(c.findPiece({ type: 'k', color: waiting })[0]!, turn)) throw new Error('That position is impossible: the side that just moved is still in check.');
  if (c.attackers(c.findPiece({ type: 'k', color: turn })[0]!, waiting).length > 2) throw new Error('That position is impossible: the king is attacked by too many pieces at once.');
  return c.fen();
}

/** A pasted game says who won but not how, so its score is kept as text. */
export type Pasted = ReviewGame & { score?: string };
const looksLikeFen = (s: string) => /^[1-8pnbrqkPNBRQK]+(\/[1-8pnbrqkPNBRQK]+){7}(\s|$)/.test(s);
/** Reads pasted PGN or FEN. Throws an Error with a message meant for the user. */
export function importText(text: string): Pasted {
  const s = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!s) throw new Error('Paste a game (PGN) or a position (FEN) first.');
  if (s.length > 200_000) throw new Error('That text is too long to be one game.');
  const nobody = (name: string, rating = 0): Player => ({ id: '', name, rating });
  if (looksLikeFen(s)) {
    const fen = readFen(s);
    return { white: nobody('White'), black: nobody('Black'), moves: [], ...(fen !== START && { startFen: fen }) };
  }
  // chess.js cannot read escaped quotes in names, though the PGN standard allows them.
  const pgn = s.replace(/\\"/g, "'"), second = pgn.search(/\n\s*\n\s*\[Event /); // a file of many games: take the first
  const c = new Chess();
  try { c.loadPgn(second > 0 ? pgn.slice(0, second) : pgn); } catch { throw new Error('That does not read as a game. Paste the whole PGN, or a FEN.'); }
  const head = c.getHeaders(), startFen = head.FEN ? readFen(head.FEN) : undefined;
  const moves = c.history({ verbose: true }).map((m) => ({ from: m.from, to: m.to, ...(m.promotion && { promotion: m.promotion }) }) as MoveInput);
  if (!moves.length && !startFen) throw new Error('No moves were found in that text.');
  const who = (side: 'White' | 'Black') => { const n = head[side]; return nobody(n && n !== '?' ? n.slice(0, 60) : side, Number(head[`${side}Elo`]) || 0); };
  return { white: who('White'), black: who('Black'), moves, ...(startFen && { startFen }), ...(/^(1-0|0-1|1\/2-1\/2)$/.test(head.Result ?? '') && { score: head.Result! }) };
}

const score = (r?: GameResult) => (!r || r.reason === 'aborted' ? '*' : r.winner === 'w' ? '1-0' : r.winner === 'b' ? '0-1' : '1/2-1/2');
export function toPgn(g: Pasted): string {
  const c = new Chess(g.startFen);
  for (const m of g.moves) c.move(m);
  const tags = { White: g.white.name, Black: g.black.name, Result: c.isCheckmate() ? (c.turn() === 'w' ? '0-1' : '1-0') : g.score ?? score(g.result) };
  for (const [k, v] of Object.entries(tags)) c.setHeader(k, v.replace(/["\\\n]/g, ''));
  return c.pgn();
}
