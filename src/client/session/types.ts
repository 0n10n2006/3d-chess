import type { GameSnapshot, HistoryItem, MoveInput, OfferKind } from '../../shared/protocol.ts';

export type SessionEvent =
  | { t: 'sync'; game: GameSnapshot } // reload everything: first load, reconnect, takeback, rejected move
  | { t: 'move'; move: MoveInput; game: GameSnapshot } // one new move by anyone, exactly once (own optimistic moves included)
  | { t: 'change'; game: GameSnapshot } // clock, offers, chat, presence, premoves
  | { t: 'end'; game: GameSnapshot }
  | { t: 'goto'; gameId: string } // rematch accepted
  | { t: 'error'; message: string };

/** The game screen talks only to this. OnlineSession (server) and BotSession (local) implement it. */
export interface GameSession {
  readonly kind: 'online' | 'bot';
  readonly game: GameSnapshot | null;
  /** Current server time in ms, for ticking clocks. */
  now(): number;
  on(fn: (e: SessionEvent) => void): () => void;
  move(m: MoveInput): void;
  setPremoves(moves: MoveInput[]): void;
  offer(kind: OfferKind, action: 'offer' | 'accept' | 'decline'): void;
  resign(): void;
  abort(): void;
  /** False if it could not be sent. */
  chat(text: string): boolean;
  close(): void;
}
/** What the review screen opens. Live, finished, bot and pasted-PGN games all convert to this. */
export type ReviewGame = Pick<HistoryItem, 'white' | 'black' | 'moves'> & Partial<HistoryItem> & { startFen?: string };
