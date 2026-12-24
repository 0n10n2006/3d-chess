import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import type { Time } from './time.ts';

const PRIVATE = /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd]|fe80)/i;
/** Drops an IPv4-in-IPv6 prefix and any port: 1.2.3.4:567 and [2001:db8::1]:567 both occur behind proxies. */
const plain = (ip: string) => ip.trim().replace(/^\[(.*)\](:\d+)?$/, '$1').replace(/^::ffff:(?=\d+\.)/i, '').replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1');
/** One IPv6 customer owns a whole /64, so only the first four groups count. */
function network(ip: string) {
  if (isIP(ip) !== 6) return ip;
  const [head = '', tail] = ip.toLowerCase().split('::'), left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  if (tail !== undefined) while (left.length + right.length < 8) left.push('0');
  return [...left, ...right].slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}

/** Cloudflare sits in front of the host, so its own address is the last one added. Ranges: cloudflare.com/ips */
const CDN = new BlockList();
for (const range of `173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20
  188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22
  2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32`.split(/\s+/)) {
  const [net, bits] = range.split('/') as [string, string];
  CDN.addSubnet(net, Number(bits), net.includes(':') ? 'ipv6' : 'ipv4');
}
const isCdn = (ip: string) => CDN.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/**
 * The address used for limits, or null when it cannot be known (then no per-address limit applies).
 * x-forwarded-for counts only when the peer is itself on a private network, meaning our own proxy. Proxies append
 * on the right, so we walk from there: past our private hops, past at most one CDN hop, and stop at the next entry.
 * Everything further left could be forged. An entry we cannot use falls back to the CDN's address, never to no limit.
 */
export function clientIp(req: IncomingMessage): string | null {
  const peer = plain(req.socket.remoteAddress ?? '');
  if (peer && !PRIVATE.test(peer)) return network(peer);
  const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map(plain).reverse();
  let i = 0;
  while (i < hops.length && PRIVATE.test(hops[i]!)) i++;
  const edge = hops[i];
  if (!edge || !isIP(edge)) return null;
  if (!isCdn(edge)) return network(edge);
  const client = hops[i + 1];
  return network(client && isIP(client) && !PRIVATE.test(client) ? client : edge);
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
