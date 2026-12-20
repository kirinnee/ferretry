import { expect, test } from 'bun:test';
import { kiroCredentialSource } from '../../../daemon/adapters/credentials/kiro-credential.ts';

test('the machine Kiro sign-in has nothing to place: Logins answers none and opens no file', async () => {
  expect(await kiroCredentialSource.credential()).toEqual({ kind: 'none' });
});
