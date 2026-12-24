// The lobby must fit every screen: no sideways scroll, no clipped controls. node tests/lobby-fit.mjs [url]
import * as pw from '@playwright/test';
const b = await pw.chromium.launch(), url = process.argv[2] ?? 'http://localhost:5173/';
const p = await b.newPage();
await p.addInitScript(() => localStorage.setItem('chess.settings', '{"view":"2d","anim":"off"}'));
await p.goto(url);
await p.locator('.who-am-i b:not(:empty)').waitFor();
let bad = 0;
for (const [width, height] of [[320, 568], [360, 640], [390, 844], [430, 932], [667, 375], [844, 390], [768, 1024], [1024, 700], [1366, 768], [1920, 1080]]) {
  await p.setViewportSize({ width, height });
  const out = await p.evaluate(() => {
    const over = [...document.querySelectorAll('.tile b, .tile span, .ways .btn, .more-ways .link, .mast > *, .demo-cap > *')].filter((e) => {
      const r = e.getBoundingClientRect(), box = (e.closest('.tile') ?? document.documentElement).getBoundingClientRect();
      return r.left < box.left - 0.5 || r.right > box.right + 0.5 || (e.closest('.tile') && (r.top < box.top || r.bottom > box.bottom)) || (e.matches('.btn') && e.scrollWidth > e.clientWidth);
    }).map((e) => e.textContent || e.className);
    return { scroll: document.documentElement.scrollWidth - innerWidth, over };
  });
  const fail = out.scroll > 0 || out.over.length;
  bad += fail ? 1 : 0;
  console.log(fail ? 'FAIL' : 'ok', `${width}x${height}`, fail ? out : '');
}
await b.close();
process.exit(bad ? 1 : 0);
