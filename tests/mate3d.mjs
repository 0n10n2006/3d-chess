// Real settings (3D, full animation): two guests play to checkmate. node tests/mate3d.mjs <url> <outDir> [engine]
import * as pw from '@playwright/test';
const [url, out, engine = 'chromium'] = process.argv.slice(2), errors = [];
const b = await pw[engine].launch(engine === 'chromium' ? { channel: 'chromium', args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] } : {});
const open = async (width, height) => {
  const p = await (await b.newContext({ viewport: { width, height } })).newPage();
  p.setDefaultTimeout(25000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await p.goto(url);
  await p.locator('.who-am-i b:not(:empty)').waitFor();
  return p;
};
const w = await open(1366, 768), k = await open(390, 844);
await w.getByRole('button', { name: 'Create open game' }).click();
await w.getByRole('radio', { name: 'White' }).check();
await w.getByRole('button', { name: 'Create game' }).click();
await k.locator('.row .go').first().click();
const t0 = Date.now();
for (const p of [w, k]) { await p.locator('.stage:not(.loading)').waitFor(); console.log(engine, 'board shown after', Date.now() - t0, 'ms'); }
let n = 0;
for (const san of ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7']) {
  const p = n % 2 ? k : w;
  await p.keyboard.type(san); await p.keyboard.press('Enter');
  n++;
  for (const q of [w, k]) await q.locator(`[data-ply="${n}"]`).waitFor();
}
const t = Date.now();
await w.waitForTimeout(2600);
await w.screenshot({ path: `${out}/mate-${engine}.png` });
await Promise.all([w, k].map((p) => p.getByRole('button', { name: 'Rematch' }).waitFor()));
console.log(engine, 'end panel after', Date.now() - t, 'ms;', (await w.locator('.notice.end').innerText()).replace(/\s+/g, ' '));
await k.screenshot({ path: `${out}/lost-${engine}.png` });
await k.getByRole('button', { name: 'Review' }).first().click();
await k.waitForTimeout(4000);
await k.screenshot({ path: `${out}/review-${engine}.png` });
console.log(errors.length ? errors : 'no page errors');
await b.close();
process.exit(errors.length ? 1 : 0);
