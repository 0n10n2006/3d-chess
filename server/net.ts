import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { Time } from './time.ts';

const PRIVATE = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80)/i;
const plain = (ip: string) => ip.trim().replace(/^::ffff:/i, '').replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1');

/**
 * The address used for limits, or null when it cannot be known (then no per-address limit applies).
 * x-forwarded-for counts only when the peer is itself on a private network, meaning our own proxy. The proxy
 * appends on the right, so the last public entry is the real one and anything a client forged sits to its left.
 */
export function clientIp(req: IncomingMessage): string | null {
  const peer = plain(req.socket.remoteAddress ?? '');
  let ip: string | undefined = peer;
  if (!peer || PRIVATE.test(peer)) {
    ip = String(req.headers['x-forwarded-for'] ?? '').split(',').map(plain).reverse().find((a) => isIP(a) && !PRIVATE.test(a));
  }
  if (!ip) return null;
  return isIP(ip) === 6 ? ip.split(':').slice(0, 4).join(':') : ip; // one IPv6 customer owns a whole /64
}

/** Browsers always send Origin, and pages cannot forge Host or X-Forwarded-Host. Ports and scheme change behind proxies. */
export function sameOrigin(req: IncomingMessage): boolean {
  const { origin } = req.headers;
  if (origin === undefined) return true; // not a browser
  const name = (url: string) => { try { return new URL(url).hostname; } catch { return null; } };
  const from = name(origin);
  const hosts = [req.headers.host, ...String(req.headers['x-forwarded-host'] ?? '').split(',')];
  return !!from && hosts.some((h) => h && name(`http://${h.trim()}`) === from);
}

export class Bucket {
  private left: number;
  private at: number;
  private readonly size: number;
  private readonly perSec: number;
  private readonly time: Time;
  constructor(time: Time, size: number, perSec: number) {
    this.time = time; this.size = size; this.perSec = perSec;
    this.left = size; this.at = time.now();
  }
  private refill() {
    const now = this.time.now();
    this.left = Math.min(this.size, this.left + ((now - this.at) / 1000) * this.perSec);
    this.at = now;
  }
  take(): boolean {
    this.refill();
    if (this.left < 1) return false;
    this.left--;
    return true;
  }
  get full() { this.refill(); return this.left >= this.size; }
}
