// Real pointer input on the default 3D board, full animation. node tests/pointer3d.mjs <url> [engine] [outDir]
import * as pw from '@playwright/test';
import assert from 'node:assert/strict';
const [url, engine = 'chromium', out] = process.argv.slice(2), errors = [];
const b = await pw[engine].launch(engine === 'chromium' ? { channel: 'chromium', args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] } : {});
const open = async (width, height, hasTouch) => {
  const p = await (await b.newContext({ viewport: { width, height }, hasTouch })).newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(url);
  await p.locator('.who-am-i b:not(:empty)').waitFor();
  return p;
};
const at = (p, sq) => p.evaluate((sq) => { // middle of the pixels where this square is what you would hit
  const el = document.querySelector('.board3d'), r = el.getBoundingClientRect();
  let x = 0, y = 0, n = 0;
  for (let i = r.left; i < r.right; i += 5) for (let j = r.top; j < r.bottom; j += 5) if (el.board.squareAt(i, j) === sq) { x += i; y += j; n++; }
  return { x: x / n, y: y / n };
}, sq);
const board = (p, k) => p.evaluate((k) => document.querySelector('.board3d').board[k], k);
const tap = async (p, sq, touch) => { const { x, y } = await at(p, sq); await (touch ? p.touchscreen.tap(x, y) : p.mouse.click(x, y)); };
const grab = async (p, from, to, spots) => { const [a, c] = spots ?? [await at(p, from), await at(p, to)]; await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(c.x, c.y, { steps: 6 }); };
const ok = (s) => console.log('ok', engine, s);

const w = await open(1366, 768, false), k = await open(390, 844, true);
const both = (n, san) => Promise.all([w, k].map(async (p) => { const m = p.locator(`[data-ply="${n}"]`); await m.waitFor(); assert.equal((await m.innerText()).trim(), san); }));
await w.getByRole('button', { name: 'Create open game' }).click();
await w.getByRole('radio', { name: 'White' }).check();
await w.getByRole('button', { name: 'Create game' }).click();
await k.locator('.row .go').first().click();
for (const p of [w, k]) await p.locator('.game .stage:not(.loading)').waitFor();

await tap(w, 'e2'); await tap(w, 'e4'); await both(1, 'e4'); ok('mouse tap-tap');
await tap(k, 'd7', true); await tap(k, 'd5', true); await both(2, 'd5'); ok('touch tap-tap from Black\'s side');
if (out) await k.screenshot({ path: `${out}/black-${engine}.png` });
const spots = [await at(k, 'g8'), await at(k, 'f6')]; // finding squares is slow, and the capture will not wait
await grab(w, 'e4', 'd5'); await w.mouse.up(); await both(3, 'exd5'); ok('mouse drag captures');
assert.equal(await board(k, 'animating'), true);
await grab(k, 'g8', 'f6', spots);
assert.deepEqual([await board(k, 'animating'), (await board(k, 'lifted')).includes('g8')], [true, true]);
await k.mouse.up(); await both(4, 'Nf6'); ok('another piece can be picked up and played during a capture');
await tap(w, 'b1'); await tap(w, 'c3'); await both(5, 'Nc3');
await grab(w, 'd5', 'd6'); // White holds the pawn on Black's turn...
await tap(k, 'f6', true); await tap(k, 'd5', true); await both(6, 'Nxd5'); // ...and Black takes it
await w.waitForFunction(() => !document.querySelector('.board3d').board.animating);
const c = await at(w, 'e6');
await w.mouse.move(c.x, c.y, { steps: 4 });
assert.deepEqual(await board(w, 'lifted'), []);
await w.mouse.up(); ok('a piece captured while held lets go, and the enemy piece stays put');
await tap(w, 'c3'); await tap(w, 'd5'); await both(7, 'Nxd5'); ok('play continues');
await k.waitForFunction(() => !document.querySelector('.board3d').board.animating);
await k.getByRole('button', { name: 'Resign' }).click();
await k.locator('.notice').getByRole('button', { name: 'Resign' }).click();
await w.locator('[data-ply="7"]').waitFor();
const t = Date.now();
await Promise.all([w, k].map((p) => p.locator('.notice.end').waitFor()));
console.log(engine, 'end panels after resignation:', Date.now() - t, 'ms');
for (const ms of [50, 250, 600, 900]) {
  await k.goto(`${url}#/bot?level=1&color=w&base=0&inc=0`);
  await k.waitForTimeout(ms);
  await k.goto(`${url}#/`);
}
const t1 = Date.now();
await k.locator('.demo .stage:not(.loading)').waitFor();
console.log(engine, 'lobby board back after', Date.now() - t1, 'ms');
await k.waitForTimeout(800); // anything left over from the abandoned games would show up by now
assert.deepEqual([await k.locator('.demo .stage').getAttribute('data-view'), await k.locator('canvas').count()], ['3d', 1]); // only the lobby's own demo board
ok('leaving while the board loads');
assert.deepEqual(errors, []);
ok('no page errors');
await b.close();
