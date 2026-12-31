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
  (async () => { // signal lost while a part of the app loads: keep the page and say so, never the browser's own error page
    const p = await page('**/none', 0); await p.locator('.who-am-i b:not(:empty)').waitFor();
    await p.route(/./, (r) => r.abort('internetdisconnected'));
    await p.getByRole('link', { name: 'Puzzles' }).click(); await p.getByText('Check your connection').waitFor({ timeout: 5000 }); await p.waitForTimeout(3000);
    assert.match(await text(p), /did not load/); await p.unroute(/./); await p.getByRole('button', { name: 'Back to lobby' }).click(); await p.locator('.tile').first().waitFor(); console.log('ok signal lost while loading a page');
  })(),
  (async () => { // the Reload button must work without storage too
    const p = await (await b.newContext()).newPage(); let out = true;
    await p.addInitScript(() => { for (const k of ['localStorage', 'sessionStorage']) Object.defineProperty(window, k, { get() { throw new DOMException('blocked', 'SecurityError'); } }); });
    await p.route(/assets\/index-.*\.js/, (r) => (out ? r.fulfill({ status: 404, body: '' }) : r.continue()));
    await p.goto(url); await p.getByRole('button', { name: 'Reload' }).waitFor({ timeout: 5000 }); out = false;
    await p.getByRole('button', { name: 'Reload' }).click(); await p.locator('.tile').first().waitFor({ timeout: 5000 }); console.log('ok Reload with storage blocked');
  })(),
  ...[['signal lost', (r) => r.abort('internetdisconnected')], ['host answers 502', (r) => r.fulfill({ status: 502, body: 'Bad Gateway' })]].map(async ([name, down]) => { // right after the page itself arrived
    const p = await (await b.newContext()).newPage(); let out = true, loads = 0;
    await p.addInitScript(() => localStorage.setItem('chess.settings', '{"view":"2d","anim":"off"}'));
    await p.route(/./, (r) => (out && !(r.request().isNavigationRequest() && loads++ === 0) ? down(r) : r.continue()));
    await p.goto(url); await p.getByText('Cannot reach the game').waitFor({ timeout: 6000 }); await p.waitForTimeout(3000);
    assert.match(await text(p), /Cannot reach the game/); out = false; await p.locator('.tile').first().waitFor({ timeout: 10000 }); console.log('ok first visit,', name);
  }),
]);
await b.close();
