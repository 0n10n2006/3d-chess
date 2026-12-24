import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml',
  wasm: 'application/wasm', glb: 'model/gltf-binary', nnue: 'application/octet-stream',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  hdr: 'application/octet-stream', ktx2: 'image/ktx2', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', webm: 'video/webm', mp4: 'video/mp4',
};
const COMPRESS = /^(text\/|application\/(json|manifest|wasm)|image\/svg|model\/)/;
const MAX_COMPRESS = 20 * 1024 * 1024;
const br = promisify(brotliCompress), gz = promisify(gzip);

export function staticHandler(dist: string) {
  const root = path.resolve(dist);
  const packed = new Map<string, { tag: string; body: Promise<Buffer> }>(); // by encoding and file

  /** The file for a URL path, or null if it is missing or outside `dist`. */
  async function find(url: string) {
    if (/[\0\\:]/.test(url) || url.split('/').some((s) => s.startsWith('.'))) return null;
    const file = path.join(root, url);
    if (file !== root && !file.startsWith(root + path.sep)) return null;
    const s = await stat(file).catch(() => null);
    return s?.isFile() ? { file, size: s.size, tag: `${s.size.toString(36)}-${Math.round(s.mtimeMs).toString(36)}` } : null;
  }

  function compressed(file: string, tag: string, enc: 'br' | 'gzip') {
    const key = `${enc}:${file}`, hit = packed.get(key);
    if (hit?.tag === tag) return hit.body;
    const body = readFile(file).then((b) => (enc === 'br' ? br(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }) : gz(b)));
    body.catch(() => packed.delete(key));
    packed.set(key, { tag, body });
    return body;
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    // Without no-store the CDN tells browsers to remember a miss for hours, and a miss is normal while a deploy swaps servers.
    const fail = (code: number, text: string) => res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(text);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Method not allowed');
    let url: string;
    try { url = decodeURIComponent(req.url!.split(/[?#]/)[0]!); } catch { return fail(400, 'Bad request'); }
    const isRoute = !/\.[^/]*$/.test(url);
    if (url.endsWith('/')) url += 'index.html';
    const found = await find(url) ?? (!isRoute ? null : await find('/index.html'));
    if (!found) return fail(404, 'Not found');

    const type = TYPES[path.extname(found.file).slice(1).toLowerCase()] ?? 'application/octet-stream';
    const accepts = String(req.headers['accept-encoding'] ?? '');
    const enc = found.size < 1024 || found.size > MAX_COMPRESS || !COMPRESS.test(type) ? null
      : /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
    const etag = `W/"${found.tag}"`;
    const headers: Record<string, string | number> = {
      'content-type': type, etag, vary: 'accept-encoding', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
      // Only files Vite names by content hash may be kept forever; the rest revalidate with the ETag.
      'cache-control': url.startsWith('/assets/') && !type.startsWith('text/html') ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
    if (enc) {
      const body = await compressed(found.file, found.tag, enc);
      res.writeHead(200, { ...headers, 'content-encoding': enc, 'content-length': body.length });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    res.writeHead(200, { ...headers, 'content-length': found.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(found.file).on('error', () => res.destroy()).pipe(res);
  };
}
