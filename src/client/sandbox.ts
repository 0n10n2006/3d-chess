// Dev only: open /sandbox.html?play=<name>. window.sandbox drives it from Playwright.
import { Chess } from 'chess.js';
import type { MoveInput } from '../shared/protocol.ts';
import { applyMove } from '../shared/rules.ts';
import { Board3D } from './board/board3d.ts';
import { updateSettings } from './settings.ts';

/** name -> [fen, move]. Every attacker can be tried on every victim with cap-<attacker><victim>. */
const scenes: Record<string, [string, string]> = {
  'move-p': ['4k3/8/8/8/8/8/PPPPPPPP/4K3 w - - 0 1', 'e2e4'],
  'move-n': ['4k3/8/8/8/8/8/PPPPPPPP/4K1N1 w - - 0 1', 'g1f3'],
  'move-b': ['4k3/8/8/8/8/8/8/2B1K3 w - - 0 1', 'c1h6'],
  'move-r': ['6k1/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1a7'],
  'move-q': ['6k1/8/8/8/8/8/8/3QK3 w - - 0 1', 'd1a4'],
  'move-k': ['4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'e1e2'],
  'castle-k': ['r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1', 'e1g1'],
  'castle-q': ['r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R b KQkq - 0 1', 'e8c8'],
  'en-passant': ['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6'],
  'promote': ['8/P7/8/8/7k/8/8/4K3 w - - 0 1', 'a7a8q'],
  'promote-capture-check': ['1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7b8q'],
  'check': ['4k3/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1a8'],
  'mate': ['6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1', 'a1a8'],
  'mate-capture': ['r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', 'h5f7'],
};
const from: Record<string, string> = { p: 'e4', n: 'e3', b: 'a2', r: 'd1', q: 'd1', k: 'e4' };
for (const a of 'pnbrqk') for (const v of 'pnbrq') {
  const c = new Chess();
  c.clear();
  c.put({ type: a as 'p', color: 'w' }, from[a] as 'a1');
  c.put({ type: v as 'p', color: 'b' }, 'd5');
  if (a !== 'k') c.put({ type: 'k', color: 'w' }, 'g1');
  c.put({ type: 'k', color: 'b' }, 'h7');
  scenes[`cap-${a}${v}`] = [c.fen(), from[a]! + 'd5'];
}
const board = await Board3D.create();
document.querySelector('#stage')!.append(board.el);
const play = (name: string) => {
  const [fen, m] = scenes[name]!, chess = new Chess(fen);
  board.setPosition(fen);
  const ev = applyMove(chess, { from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] } as MoveInput);
  if (!ev) throw new Error(`Illegal scene ${name}`);
  board.playMove(ev);
};
board.setPosition(new Chess().fen());
const bar = document.querySelector('#bar')!, pick = document.createElement('select');
pick.append(...Object.keys(scenes).map((n) => new Option(n)));
const button = (label: string, fn: () => void) => { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; bar.append(b); };
bar.append(pick);
button('Play', () => play(pick.value));
button('Start position', () => board.setPosition(new Chess().fen()));
button('Resign', () => board.gameOver('w'));
button('Draw', () => board.gameOver(null));
let side: 'w' | 'b' = 'w';
button('Flip', () => board.setOrientation((side = side === 'w' ? 'b' : 'w')));
button('Full', () => updateSettings({ anim: 'full' }));
button('Fast', () => updateSettings({ anim: 'fast' }));
Object.assign(window, { sandbox: { board, play, scenes: Object.keys(scenes), updateSettings } });
const q = new URLSearchParams(location.search).get('play');
if (q) play(q);
document.documentElement.dataset.ready = '1';
