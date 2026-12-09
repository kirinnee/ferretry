import { expect, test } from 'bun:test';
import { requestPrincipal } from '../../../daemon/lib/caller.ts';

test('who sent a call comes from its credential: the host is one identity, a device is its holder', () => {
  expect(requestPrincipal(undefined)).toBe('host');
  expect(requestPrincipal({ tokenClass: 'admin' })).toBe('host');
  expect(requestPrincipal({ tokenClass: 'warden' })).toBe('warden');
  expect(requestPrincipal({ tokenClass: 'device', principal: { holder: 'phone' } })).toBe('device:phone');
  expect(requestPrincipal({ tokenClass: 'connector', grant: 'g1' })).toBe('connector:g1');
  expect(requestPrincipal({ tokenClass: 'ferret', ferret: 'f1' })).toBe('ferret:f1');
});
