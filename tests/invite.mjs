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
    p.net.sockets = (p.net.sockets ?? 0) + 1;
    ws.onMessage((m) => { if (!p.net.muted) s.send(m); }); // muted: a dead connection nobody has noticed yet
    s.onMessage((m) => { if (!p.net.muted) ws.send(m); });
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
const playing = async (...ps) => { for (const p of ps) { await p.locator('.game .stage:not(.loading)').waitFor(); await p.locator('.opp .name:not(:empty)').waitFor(); assert.match(p.url(), /#\/game\//); } };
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
    await f.goto('about:blank'); await f.goto(link);
    await playing(f);
    const x = await guest(B, link);
    await join(x);
    await x.getByText('That challenge is no longer open.').waitFor();
    const tab = await w.context().newPage();
    await tab.goto(link);
    await playing(tab);
  },
  async 'the inviter reloads after the friend joined and lands on the board, not in the lobby'() {
    const w = await guest(A, url, true), link = await invite(w), f = await guest(B, link);
    w.net.hangUp();
    await join(f);
    await playing(f);
    w.net.cut = false;
    await w.goto('about:blank'); await w.goto(url);
    await playing(w);
    if (process.env.SHOTS) await w.screenshot({ path: `${process.env.SHOTS}/first-move.png` });
  },
  async 'an invite never opens some other game, and a full stop after a link does no harm'() {
    const x = await guest(A), f = await guest(B, await invite(x), true);
    await join(f);
    await playing(x, f);
    const old = f.url(), y = await guest(A), link = await invite(y);
    await f.goto('about:blank'); await f.goto(link + '.');
    await join(f);
    await f.getByText('Finish your current game first.').waitFor();
    await f.getByRole('button', { name: 'Resume your game' }).click();
    await playing(f);
    assert.equal(f.url(), old);
    await f.getByRole('button', { name: 'Abort' }).click();
    await f.locator('.notice.end').waitFor();
    await f.goto('about:blank'); await f.goto(link + '.');
    await join(f);
    await playing(y, f);
    await f.goto('about:blank'); await f.goto(y.url() + '.');
    await playing(f);
  },
  async 'a search cancelled while cut off stays cancelled, one that was not goes on'() {
    const w = await guest(A), k = await guest(B);
    for (const p of [w, k]) await p.locator('.who-am-i b:not(:empty)').waitFor();
    const tile = (p) => p.locator('.tile', { hasText: '15+10' });
    await tile(w).click();
    await w.getByText('Looking for an opponent').waitFor();
    w.net.hangUp();
    await w.locator('.offline').waitFor();
    await w.locator('.waiting').getByRole('button', { name: 'Cancel' }).click();
    await w.locator('.waiting').waitFor({ state: 'hidden' });
    await tile(k).click();
    await k.getByText('Looking for an opponent').waitFor();
    w.net.cut = false;
    await w.locator('.offline').waitFor({ state: 'hidden' });
    await w.waitForTimeout(2000);
    for (const p of [w, k]) assert.doesNotMatch(p.url(), /game/);
    k.net.hangUp();
    await k.locator('.offline').waitFor();
    await tile(w).click();
    await w.getByText('Looking for an opponent').waitFor();
    k.net.cut = false;
    await playing(w, k);
  },
  async 'buttons pressed on a dead connection: a cancel still counts, a lost search or invite is reported'() {
    const w = await guest(A), k = await guest(B);
    for (const p of [w, k]) await p.locator('.who-am-i b:not(:empty)').waitFor();
    const tile = (p) => p.locator('.tile', { hasText: '3+2' });
    const back = async () => { w.net.hangUp(); w.net.muted = false; await w.locator('.offline').waitFor(); w.net.cut = false; await w.locator('.offline').waitFor({ state: 'hidden' }); };
    await tile(w).click();
    await w.getByText('Looking for an opponent').waitFor();
    w.net.muted = true;
    await w.locator('.waiting').getByRole('button', { name: 'Cancel' }).click();
    await w.locator('.waiting').waitFor({ state: 'hidden', timeout: 1000 });
    w.net.hangUp();
    await k.waitForTimeout(500);
    await tile(k).click();
    await k.getByText('Looking for an opponent').waitFor();
    await back();
    await w.waitForTimeout(2000);
    for (const p of [w, k]) assert.doesNotMatch(p.url(), /game/);
    assert.equal(await w.locator('.waiting').isVisible(), false);
    w.net.muted = true;
    await w.getByRole('button', { name: 'Invite a friend' }).click();
    await w.getByRole('button', { name: 'Create link' }).click();
    await back();
    await w.getByText('Check that your last action went through').waitFor();
    // Cancel one search and press another tile: the first must not come back.
    await k.locator('.waiting').getByRole('button', { name: 'Cancel' }).click();
    await tile(w).click();
    await w.getByText('Looking for an opponent').waitFor();
    w.net.muted = true;
    await w.locator('.waiting').getByRole('button', { name: 'Cancel' }).click();
    await w.waitForTimeout(900);
    await w.locator('.tile', { hasText: '10+0' }).click();
    await back();
    await w.waitForTimeout(1500);
    assert.equal(await w.locator('.waiting').isVisible(), false);
  },
  async 'cancelling in one tab, cut off, leaves a newer invite from another tab alone'() {
    const w = await guest(A);
    await w.locator('.who-am-i b:not(:empty)').waitFor();
    await w.locator('.tile', { hasText: '2+1' }).click();
    await w.getByText('Looking for an opponent').waitFor();
    w.net.hangUp();
    await w.locator('.offline').waitFor();
    await w.locator('.waiting').getByRole('button', { name: 'Cancel' }).click();
    const tab = await w.context().newPage();
    tab.setDefaultTimeout(15000);
    await tab.goto(url);
    const link = await invite(tab);
    w.net.cut = false;
    await w.getByText('Your invite is ready').waitFor();
    await w.waitForTimeout(500);
    const f = await guest(B, link);
    await join(f);
    await playing(tab, f);
  },
  async 'a connection that drops as soon as it is made comes back quickly'() {
    await Promise.all([A, B].map(async (browser) => {
      const p = await guest(browser);
      await p.locator('.who-am-i b:not(:empty)').waitFor();
      p.net.hangUp();
      await p.waitForTimeout(3400);
      p.net.cut = false;
      const t = Date.now();
      await p.locator('.offline').waitFor({ state: 'hidden' });
      assert.ok(Date.now() - t < 9000, `took ${Date.now() - t} ms`); // the retry due then is at most 4 s away; the rest is for a busy computer
    }));
  },
  async 'a connection that falls silent before the welcome is given up'() {
    await Promise.all([A, B].map(async (browser) => {
      const p = await guest(browser);
      await p.locator('.who-am-i b:not(:empty)').waitFor();
      await p.waitForTimeout(1000);
      p.net.hangUp();
      const had = p.net.sockets;
      p.net.muted = true;
      p.net.cut = false;
      while (p.net.sockets === had) await p.waitForTimeout(50);
      await p.waitForTimeout(500);
      p.net.muted = false; // the network is back, but this socket has already swallowed our hello
      await p.locator('.offline').waitFor({ state: 'hidden', timeout: 20000 }); // 10 s to give up, 1 s to retry
    }));
  },
  async 'a double tap on an open game starts it once, with nothing on top of the board'() {
    const w = await guest(A), f = await guest(B, url, true);
    await w.locator('.who-am-i b:not(:empty)').waitFor();
    await w.getByRole('button', { name: 'Create open game' }).click();
    await w.getByRole('radio', { name: 'White' }).check();
    await w.getByRole('button', { name: 'Create game' }).click();
    const name = await w.locator('.who-am-i span').innerText();
    await f.locator('.row', { hasText: name }).dblclick();
    await playing(w, f);
    await f.waitForTimeout(800);
    assert.equal(await f.locator('.missing').count(), 0);
  },
  async 'offline: chat text is kept, a resignation is not swallowed, a premove survives, a rematch is not missed'() {
    const w = await guest(A), link = await invite(w), f = await guest(B, link);
    await join(f);
    await playing(w, f);
    await type(w, 'e4'); await ply(f, 1); await type(f, 'e5'); await ply(w, 2); await type(w, 'Nf3'); await ply(f, 3);
    w.net.hangUp();
    await w.locator('.offline').waitFor();
    await w.getByLabel('Message').fill('hello'); await w.keyboard.press('Enter');
    await w.getByText('You are offline, so that was not sent').first().waitFor();
    assert.equal(await w.getByLabel('Message').inputValue(), 'hello');
    await w.getByRole('button', { name: 'Resign' }).click();
    await w.locator('.notice').getByRole('button', { name: 'Resign' }).click();
    await w.getByText('You are offline, so that was not sent').first().waitFor();
    const at = async (sq) => { const r = await w.locator('.b2:not(.mini)').boundingBox(), u = r.width / 8; return [r.x + (sq.charCodeAt(0) - 96.5) * u, r.y + (8.5 - sq[1]) * u]; };
    await w.mouse.click(...await at('f1')); await w.mouse.click(...await at('c4'));
    assert.equal(await w.locator('.under .pre').count(), 2);
    await type(f, 'Nc6');
    w.net.cut = false;
    await ply(f, 5);
    await w.getByRole('button', { name: 'Resign' }).click();
    await w.locator('.notice').getByRole('button', { name: 'Resign' }).click();
    for (const p of [w, f]) await p.locator('.notice.end').waitFor();
    const old = w.url();
    await w.getByRole('button', { name: 'Rematch' }).first().click();
    await f.getByRole('button', { name: 'Accept' }).waitFor();
    w.net.muted = true; // the phone falls silent: the server still believes it is there
    await f.getByRole('button', { name: 'Accept' }).click();
    await f.waitForURL((u) => String(u) !== old);
    w.net.hangUp(); w.net.muted = w.net.cut = false;
    await w.waitForURL((u) => String(u) !== old);
    assert.equal(w.url(), f.url());
  },
};
const out = await Promise.all(Object.entries(scenes).map(async ([name, run]) => {
  try { await run(); console.log('ok  ', name); return true; } catch (e) { console.log('FAIL', name, '\n    ', String(e.message).split('\n').slice(0, 3).join(' ')); return false; }
}));
if (errors.length) console.log({ errors });
await Promise.all([A.close(), B.close()]);
process.exit(out.every(Boolean) && !errors.length ? 0 : 1);
