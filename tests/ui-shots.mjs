// Screenshots of the real app: node tests/ui-shots.mjs <outDir> [chromium|webkit] [2d]
// Needs the server (PORT=8201) and vite (VITE_PORT=5201). Logs which board view was drawn.
import * as pw from '@playwright/test';
import { mkdirSync } from 'node:fs';
const [out, engine = 'chromium', flat] = process.argv.slice(2), url = `http://localhost:${process.env.VITE_PORT ?? 5201}/`;
mkdirSync(out, { recursive: true });
const b = await pw[engine].launch(), errors = [];
for (const [w, h] of [[390, 844], [844, 390], [1366, 768], [360, 640]]) {
  const open = async () => {
    const c = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000 });
    await c.addInitScript((flat) => localStorage.setItem('chess.settings', JSON.stringify({ view: flat ? '2d' : '3d', anim: 'fast', quality: 'low' })), flat);
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await p.goto(url);
    await p.locator('.who-am-i b:not(:empty)').waitFor();
    return p;
  };
  const shot = (p, name) => p.screenshot({ path: `${out}/${engine}-${w}x${h}-${name}.png` });
  const x = await open(), y = await open();
  await y.getByRole('button', { name: 'Create open game' }).click();
  await y.getByRole('switch', { name: 'Rated' }).uncheck();
  await y.getByRole('radio', { name: 'White' }).check();
  await shot(y, 'setup');
  await y.getByRole('button', { name: 'Create game' }).click();
  await y.locator('.waiting').waitFor();
  await x.locator('.row .go').first().waitFor();
  await shot(x, 'lobby');
  await x.locator('.row .go').first().click();
  for (const p of [x, y]) await p.locator('.game .stage:not(.loading)').waitFor({ timeout: 60000 });
  const type = async (p, san, n) => {
    await p.keyboard.type(san); await p.keyboard.press('Enter');
    for (const q of [x, y]) await q.locator(`[data-ply="${n}"]`).waitFor();
  };
  let n = 0;
  for (const san of ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3', 'Qa5']) await type(n % 2 ? x : y, san, ++n);
  await y.waitForTimeout(700);
  await shot(y, 'game');
  await x.getByRole('button', { name: 'Draw' }).click();
  await y.getByText('offers a draw').waitFor();
  await shot(y, 'offer');
  await y.getByRole('button', { name: 'More' }).click();
  await shot(y, 'more');
  await y.getByRole('dialog').getByRole('button', { name: 'Settings' }).click();
  await shot(y, 'settings');
  await y.keyboard.press('Escape');
  await y.getByRole('button', { name: 'Accept' }).click();
  await y.locator('.notice.end').waitFor({ timeout: 20000 });
  await shot(y, 'end');
  console.log(engine, `${w}x${h}`, 'view', await y.locator('.game .stage').getAttribute('data-view'), 'overflow', await y.evaluate(() => document.documentElement.scrollWidth - innerWidth));
  await x.context().close(); await y.context().close();
}
await b.close();
console.log(errors.length ? { errors: [...new Set(errors)] } : 'no errors');
process.exit(errors.length ? 1 : 0);
