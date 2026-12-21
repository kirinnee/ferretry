import { expect, it } from 'bun:test';
import { ipNetwork } from '../../src/ip-network.ts';

it('keys an IPv4 address whole and an IPv6 address by its /64, so one subscriber is one network', () => {
  expect(ipNetwork('203.0.113.9')).toBe('203.0.113.9');
  expect(ipNetwork('2001:db8:1:2::7')).toBe('2001:db8:1:2::/64');
  expect(ipNetwork('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
  expect(ipNetwork('2001:db8:1:3::7')).toBe('2001:db8:1:3::/64');
  expect(ipNetwork('::1')).toBe('0:0:0:0::/64');
  expect(ipNetwork('::ffff:203.0.113.9')).toBe('203.0.113.9');
});

it('says nothing for what is not an address', () => {
  for (const garbled of [
    '',
    'tunnel',
    'evil host',
    '256.1.1.1',
    '1::2::3',
    'gggg::1',
    '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4:5:6:7::8',
    '::ffff:1.2.3',
    'a.b',
    '2001:db8:1:2::/64',
    'x'.repeat(200),
  ])
    expect(ipNetwork(garbled)).toBeUndefined();
});
