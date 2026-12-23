import type { HistoryItem } from '../../shared/protocol.ts';
// Games against the computer never reach the server, so this browser keeps the last few.
const KEY = 'chess.botgames';
let memory: HistoryItem[] = [];
export function localGames(): HistoryItem[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return memory; }
}
export function saveLocalGame(g: HistoryItem) {
  memory = [g, ...localGames().filter((x) => x.id !== g.id)].slice(0, 20);
  try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch { /* kept for this visit */ }
}
