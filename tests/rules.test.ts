import { Chess } from 'chess.js';
import { describe, expect, it } from 'vitest';
import type { MoveInput } from '../src/shared/protocol.ts';
import { applyMove, boardResult, canMate, replay, timeoutResult } from '../src/shared/rules.ts';

const mv = (s: string): MoveInput => ({ from: s.slice(0, 2), to: s.slice(2, 4), promotion: s[4] }) as MoveInput;
const line = (s: string) => s.split(' ').map(mv);

describe('perft: known legal move counts', () => {
  it.each([
    ['start', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 3, 8902],
    ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 3, 97862],
    ['en passant pins', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', 4, 43238],
    ['promotions', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', 3, 9467],
    ['castling bugs', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', 3, 62379],
  ])('%s', (_n, fen, depth, nodes) => expect(new Chess(fen).perft(depth)).toBe(nodes), 60_000);
});

describe('move events', () => {
  it('reports the en passant victim on its own square', () => {
    const { events } = replay(line('e2e4 a7a6 e4e5 d7d5 e5d6'));
    expect(events[4]!.captured).toEqual({ piece: 'p', square: 'd5', enPassant: true });
  });
  it('reports rook travel for both castles', () => {
    const c = new Chess('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
    expect(applyMove(c, mv('e1g1'))!.castle).toEqual({ side: 'k', rookFrom: 'h1', rookTo: 'f1' });
    expect(applyMove(c, mv('e8c8'))!.castle).toEqual({ side: 'q', rookFrom: 'a8', rookTo: 'd8' });
  });
  it('requires a promotion piece and rejects illegal moves without changing state', () => {
    const c = new Chess('7k/P7/8/8/8/8/8/K7 w - - 0 1'), before = c.fen();
    expect(applyMove(c, mv('a7a8'))).toBeNull();
    expect(applyMove(c, mv('a7a6'))).toBeNull();
    expect(c.fen()).toBe(before);
    expect(applyMove(c, mv('a7a8n'))!.promotion).toBe('n');
  });
  it('flags mate and the checked king', () => {
    const { chess, events } = replay(line('f2f3 e7e5 g2g4 d8h4'));
    expect(events[3]).toMatchObject({ check: true, mate: true, checkedKing: 'e1' });
    expect(boardResult(chess)).toEqual({ winner: 'b', reason: 'checkmate' });
  });
});

describe('draws', () => {
  it('threefold repetition needs history', () =>
    expect(boardResult(replay(line('g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8')).chess)?.reason).toBe('repetition'));
  it.each([
    ['7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'stalemate'],
    ['7k/8/6K1/8/8/8/8/6N1 w - - 0 1', 'material'],
    ['7k/8/6K1/8/8/8/8/6R1 w - - 100 90', 'fifty'],
  ])('%s', (fen, reason) => expect(boardResult(new Chess(fen))?.reason).toBe(reason));
});

describe('timeout material', () => {
  it.each([
    ['7k/8/8/8/8/8/q7/K7 w - - 0 1', 'w', false],
    ['7k/8/8/8/8/8/q7/K5N1 w - - 0 1', 'w', false],
    ['7k/8/8/8/8/8/r7/K5N1 w - - 0 1', 'w', true],
    ['7k/8/8/8/8/8/r7/K5B1 w - - 0 1', 'w', false],
    ['7k/7p/8/8/8/8/8/K5B1 w - - 0 1', 'w', true],
    ['7k/8/8/8/8/8/P7/K7 w - - 0 1', 'w', true],
  ] as const)('%s %s', (fen, side, ok) => {
    expect(canMate(new Chess(fen), side)).toBe(ok);
    expect(timeoutResult(new Chess(fen), 'b').winner).toBe(ok ? 'w' : null);
  });
});
