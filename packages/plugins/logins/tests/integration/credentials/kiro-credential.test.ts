import { expect, test } from 'bun:test';
import { kiroCredentialSource } from '../../../daemon/adapters/credentials/kiro-credential.ts';

test('the machine Kiro sign-in is answered without opening anything: kiro-cli keeps it, so there is no file to place', async () => {
  const answer = await kiroCredentialSource.credential();
  expect(answer).toEqual({ kind: 'none' });
  // Two launches ask the same question and get the same answer: nothing is spent or held between them.
  expect(await kiroCredentialSource.credential()).toEqual(answer);
});
