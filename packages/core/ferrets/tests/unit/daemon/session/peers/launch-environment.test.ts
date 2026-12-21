import { expect, test } from 'bun:test';
import { launchEnvironment } from '../../../../../daemon/lib/session/peers/fleet.ts';

test('the session wins over the account, and neither may set HOME', () => {
  expect(
    launchEnvironment(
      { HOME: '/account', SHARED: 'account', ONLY_ACCOUNT: 'a' },
      { HOME: '/session', SHARED: 'session', ONLY_SESSION: 's' },
    ),
  ).toEqual({ SHARED: 'session', ONLY_ACCOUNT: 'a', ONLY_SESSION: 's' });
});
