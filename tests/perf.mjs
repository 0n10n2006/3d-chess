// Real-GPU frame times in the sandbox: node tests/perf.mjs [width] [height] [dpr] [cpuSlowdown]
import * as pw from '@playwright/test';
const [w = 390, h = 844, dpr = 3, slow = 1] = process.argv.slice(2).map(Number);
const b = await pw.chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
if (slow > 1) await (await p.context().newCDPSession(p)).send('Emulation.setCPUThrottlingRate', { rate: slow });
await p.goto(`http://localhost:${process.env.VITE_PORT ?? 5173}/sandbox.html`);
await p.waitForSelector('html[data-ready]', { state: 'attached', timeout: 30000 });
await p.waitForTimeout(2500);
const r = await p.evaluate(async () => {
  const { board, play } = window.sandbox, out = {};
  const gl = document.createElement('canvas').getContext('webgl2');
  out.gpu = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  const sample = (go, ms) => new Promise((done) => {
    const f = []; let last, t0;
    const tick = (t) => { if (last) f.push(t - last); else { t0 = t; go(); } last = t; t - t0 < ms ? requestAnimationFrame(tick) : done(f); };
    requestAnimationFrame(tick);
  });
  const sum = (f) => { f.sort((a, b) => a - b); return `median ${f[f.length >> 1].toFixed(1)} p95 ${f[Math.floor(f.length * 0.95)].toFixed(1)} worst ${f.at(-1).toFixed(0)} ms`; };
  out['full board idle'] = sum(await sample(() => {}, 1500));
  for (const s of ['cap-nq', 'cap-qr', 'castle-k', 'promote', 'mate']) out[s] = sum(await sample(() => play(s), s === 'mate' ? 4500 : 1800));
  out.stats = JSON.stringify(board.stats);
  return out;
});
console.log(`${w}x${h}@${dpr} cpu/${slow}`, r);
await b.close();
