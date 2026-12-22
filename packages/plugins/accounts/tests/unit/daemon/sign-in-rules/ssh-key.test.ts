import { expect, test } from 'bun:test';
import { DRAFT, deviceOwner, GITHUB, listing, world } from './support.ts';

test('an inherited website sign-in on an SSH-key account cannot stage or write an automatic rule', async () => {
  const inherited = listing();
  const first = inherited.accounts[0];
  if (first === undefined) throw new Error('fixture missing account');
  inherited.accounts[0] = { ...first, kind: 'ssh-key' };
  const w = await world({ listing: inherited });
  expect(await w.service.eligibility(deviceOwner(), GITHUB)).toMatchObject({
    eligible: false,
    because: 'not-password',
  });
  await expect(w.service.stage(deviceOwner(), DRAFT)).rejects.toMatchObject({ status: 409 });
  expect(w.store.writes).toBe(0);
});
