// The page must never stay blank when its files are missing: node tests/recover.mjs <url of a production build>
import * as pw from '@playwright/test';
import assert from 'node:assert/strict';
const url = process.argv[2], b = await pw.chromium.launch();
const text = (p) => p.evaluate(() => document.querySelector('#app').innerText);
const page = async (glob, misses, body = 'Not found', status = 404) => {
  const p = await (await b.newContext()).newPage(); let n = 0;
  await p.addInitScript(() => localStorage.setItem('chess.settings', '{"view":"2d","anim":"off"}'));
  await p.route(glob, (r) => (n++ < misses ? r.fulfill({ status, contentType: 'text/javascript', body }) : r.continue()));
  await p.goto(url); return p;
};
await Promise.all([
  (async () => { for (const f of [/assets\/index-.*\.js/, /assets\/index-.*\.css/]) { const p = await page(f, 2); await p.waitForTimeout(4500); await p.locator('.tile').first().waitFor(); assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('.tiles')).display), 'grid'); } console.log('ok a file missing for a moment'); })(),
  (async () => { const p = await page(/assets\/index-.*\.js/, 99); await p.getByRole('button', { name: 'Reload' }).waitFor({ timeout: 40000 }); console.log('ok a file missing for good:', await text(p)); })(),
  (async () => { const p = await page(/assets\/index-.*\.js/, 99, 'let = = ;', 200); await p.getByRole('button', { name: 'Reload' }).waitFor({ timeout: 5000 }); console.log('ok code the browser cannot run'); })(),
  (async () => { const p = await page('**/none', 0); await p.locator('.tile').first().waitFor(); let miss = 1; await p.route(/assets\/.*\.js/, (r) => (miss-- > 0 ? r.fulfill({ status: 404, body: '' }) : r.continue())); await p.getByRole('link', { name: 'Puzzles' }).click(); await p.locator('.pz-say').waitFor({ timeout: 15000 }); console.log('ok an old tab after a deploy'); })(),
]);
await b.close();
