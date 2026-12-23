import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
const port = Number(process.env.VITE_PORT ?? 5173), api = `http://localhost:${process.env.PORT ?? 8080}`;

/** Serves Stockfish at /engine/ in development and copies it, with its licence, into dist/engine. */
function engine(): Plugin {
  const from = 'node_modules/stockfish/', name = 'stockfish-19-lite-single';
  const { version } = JSON.parse(readFileSync(`${from}package.json`, 'utf8')) as { version: string };
  const files: Record<string, [type: string, read: () => string | Buffer]> = {
    [`${name}.js`]: ['text/javascript', () => readFileSync(`${from}bin/${name}.js`)],
    [`${name}.wasm`]: ['application/wasm', () => readFileSync(`${from}bin/${name}.wasm`)],
    // Stockfish reports a failed download or a lack of memory only as an unhandled rejection, which a page never hears about.
    'worker.js': ['text/javascript', () => `addEventListener('unhandledrejection', (e) => postMessage('failed ' + e.reason));\nimportScripts('${name}.js');\n`],
    'COPYING.txt': ['text/plain; charset=utf-8', () => readFileSync(`${from}Copying.txt`)],
    'SOURCE.txt': ['text/plain; charset=utf-8', () => `Stockfish.js ${version}, unmodified, GPL-3.0 (see COPYING.txt).\nSource code: https://github.com/nmrugg/stockfish.js/tree/v${version}\n`],
  };
  return {
    name: 'engine',
    configureServer(server) {
      server.middlewares.use('/engine', (req, res, next) => {
        const f = files[(req.url ?? '').split('?')[0]!.slice(1)];
        if (!f) return next();
        res.setHeader('content-type', f[0]);
        res.end(f[1]());
      });
    },
    generateBundle() {
      for (const [n, [, read]] of Object.entries(files)) this.emitFile({ type: 'asset', fileName: `engine/${n}`, source: read() });
    },
  };
}

export default defineConfig({
  plugins: [engine()],
  server: { port, strictPort: true, proxy: { '/ws': { target: api, ws: true } } },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts', 'server/**/*.test.ts', 'src/**/*.test.ts'] },
} as never);
