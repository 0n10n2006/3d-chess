import type { ClientMsg, MoveInput, TimeControl } from '../src/shared/protocol.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,32}$/.test(v);
const isPly = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 20_000;
const isSquare = (v: unknown) => typeof v === 'string' && /^[a-h][1-8]$/.test(v);
const oneOf = <T extends string>(v: unknown, ...all: T[]): v is T => all.includes(v as T);

export const MAX_BASE = 3 * 3_600_000, MIN_BASE = 10_000, MAX_INC = 180_000, MAX_PREMOVES = 8;

function timeControl(v: unknown): TimeControl | null {
  if (!isObj(v)) return null;
  const { base, inc } = v;
  if (!Number.isInteger(base) || !Number.isInteger(inc)) return null;
  const b = base as number, i = inc as number;
  if (b === 0 && i === 0) return { base: 0, inc: 0 };
  return b >= MIN_BASE && b <= MAX_BASE && i >= 0 && i <= MAX_INC ? { base: b, inc: i } : null;
}

function moveInput(v: unknown): MoveInput | null {
  if (!isObj(v) || !isSquare(v.from) || !isSquare(v.to)) return null;
  if (v.promotion !== undefined && !oneOf(v.promotion, 'q', 'r', 'b', 'n')) return null;
  const m = { from: v.from, to: v.to } as MoveInput;
  if (v.promotion) m.promotion = v.promotion;
  return m;
}

/** Turns raw text into a clean message holding only known, checked fields, or null. */
export function parseMessage(raw: string): ClientMsg | null {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!isObj(v)) return null;
  const { t, gameId } = v;
  switch (t) {
    case 'hello':
      return v.token === undefined ? { t } : typeof v.token === 'string' && v.token.length <= 100 ? { t, token: v.token } : null;
    case 'ping': return typeof v.c === 'number' && Number.isFinite(v.c) ? { t, c: v.c } : null;
    case 'rename': return typeof v.name === 'string' && v.name.length <= 100 ? { t, name: v.name } : null;
    case 'lobby': return typeof v.on === 'boolean' ? { t, on: v.on } : null;
    case 'history': return { t };
    case 'unseek': return v.id === undefined ? { t } : isId(v.id) ? { t, id: v.id } : null;
    case 'join': return isId(v.id) ? { t, id: v.id } : null;
    case 'quick': case 'seek': {
      const tc = timeControl(v.tc);
      if (!tc || typeof v.rated !== 'boolean') return null;
      if (t === 'quick') return { t, tc, rated: v.rated };
      if (!oneOf(v.color, 'w', 'b', 'random') || typeof v.private !== 'boolean') return null;
      return { t, tc, rated: v.rated, color: v.color, private: v.private };
    }
  }
  if (!isId(gameId)) return null;
  switch (t) {
    case 'open': case 'leave': case 'resign': case 'abort': return { t, gameId };
    case 'move': {
      const m = moveInput(v);
      return m && isPly(v.ply) ? { t, gameId, ply: v.ply, ...m } : null;
    }
    case 'premoves': {
      if (!Array.isArray(v.moves) || v.moves.length > MAX_PREMOVES || !isPly(v.ply)) return null;
      const moves = v.moves.map(moveInput);
      return moves.every((m) => m !== null) ? { t, gameId, ply: v.ply, moves } : null;
    }
    case 'offer':
      return oneOf(v.kind, 'draw', 'takeback', 'rematch') && oneOf(v.action, 'offer', 'accept', 'decline')
        ? { t, gameId, kind: v.kind, action: v.action } : null;
    case 'chat': return typeof v.text === 'string' && v.text.length <= 200 ? { t, gameId, text: v.text } : null;
  }
  return null;
}

/** Removes control, zero-width and text-direction characters, which can fake or break other people's screens. */
export const cleanText = (s: string) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => (c === '\u200d' ? c : ' ')).replace(/\s+/g, ' ').trim();

export function cleanName(s: string): string | null {
  const name = cleanText(s).replace(/[^\p{L}\p{M}\p{N} _.'-]/gu, '').replace(/\s+/g, ' ').trim();
  return [...name].length >= 2 && [...name].length <= 20 && /[\p{L}\p{N}]/u.test(name) ? name : null;
}
