// Film strip of a sandbox scene: node tests/shoot.mjs <scene> <out.png> [frames=6] [engine] [w] [h]
// Steps the animation by hand, so the result does not depend on how fast this machine renders.
import * as pw from '@playwright/test';
const [scene, out, frames = 6, engine = 'chromium', w = 640, h = 480] = process.argv.slice(2);
const b = await pw[engine].launch(), p = await b.newPage({ viewport: { width: +w, height: +h } }), errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await p.goto(`http://localhost:${process.env.VITE_PORT ?? 5173}/sandbox.html`);
await p.waitForSelector('html[data-ready]', { state: 'attached', timeout: 30000 });
const url = await p.evaluate(async ([scene, frames]) => {
  const { board, play } = window.sandbox, src = document.querySelector('canvas');
  document.querySelector('#bar').remove();
  const raf = () => new Promise((r) => requestAnimationFrame(r)), step = board.step.bind(board);
  await raf(); await raf();
  board.step = () => {}; // freeze real time
  const measure = () => { play(scene); let t = 0; while (board.animating && t < 20) { step(1 / 60); t += 1 / 60; } return t; };
  const total = measure();
  play(scene);
  const cols = Math.min(3, frames), sheet = document.createElement('canvas'), g = sheet.getContext('2d');
  sheet.width = cols * innerWidth; sheet.height = Math.ceil(frames / cols) * innerHeight;
  let t = 0;
  for (let i = 0; i < frames; i++) {
    const until = (total * i) / Math.max(1, frames - 1);
    while (t < until) { step(1 / 60); t += 1 / 60; }
    await new Promise((r) => requestAnimationFrame(() => { // runs after the board's own frame callback
      const x = (i % cols) * innerWidth, y = Math.floor(i / cols) * innerHeight;
      g.drawImage(src, x, y, innerWidth, innerHeight); g.fillStyle = '#fff'; g.font = '16px sans-serif'; g.fillText(`${t.toFixed(2)}s / ${total.toFixed(2)}s`, x + 8, y + 20); r();
    }));
  }
  return { png: sheet.toDataURL(), total, stats: board.stats };
}, [scene, +frames]);
(await import('node:fs')).writeFileSync(out, Buffer.from(url.png.split(',')[1], 'base64'));
console.log(engine, scene, 'duration', url.total.toFixed(2), url.stats, errors.length ? { errors } : 'no errors');
await b.close();
process.exit(errors.length ? 1 : 0);
