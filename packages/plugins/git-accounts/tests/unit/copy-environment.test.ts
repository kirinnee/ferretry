/** The environment of a copy: what the daemon's own environment may not bring into it. */
import { expect, test } from 'bun:test';
import { copyEnvironment } from '../../daemon/features/copy/environment.ts';
import { account } from '../support/launch-key-unavailable.ts';

test('no GIT_CONFIG_PARAMETERS, the daemon’s or the account’s: Git reads them last, over the words of the copy', () => {
  const kit = { socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: true, signing: false };
  const env = copyEnvironment(account(1, 'ann'), kit, {
    GIT_CONFIG_PARAMETERS: "'protocol.https.allow=always'",
    LANG: 'C',
  });
  expect(env['GIT_CONFIG_PARAMETERS']).toBeUndefined();
  expect(env['LANG']).toBe('C');
  const settings = Array.from({ length: Number(env['GIT_CONFIG_COUNT']) }, (_, at) => [
    env[`GIT_CONFIG_KEY_${String(at)}`],
    env[`GIT_CONFIG_VALUE_${String(at)}`],
  ]);
  expect(settings).toContainEqual(['user.name', 'ann']);
  expect(settings.slice(-3, -1)).toEqual([
    ['protocol.allow', 'never'],
    ['protocol.ssh.allow', 'always'],
  ]);
});
