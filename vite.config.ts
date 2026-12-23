import { defineConfig } from 'vite';
const port = Number(process.env.VITE_PORT ?? 5173), api = `http://localhost:${process.env.PORT ?? 8080}`;
export default defineConfig({
  server: { port, strictPort: true, proxy: { '/ws': { target: api, ws: true } } },
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts', 'server/**/*.test.ts', 'src/**/*.test.ts'] },
} as never);
