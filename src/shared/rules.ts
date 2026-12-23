import { Chess, type Color, type Square } from 'chess.js';
import type { EndReason, MoveEvent, MoveInput } from './protocol.ts';

/** Applies a move, or returns null if it is illegal. A promotion must name its piece. */
export function applyMove(chess: Chess, m: MoveInput): MoveEvent | null {
  let mv;
  try {
    mv = chess.move({ from: m.from, to: m.to, promotion: m.promotion });
  } catch {
    return null;
  }
  const rank = mv.from[1]!;
  const check = chess.inCheck();
  const ev: MoveEvent = {
    ply: chess.history().length,
    color: mv.color, piece: mv.piece, from: mv.from, to: mv.to, san: mv.san,
    check, mate: chess.isCheckmate(), fen: chess.fen(),
  };
  if (mv.captured) {
    const enPassant = mv.isEnPassant();
    ev.captured = { piece: mv.captured, enPassant, square: (enPassant ? mv.to[0] + rank : mv.to) as Square };
  }
  if (mv.isKingsideCastle()) ev.castle = { side: 'k', rookFrom: `h${rank}` as Square, rookTo: `f${rank}` as Square };
  if (mv.isQueensideCastle()) ev.castle = { side: 'q', rookFrom: `a${rank}` as Square, rookTo: `d${rank}` as Square };
  if (mv.promotion) ev.promotion = mv.promotion as MoveEvent['promotion'];
  if (check) ev.checkedKing = chess.findPiece({ type: 'k', color: chess.turn() })[0];
  return ev;
}

/** Rebuilds a game from its moves. Throws if any stored move is illegal. */
export function replay(moves: MoveInput[], startFen?: string): { chess: Chess; events: MoveEvent[] } {
  const chess = new Chess(startFen);
  const events = moves.map((m, i) => {
    const ev = applyMove(chess, m);
    if (!ev) throw new Error(`Illegal move ${i + 1}: ${m.from}${m.to}`);
    return ev;
  });
  return { chess, events };
}

/** The result decided by the board alone, or null while play continues. */
export function boardResult(chess: Chess): { winner: Color | null; reason: EndReason } | null {
  if (chess.isCheckmate()) return { winner: chess.turn() === 'w' ? 'b' : 'w', reason: 'checkmate' };
  if (chess.isStalemate()) return { winner: null, reason: 'stalemate' };
  if (chess.isInsufficientMaterial()) return { winner: null, reason: 'material' };
  if (chess.isThreefoldRepetition()) return { winner: null, reason: 'repetition' };
  if (chess.isDrawByFiftyMoves()) return { winner: null, reason: 'fifty' };
  return null;
}

/** Could `side` ever mate, given both sides' material? Decides win or draw when the other side's time runs out. */
export function canMate(chess: Chess, side: Color): boolean {
  const mine: string[] = [], theirs: string[] = [];
  for (const row of chess.board()) for (const p of row) {
    if (!p || p.type === 'k') continue;
    const shade = (p.square.charCodeAt(0) + Number(p.square[1])) % 2;
    (p.color === side ? mine : theirs).push(p.type === 'b' ? `b${shade}` : p.type);
  }
  if (!mine.length) return false;
  if (mine.some((p) => 'prq'.includes(p))) return true;
  const knights = mine.filter((p) => p === 'n').length;
  const shades = new Set(mine.filter((p) => p !== 'n'));
  if (knights) return knights > 1 || shades.size > 0 || theirs.some((p) => p !== 'q');
  if (shades.size > 1) return true;
  return theirs.some((p) => p === 'n' || p === 'p' || (p[0] === 'b' && !shades.has(p)));
}

export function timeoutResult(chess: Chess, flagged: Color): { winner: Color | null; reason: EndReason } {
  const winner = flagged === 'w' ? 'b' : 'w';
  return canMate(chess, winner) ? { winner, reason: 'timeout' } : { winner: null, reason: 'timeout-material' };
}
