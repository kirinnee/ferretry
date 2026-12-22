/** W1-16 part 2: the owner reads the order a proposal would record, in words, before approving it. */
import { describe, expect, it } from 'bun:test';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { recipeCardModel } from '../../../app/lib/recipe-proposal-card.ts';

const AT = '2026-11-27T09:00:00.000Z';
const SI = 'si_0000000000000001';

describe('the recipe card for a steps proposal', () => {
  it('should say each step, its exact origin and every consent line it may ask for', () => {
    const list = AccountListSchema.parse({
      v: 1,
      health: 'ready',
      accounts: [
        {
          kind: 'login',
          id: 'A',
          label: 'A',
          fields: { password: true },
          factors: [],
          signIns: [SI],
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      signIns: [
        {
          id: SI,
          account: 'A',
          place: { kind: 'site', domains: ['idp.example'], match: ['idp.example'] },
          method: { kind: 'password' },
          proposals: [
            {
              id: 'rp_0000000000000001',
              recipe: 'Signs in step by step: username, then consent.',
              steps: [
                { origin: 'https://idp.example', kind: 'username' },
                { origin: 'https://idp.example', kind: 'consent', asks: ['read your email', 'see your name'] },
              ],
              why: 'The machine read these steps.',
              sessionId: 'f1',
              proposedAt: AT,
              pin: 'a'.repeat(64),
            },
          ],
          createdAt: AT,
          updatedAt: AT,
        },
      ],
    });

    const model = recipeCardModel(list, SI as never, 'rp_0000000000000001');

    expect(model).toMatchObject({
      kind: 'ready',
      steps: [
        'username at https://idp.example',
        'consent at https://idp.example (may ask for: read your email; see your name)',
      ],
    });
  });
});
