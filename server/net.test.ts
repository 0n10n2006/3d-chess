import type { IncomingMessage } from 'node:http';
import { expect, it } from 'vitest';
import { clientIp } from './net.ts';
const ip = (peer: string, xff?: string) => clientIp({ socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': xff } } as unknown as IncomingMessage);
it.each([
  ['direct', '45.127.89.7', '1.2.3.4', '45.127.89.7'],
  ['through Cloudflare and the load balancer', '10.40.13.219', '45.127.89.7, 172.71.202.9', '45.127.89.7'],
  ['a forged entry is ignored', '10.40.13.219', '9.9.9.9, 45.127.89.7, 172.71.202.9', '45.127.89.7'],
  ['IPv6 player', '::ffff:10.0.0.1', '2001:db8:1:2:3:4:5:6, 2606:4700::1', '2001:db8:1:2'],
  ['only the CDN is known: still limited', '10.0.0.1', '172.71.202.9', '172.71.202.9'],
  ['a client on Cloudflare cannot choose its address', '10.0.0.1', '9.9.9.9, 2a06:98c0:3600::103, 172.71.202.9', '2a06:98c0:3600:0'],
  ['a compressed IPv6 address still counts by /64', '10.0.0.1', '2001:db8::2, 172.71.202.9', '2001:db8:0:0'],
  ['another spelling of the same /64', '10.0.0.1', '2001:0db8:0:0:5:6:7:8, 172.71.202.9', '2001:db8:0:0'],
  ['ports and brackets', '10.0.0.1', '1.2.3.4, [2001:db8:1:2::5]:443, 172.71.202.9:80', '2001:db8:1:2'],
  ['an unreadable client entry is not skipped', '10.0.0.1', '1.2.3.4, nonsense, 172.71.202.9', '172.71.202.9'],
  ['no header', '10.0.0.1', undefined, null],
])('%s', (_n, peer, xff, want) => expect(ip(peer, xff)).toBe(want));
