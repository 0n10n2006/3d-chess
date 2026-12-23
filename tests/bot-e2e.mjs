// Plays a whole game against the computer in a real browser: node tests/bot-e2e.mjs [url] [engine] [w] [h] [screenshot folder]
// Covers takeback while it thinks, a refresh in mid-game, the end, and a failed engine download.
import * as pw from '@playwright/test';
import { Chess } from 'chess.js';
const [url = 'http://localhost:5173', engine = 'chromium', w = 390, h = 844, dir] = process.argv.slice(2);
const b = await pw[engine].launch(), ctx = await b.newContext({ viewport: { width: +w, height: +h } });
await ctx.addInitScript(() => localStorage.setItem('chess.settings', JSON.stringify({ view: '2d', anim: 'off', sound: false })));
const p = await ctx.newPage(), bad = [];
let workers = 0;
p.on('pageerror', (e) => bad.push(e.message));
p.on('worker', (x) => { workers++; x.on('close', () => { workers--; }); });
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', engine, w, name); if (!ok) bad.push(name); };
const shot = (n) => dir && p.screenshot({ path: `${dir}/bot-${engine}-${w}-${n}.png` });
const sans = () => p.$$eval('.moves [data-ply]', (l) => l.map((x) => x.textContent));
const until = async (n) => { await p.waitForFunction((k) => document.querySelectorAll('.moves [data-ply]').length >= k || document.querySelector('.notice.end'), n, { timeout: 15000 }); return sans(); };
const type = async (san) => { await p.keyboard.type(san.replace(/[+#]/g, '')); await p.keyboard.press('Enter'); };
const over = () => p.locator('.notice.end').count();

await p.goto(`${url}/#/bot?level=8&color=w&base=60000&inc=0`);
await p.waitForSelector('.act:has-text("Abort")');
await type('e4');
await p.click('.act:has-text("Take back")');
await p.waitForTimeout(1500);
check('takeback while it thinks', !(await sans()).length);
let list = [];
while (list.length < 300 && !(await over())) {
  const c = new Chess();
  for (const s of list) c.move(s);
  const all = c.moves({ verbose: true });
  if (!all.length) break;
  // Greedy and forgetful, so that the game ends by mate before long.
  const value = (m) => (m.san.includes('#') ? 99 : m.captured ? 'pnbrq'.indexOf(m.captured) + 2 : 0) + Math.random();
  await type(all.sort((x, y) => value(y) - value(x))[0].san);
  list = await until(list.length + 2);
  if (list.length === 8) {
    const clock = await p.textContent('.me .clock');
    await p.reload();
    check(`refresh keeps the game (${clock} then ${await p.textContent('.me .clock')})`, (await until(8)).join() === list.join());
    await shot('refreshed');
  }
}
await p.waitForSelector('.notice.end', { timeout: 20000 });
await shot('end');
check(`finished after ${list.length} plies: ${(await p.textContent('.notice.end .text')).trim()}`, list.length > 8);
check(`one engine running (${workers})`, workers === 1);

// Fresh browser storage and no engine file: the player must be told.
const c2 = await b.newContext(), q = await c2.newPage();
await c2.route('**/*.wasm', (r) => r.abort());
await q.goto(`${url}/#/bot?level=1&color=b&base=0&inc=0`);
check('missing engine is reported', await q.waitForSelector('.toast:has-text("engine")', { timeout: 15000 }).then(() => true, () => false));
console.log(bad.length ? { bad } : 'all good');
await b.close();
process.exit(bad.length ? 1 : 0);
