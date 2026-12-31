// Invite links as people really use them: node tests/invite.mjs <url> [inviterEngine] [friendEngine]
// Works on a local or a deployed server. Every guest is a separate browser profile.
import * as pw from '@playwright/test';
import assert from 'node:assert/strict';
const [url, ea = 'chromium', eb = 'webkit'] = process.argv.slice(2), errors = [];
const [A, B] = await Promise.all([ea, eb].map((e) => pw[e].launch()));
const guest = async (browser, at = url, phone = false) => {
  const c = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 768 }, hasTouch: phone });
  await c.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('chess.settings', JSON.stringify({ view: '2d', anim: 'fast', sound: false })); });
  const p = await c.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.net = { cut: false, hangUp() {} };
  await p.routeWebSocket(/\/ws$/, (ws) => {
    if (p.net.cut) return void ws.close();
    const s = ws.connectToServer();
    p.net.hangUp = () => { p.net.cut = true; ws.close(); s.close(); };
  });
  await p.goto(at);
  return p;
};
const invite = async (p) => {
  await p.locator('.who-am-i b:not(:empty)').waitFor();
  await p.getByRole('button', { name: 'Invite a friend' }).click();
  await p.getByRole('radio', { name: 'White' }).check();
  await p.getByRole('button', { name: 'Create link' }).click();
  return p.locator('.waiting code').innerText();
};
const join = (p) => p.getByRole('button', { name: 'Join game' }).click();
const playing = async (...ps) => { for (const p of ps) { await p.locator('.game .stage:not(.loading)').waitFor(); assert.match(p.url(), /#\/game\//); } };
const type = async (p, san) => { await p.keyboard.type(san); await p.keyboard.press('Enter'); };
const ply = (p, n) => p.locator(`[data-ply="${n}"]`).waitFor();

const scenes = {
  async 'a link preview or app browser that opens the link does not take the seat'() {
    const w = await guest(A), link = await invite(w);
    for (let i = 0; i < 2; i++) { const ghost = await guest(B, link, true); await ghost.waitForTimeout(2000); await ghost.context().close(); }
    assert.match(w.url(), /#?\/?$/, 'the inviter was sent into a game with nobody');
    const f = await guest(B, link, true);
    await join(f);
    await playing(w, f);
    await type(w, 'e4'); await ply(f, 1); await type(f, 'e5'); await ply(w, 2);
    assert.equal(await w.locator('.opp .dot.on').count(), 1);
  },
  async 'the inviter is away in another app when the friend joins, and returns to the board'() {
    const w = await guest(A, url, true), link = await invite(w);
    w.net.hangUp();
    const f = await guest(B, link);
    await join(f);
    await playing(f);
    w.net.cut = false;
    await playing(w);
    await type(w, 'd4'); await ply(f, 1); await type(f, 'd5'); await ply(w, 2);
  },
  async 'the friend loses signal on the invite page and still gets in'() {
    const w = await guest(A), link = await invite(w), f = await guest(B, link, true);
    await f.getByRole('button', { name: 'Join game' }).waitFor();
    f.net.hangUp();
    await f.locator('.offline').waitFor();
    await join(f);
    f.net.cut = false;
    await playing(w, f);
  },
  async 'opening a used link again: the friend returns to the game, a stranger is told it is taken'() {
    const w = await guest(A), link = await invite(w), f = await guest(B, link);
    await join(f);
    await playing(w, f);
    await f.goto('about:blank'); await f.goto(link); await join(f);
    await playing(f);
    const x = await guest(B, link);
    await join(x);
    await x.getByText('That challenge is no longer open.').waitFor();
    const tab = await w.context().newPage();
    await tab.goto(link); await tab.getByRole('button', { name: 'Join game' }).click();
    await playing(tab);
  },
};
const out = await Promise.all(Object.entries(scenes).map(async ([name, run]) => {
  try { await run(); console.log('ok  ', name); return true; } catch (e) { console.log('FAIL', name, '\n    ', String(e.message).split('\n').slice(0, 3).join(' ')); return false; }
}));
if (errors.length) console.log({ errors });
await Promise.all([A.close(), B.close()]);
process.exit(out.every(Boolean) && !errors.length ? 0 : 1);
