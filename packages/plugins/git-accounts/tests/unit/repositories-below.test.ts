/** The repositories a folder was judged by, as a sentence names them. */
import { expect, test } from 'bun:test';
import { repositoriesBelow } from '../../daemon/lib/repositories-below.ts';
import { account } from '../support/push-check-world.ts';

test('a repository two projects name is said once; one with no readable remote by its folder, and with no account so', () => {
  const app = { repo: { path: 'app', remote: 'https://github.com/acme/app' }, account: account.id, folder: '/w/app' };
  expect(
    repositoriesBelow(
      [app, { ...app, folder: '/x/app' }, { repo: { path: 'b' }, account: undefined, folder: '/w/b\n' }],
      [account],
    ),
  ).toBe('acme/app as @octo, /w/b  with no account');
});
