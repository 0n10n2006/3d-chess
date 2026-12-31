// A real game on a deployed site, surviving a server restart: node tests/live.mjs <url> <engineA> <engineB> [--restart]
// With --restart it waits (up to 9 minutes) for the server to go away and come back in mid-game.
import * as pw from '@playwright/test';
import assert from 'node:assert/strict';
const [url, ea = 'chromium', eb = 'webkit', restart] = process.argv.slice(2), errors = [], t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
const drops = [];
const open = async (engine, width, height) => {
  const p = await (await (await pw[engine].launch()).newContext({ viewport: { width, height } })).newPage();
  p.setDefaultTimeout(30000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('websocket', (ws) => ws.on('close', () => drops.push(Date.now())));
  await p.addInitScript(() => localStorage.setItem('chess.settings', JSON.stringify({ view: '2d', anim: 'fast', sound: false })));
  await p.goto(url);
  await p.locator('.who-am-i b:not(:empty)').waitFor();
  return p;
};
const [w, k] = await Promise.all([open(ea, 1366, 768), open(eb, 390, 844)]);
log('both connected');
await w.getByRole('button', { name: 'Invite a friend' }).click();
await w.getByRole('switch', { name: 'Rated' }).check();
await w.getByRole('radio', { name: 'White' }).check();
await w.getByRole('button', { name: 'Create link' }).click();
await k.goto(await w.locator('.waiting code').innerText());
await k.getByRole('button', { name: 'Join game' }).click();
for (const p of [w, k]) await p.locator('.act:has-text("Abort")').waitFor(); // the game itself has arrived
let n = 0;
const play = async (sans) => {
  for (const san of sans) {
    const p = n % 2 ? k : w, q = n % 2 ? w : k, t = Date.now();
    await p.keyboard.type(san); await p.keyboard.press('Enter');
    await q.locator(`[data-ply="${++n}"]`).waitFor();
    log(san, 'reached the other player in', Date.now() - t, 'ms');
  }
};
await play(['e4', 'e5', 'Bc4', 'Nc6']);
if (restart) {
  log('READY FOR RESTART');
  const from = Date.now();
  while (!drops.some((d) => d > from)) { assert.ok(Date.now() - from < 540000, 'the server never restarted'); await w.waitForTimeout(500); }
  log('connection dropped');
  for (const p of [w, k]) { await p.waitForTimeout(3000); await p.locator('.offline').waitFor({ state: 'hidden', timeout: 120000 }); }
  for (const p of [w, k]) { await p.reload(); await p.locator('[data-ply="4"]').waitFor(); }
  log('game restored; clocks', await w.locator('.clock').allInnerTexts());
}
await play(['Qh5', 'Nf6', 'Qxf7']);
for (const p of [w, k]) await p.locator('.notice.end').waitFor();
log((await w.locator('.notice.end .text').innerText()).replace(/\s+/g, ' '), '|', (await k.locator('.notice.end .text').innerText()).replace(/\s+/g, ' '));
await w.goto(url); await w.locator('.row.past').first().waitFor();
await w.waitForFunction(() => document.querySelector('.who-am-i b').textContent === '1216');
log('rating and history saved');
assert.deepEqual(errors, []);
log('all good');
process.exit(0);
