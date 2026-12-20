import { expect, test } from 'bun:test';
import { type ApiRequest, deviceAudience } from '../../../contract/index.ts';

test('only a paired device may follow a Device Sync object', () => {
  const from = (over: object): boolean => deviceAudience(over as unknown as ApiRequest);
  expect(from({ principal: { kind: 'device' } })).toBe(true);
  expect(from({ principal: { kind: 'member' } })).toBe(false);
  expect(from({ principal: { kind: 'link' } })).toBe(false);
  // A ferret's token, the Warden's token and the host's CLI arrive with no session principal.
  expect(from({ arrival: { kind: 'local', privileged: false } })).toBe(false);
});
