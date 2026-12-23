import type { IncomingMessage } from 'node:http';
import { expect, it } from 'vitest';
import { clientIp } from './net.ts';
const ip = (peer: string, xff?: string) => clientIp({ socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': xff } } as unknown as IncomingMessage);
it.each([
  ['direct', '45.127.89.7', '1.2.3.4', '45.127.89.7'],
  ['through Cloudflare and the load balancer', '10.40.13.219', '45.127.89.7, 172.71.202.9', '45.127.89.7'],
  ['a forged entry is ignored', '10.40.13.219', '9.9.9.9, 45.127.89.7, 172.71.202.9', '45.127.89.7'],
  ['IPv6 player', '::ffff:10.0.0.1', '2001:db8:1:2:3:4:5:6, 2606:4700::1', '2001:db8:1:2'],
  ['only our own infrastructure', '10.0.0.1', '172.71.202.9', null],
])('%s', (_n, peer, xff, want) => expect(ip(peer, xff)).toBe(want));
