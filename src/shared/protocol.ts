import type { Color, PieceSymbol, Square } from 'chess.js';
export type { Color, PieceSymbol, Square };

/** Untimed games use base 0 and inc 0. Times are milliseconds. */
export interface TimeControl { base: number; inc: number }
export type Speed = 'bullet' | 'blitz' | 'rapid' | 'untimed';
export function speedOf(tc: TimeControl): Speed {
  if (!tc.base) return 'untimed';
  const est = tc.base + 40 * tc.inc;
  return est < 180_000 ? 'bullet' : est < 600_000 ? 'blitz' : 'rapid';
}

/** Public identity. The secret guest token is NEVER part of this. */
export interface Player { id: string; name: string; rating: number }

export interface MoveInput { from: Square; to: Square; promotion?: 'q' | 'r' | 'b' | 'n' }

/** Everything an animation or a view needs to know about one applied move. */
export interface MoveEvent {
  ply: number; // 1 for White's first move
  color: Color;
  piece: PieceSymbol;
  from: Square;
  to: Square;
  san: string;
  /** Differs from `to` for en passant. */
  captured?: { piece: PieceSymbol; square: Square; enPassant: boolean };
  castle?: { side: 'k' | 'q'; rookFrom: Square; rookTo: Square };
  promotion?: 'q' | 'r' | 'b' | 'n';
  check: boolean;
  mate: boolean;
  /** Square of the side-to-move's king when check is true. */
  checkedKing?: Square;
  fen: string; // position after the move
}

export type EndReason =
  | 'checkmate' | 'resign' | 'timeout' | 'abandoned'
  | 'stalemate' | 'repetition' | 'fifty' | 'material' | 'agreement' | 'timeout-material' | 'aborted';
export interface GameResult { winner: Color | null; reason: EndReason; ratingDelta?: { w: number; b: number } }

/** `running` is the side whose clock ticks; remaining time is as of server time `at`. */
export interface Clock { w: number; b: number; running: Color | null; at: number }
export type OfferKind = 'draw' | 'takeback' | 'rematch';
export interface ChatLine { from: string; name: string; text: string; at: number }

export interface GameSnapshot {
  id: string;
  white: Player | null; // null while a seat is open
  black: Player | null;
  tc: TimeControl;
  rated: boolean;
  moves: MoveInput[]; // full history: always replay it, a FEN loses repetition data
  clock: Clock;
  result: GameResult | null;
  offers: { draw?: Color; takeback?: Color; rematch?: Color };
  online: { w: boolean; b: boolean };
  watchers: number;
  chat: ChatLine[];
  you: Color | null; // null when watching
  premoves: MoveInput[]; // only ever your own
}

export interface Seek { id: string; by: Player; tc: TimeControl; rated: boolean; color: Color | 'random' }
export interface LiveGame { id: string; white: Player; black: Player; tc: TimeControl; rated: boolean; ply: number; fen: string; watchers: number }
export interface HistoryItem { id: string; white: Player; black: Player; tc: TimeControl; rated: boolean; result: GameResult; endedAt: number; moves: MoveInput[] }

export type ClientMsg =
  | { t: 'hello'; token?: string }
  | { t: 'ping'; c: number }
  | { t: 'rename'; name: string }
  | { t: 'lobby'; on: boolean }
  | { t: 'quick'; tc: TimeControl; rated: boolean }
  | { t: 'seek'; tc: TimeControl; rated: boolean; color: Color | 'random'; private: boolean }
  | { t: 'unseek'; id?: string } // without an id: whatever is open
  | { t: 'join'; id: string } // seek id, also used by invite links
  | { t: 'open'; gameId: string } // play, reconnect or watch
  | { t: 'leave'; gameId: string }
  | ({ t: 'move'; gameId: string; ply: number } & MoveInput) // ply = the ply this move will become
  | { t: 'premoves'; gameId: string; ply: number; moves: MoveInput[] } // replaces the queue; [] clears
  | { t: 'offer'; gameId: string; kind: OfferKind; action: 'offer' | 'accept' | 'decline' }
  | { t: 'resign'; gameId: string }
  | { t: 'abort'; gameId: string }
  | { t: 'chat'; gameId: string; text: string }
  | { t: 'history' };

export type ServerMsg =
  | { t: 'welcome'; token: string; me: Player; now: number; activeGame?: string }
  | { t: 'pong'; c: number; now: number }
  | { t: 'me'; me: Player }
  | { t: 'lobby'; seeks: Seek[]; games: LiveGame[]; online: number }
  | { t: 'seeking'; seek: Seek; private: boolean } // your own open seek
  | { t: 'unseeked'; id?: string }
  | { t: 'start'; gameId: string } // you were paired: navigate there
  | { t: 'game'; game: GameSnapshot } // full state; also sent after takebacks and rejected moves
  | { t: 'moved'; gameId: string; ply: number; move: MoveInput; clock: Clock }
  | { t: 'ended'; gameId: string; result: GameResult; clock: Clock }
  | { t: 'offers'; gameId: string; offers: GameSnapshot['offers'] }
  | { t: 'presence'; gameId: string; online: GameSnapshot['online']; watchers: number }
  | { t: 'chat'; gameId: string; line: ChatLine }
  | { t: 'history'; items: HistoryItem[] }
  | { t: 'error'; code: string; message: string };
