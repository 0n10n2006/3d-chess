// Two guests play in two browsers: node tests/ui-play.mjs [chromium|webkit] [secondEngine]
// Needs the server (PORT=8201) and the app on VITE_PORT=5201. Uses the flat board so squares have exact positions.
import * as pw from '@playwright/test';
import assert from 'node:assert/strict';
const [one = 'chromium', two = one] = process.argv.slice(2), url = `http://localhost:${process.env.VITE_PORT ?? 5201}/`;
const browsers = [await pw[one].launch(), await pw[two].launch()], errors = [];
const guest = async (b, touch) => {
  const c = await b.newContext({ viewport: touch ? { width: 390, height: 844 } : { width: 1366, height: 768 }, hasTouch: touch });
  await c.addInitScript(() => {
    localStorage.setItem('chess.settings', JSON.stringify({ view: '2d', anim: 'fast' }));
    window.said = [];
    document.addEventListener('DOMContentLoaded', () => new MutationObserver((l) => { // one announcement per move event
      for (const m of l) if (m.target.nodeType === 1 && m.target.matches('[aria-live]') && m.target.textContent) window.said.push(m.target.textContent);
    }).observe(document.body, { subtree: true, childList: true }));
  });
  const p = await c.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(e.message));
  const link = (p.link = { cut: false, hangUp: () => {} }); // a switch on this guest's connection
  await p.routeWebSocket(/\/ws$/, (ws) => {
    if (link.cut) return void ws.close();
    const s = ws.connectToServer();
    ws.onMessage((m) => { if (!link.cut) s.send(link.edit ? link.edit(m) : m); });
    s.onMessage((m) => { if (!link.cut) ws.send(m); });
    link.hangUp = () => { ws.close(); s.close(); };
  });
  await p.goto(url);
  await p.locator('.who-am-i b:not(:empty)').waitFor();
  return p;
};
const w = await guest(browsers[0], false), b = await guest(browsers[1], true), side = new Map([[w, 'w'], [b, 'b']]);
const xy = async (p, s) => {
  const r = await p.locator('.b2:not(.mini)').boundingBox(), f = s.charCodeAt(0) - 97, k = Number(s[1]) - 1, u = r.width / 8;
  const [x, y] = side.get(p) === 'w' ? [f, 7 - k] : [7 - f, k];
  return [r.x + (x + 0.5) * u, r.y + (y + 0.5) * u];
};
const tap = async (p, s) => { const at = await xy(p, s); if (p === b) await p.touchscreen.tap(...at); else await p.mouse.click(...at); };
const move = async (p, from, to) => { await tap(p, from); await tap(p, to); };
const drag = async (p, from, to) => { await p.mouse.move(...await xy(p, from)); await p.mouse.down(); await p.mouse.move(...await xy(p, to), { steps: 6 }); await p.mouse.up(); };
const ply = async (n, san) => { for (const p of [w, b]) assert.equal(await p.locator(`[data-ply="${n}"]`).textContent(), san); };
const count = (p) => p.locator('[data-ply]').count();
const eventually = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
const step = (s) => console.log('ok', s);

// Private invite, joined by link.
await w.getByRole('button', { name: 'Invite a friend' }).click();
await w.getByRole('radio', { name: 'White' }).check();
await w.getByRole('button', { name: 'Create link' }).click();
const link = await w.locator('.waiting code').textContent();
await b.goto(link);
await b.getByRole('button', { name: 'Join game' }).click();
for (const p of [w, b]) await p.locator('.game .stage:not(.loading)').waitFor();
assert.match(b.url(), /#\/game\//);
step('invite link');

await move(w, 'e2', 'e4'); await ply(1, 'e4');
await tap(b, 'd7'); await tap(b, 'd4'); assert.equal(await count(b), 1); // illegal target does nothing
await move(b, 'd7', 'd5'); await ply(2, 'd5');
await drag(w, 'e4', 'd5'); await ply(3, 'exd5');
step('tap, touch, drag, capture');

// White queues two premoves, then Black moves.
await drag(w, 'g1', 'f3'); await drag(w, 'f3', 'g5');
assert.equal(await w.locator('.under .pre').count(), 4);
await move(b, 'd8', 'd5'); await ply(5, 'Nf3');
await move(b, 'd5', 'e6'); // check down the open file, so Ng5 is illegal
await ply(6, 'Qe6+');
await eventually(async () => (await count(w)) === 6 && (await w.locator('.under .pre').count()) === 0, 'illegal or used premove left on the board');
step('premoves run in order and drop when illegal');

await move(w, 'f1', 'e2'); await ply(7, 'Be2');
await b.reload();
await b.locator('.game .stage:not(.loading)').waitFor();
await eventually(async () => (await count(b)) === 7, 'game restored');
await move(b, 'g8', 'f6'); await ply(8, 'Nf6');
step('reload in mid-game');

await move(w, 'e1', 'h1'); await ply(9, 'O-O');
step('king onto rook castles');

await b.getByRole('button', { name: 'Take back' }).click();
await w.getByText('asks to take back').waitFor();
await w.getByRole('button', { name: 'Accept' }).click();
await eventually(async () => (await count(w)) === 7 && (await count(b)) === 7, 'takeback');
await move(b, 'a7', 'a5'); await ply(8, 'a5');
step('takeback');

// Browsing is local, and a new move does not pull you out of it.
await b.getByRole('button', { name: 'First position' }).click();
await move(w, 'e1', 'g1'); await ply(9, 'O-O');
await b.getByRole('button', { name: 'Back to live' }).click();
assert.equal(await b.locator('[aria-current]').textContent(), 'O-O');
step('browse and return');

// Lose the connection, play while offline, get it back.
b.link.cut = true; // messages vanish, as on a phone that has just lost signal
await move(b, 'a5', 'a4');
assert.equal(await b.locator('[data-ply="10"]').textContent(), 'a4');
b.link.hangUp();
await b.locator('.offline').waitFor();
assert.equal(await count(w), 9);
b.link.cut = false;
await eventually(async () => (await count(w)) === 10, 'move lost with the connection');
await b.locator('.offline').waitFor({ state: 'hidden' });
await ply(10, 'a4');
step('move made while cut off is delivered after reconnecting');

const said = await w.evaluate(() => window.said.filter((s) => /to |castles/.test(s)));
assert.deepEqual(said.map((s) => s.split(' ').slice(0, 2).join(' ')), ['White pawn', 'Black pawn', 'White pawn', 'Black queen', 'White knight', 'Black queen', 'White bishop', 'Black knight', 'White castles', 'Black pawn', 'White castles', 'Black pawn']);
step('every move announced and animated exactly once');

await w.locator('[data-ply="10"]').click(); // typing must work after a button took the focus
await w.keyboard.type('b3'); await w.keyboard.press('Enter'); await ply(11, 'b3');
await move(b, 'a4', 'b3'); await ply(12, 'axb3');
await w.keyboard.type('Na3'); await w.keyboard.press('Enter'); await ply(13, 'Na3');
await move(b, 'b3', 'a2'); await ply(14, 'bxa2');
await w.keyboard.type('Nc4'); await w.keyboard.press('Enter'); await ply(15, 'Nc4');
await move(b, 'a2', 'a1'); assert.equal(await b.locator('.promo').count(), 0); // rook on a1 blocks it
await tap(b, 'a2'); // drop the selection if it is still held
await move(b, 'a2', 'a1');
assert.equal(await count(b), 15);
await b.getByRole('button', { name: 'Draw', exact: true }).click();
await w.getByRole('button', { name: 'Decline' }).click();
await b.getByText('Draw offered').waitFor({ state: 'hidden' });
step('typed moves, draw declined');

await b.getByRole('button', { name: 'Resign' }).click();
await b.getByText('Resign this game?').waitFor();
await b.locator('.notice').getByRole('button', { name: 'Resign' }).click();
await w.locator('.notice.end').getByText('You won').waitFor();
await b.locator('.notice.end').getByText('You lost').waitFor();
const old = w.url();
await w.locator('.notice.end').getByRole('button', { name: 'Rematch' }).click();
await b.locator('.notice.end').getByRole('button', { name: 'Accept' }).click();
for (const p of [w, b]) await eventually(() => p.url() !== old && /game/.test(p.url()), 'rematch');
side.set(w, 'b').set(b, 'w');
for (const p of [w, b]) { await p.locator('.game .stage:not(.loading)').waitFor(); await eventually(async () => (await count(p)) === 0, 'fresh board'); }
step('resign, panel, rematch with colours swapped');

// Promotion, on both input types, including a promotion premove.
let n = 0;
const seq = ['a2a4', 'h7h5', 'a4a5', 'h5h4', 'a5a6', 'h4h3', 'a6b7', 'h3g2', 'b7a8', 'g2h1'];
for (const m of seq) {
  const p = n % 2 ? w : b;
  await eventually(async () => (await count(p)) === n, `ply ${n}`);
  await move(p, m.slice(0, 2), m.slice(2));
  if (n === 8) { await p.locator('.promo').waitFor(); await p.getByRole('button', { name: 'Cancel' }).click(); assert.equal(await count(p), 8); await move(p, 'b7', 'a8'); await p.getByRole('button', { name: 'Knight' }).click(); }
  if (n === 9) { await p.locator('.promo').waitFor(); await p.keyboard.press('r'); }
  n++;
}
await ply(9, 'bxa8=N'); await ply(10, 'gxh1=R');
step('promotion by touch and by key, with cancel');
await b.getByRole('button', { name: 'Resign' }).click();
await b.locator('.notice').getByRole('button', { name: 'Resign' }).click();
await w.locator('.notice.end').waitFor();

// Ten seconds each: tenths, the urgent clock, a loss on time, and a resume banner that knows when to go.
await w.getByRole('button', { name: 'New game' }).first().click();
await b.getByRole('button', { name: 'New game' }).first().click();
w.link.edit = (m) => m.replace('"base":600000,"inc":5000', '"base":10000,"inc":0');
await w.getByRole('button', { name: 'Create open game' }).click();
await w.getByRole('radio', { name: 'White' }).check();
await w.getByRole('button', { name: 'Create game' }).click();
side.set(w, 'w').set(b, 'b');
await b.locator('.row', { hasText: 'Join' }).first().click();
for (const p of [w, b]) { await p.locator('.game .stage:not(.loading)').waitFor(); await eventually(async () => (await count(p)) === 0, 'fresh board'); }
await move(w, 'e2', 'e4'); await eventually(async () => (await count(b)) === 1, 'e4'); await move(b, 'e7', 'e5'); await eventually(async () => (await count(w)) === 2, 'e5');
await w.locator('.me .clock.low.run').waitFor();
await eventually(async () => /^0:0\d\.\d$/.test(await w.locator('.me .clock').textContent()), 'tenths');
if (process.env.SHOT) await w.screenshot({ path: process.env.SHOT });
await b.getByRole('button', { name: 'Back to lobby' }).click();
await b.locator('.resume').waitFor();
await w.locator('.notice.end').getByText('You lost').waitFor();
assert.match(await w.locator('.notice.end').textContent(), /on time/);
assert.equal(await w.locator('.me .clock').textContent(), '0:00.0');
await b.locator('.resume').waitFor({ state: 'hidden' });
step('low clock, loss on time, resume banner');
await w.getByRole('button', { name: 'New game' }).first().click();
await w.locator('.row.past').first().waitFor();
assert.equal(await w.locator('.row.past').count(), 3);
await w.locator('.row.past').first().click();
await w.locator('.page-body').waitFor();
step('history opens review');
for (const x of browsers) await x.close();
console.log(errors.length ? { errors } : 'no page errors');
process.exit(errors.length ? 1 : 0);
