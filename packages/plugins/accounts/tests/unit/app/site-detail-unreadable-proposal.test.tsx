/**
 * G7 / ledger A-31 recheck item 1: a proposal the daemon could not mask is an EXPLICIT state (`unreadable`), and Settings
 * offers no Approve for it (only Decline), exactly as the ask card does. Synthetic data only.
 */

import { describe, expect, it } from 'bun:test';
import { SiteDetail } from '../../../app/features/accounts/site-detail.tsx';
import { RECIPE_CARD_WORDS } from '../../../app/lib/recipe-proposal-card.ts';
import { AccountListSchema } from '../../../contract/routes/index.ts';
import { interact, mount, must } from '../../support/app/dom.ts';
import { pickOption } from '../../support/app/select-box.ts';

const AT = '2026-10-31T10:00:00.000Z';
const SI = 'si_0000000000000001';

const served = (proposal: Record<string, unknown>) =>
  AccountListSchema.parse({
    v: 1,
    health: 'ready',
    accounts: [
      {
        kind: 'login',
        id: 'GITHUB',
        label: 'GitHub',
        username: 'octo-fixture',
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
        account: 'GITHUB',
        place: { kind: 'site', domains: ['github.com'], match: [] },
        method: { kind: 'password' },
        recipe: 'Press Sign in',
        recipeVersion: 1,
        createdAt: AT,
        updatedAt: AT,
        proposals: [{ id: 'rp_0123456789abcdef', why: 'w', sessionId: 's', proposedAt: AT, ...proposal }],
      },
    ],
  });

const drawn = async (proposal: Record<string, unknown>) => {
  const list = served(proposal);
  return await mount(
    <SiteDetail
      account={list.accounts[0] as never}
      accounts={list.accounts as never}
      busy={false}
      defaults={{ status: 'ready', defaults: {} } as never}
      error={null}
      onClosed={() => undefined}
      onTab={() => undefined}
      ops={{} as never}
      signIn={list.signIns[0] as never}
      tab="recipe"
    />,
  );
};

describe('Settings and a proposal the daemon could not show', () => {
  it('offers Approve for a readable proposal, and only Decline (with the words) for an unreadable one', async () => {
    const readable = await drawn({
      recipe: 'Press Sign in\nChoose the passkey',
      base: 'Press Sign in',
      pin: 'a'.repeat(64),
    });
    try {
      expect(readable.container.querySelector('[data-accounts-proposal-approve]')).not.toBeNull();
    } finally {
      await readable.unmount();
    }
    const unreadable = await drawn({ recipe: 'x', unreadable: true });
    try {
      expect(unreadable.container.querySelector('[data-accounts-proposal-approve]')).toBeNull();
      expect(unreadable.container.querySelector('[data-accounts-proposal-decline]')).not.toBeNull();
      expect(unreadable.container.textContent).toContain(RECIPE_CARD_WORDS.unreadable);
    } finally {
      await unreadable.unmount();
    }
  });
});

/**
 * The Method tab used to be proven only by a browser test that has been removed: a press on Save sends the method the person
 * picked, with the id of the account they picked it through, and nothing before a change.
 */
describe('the Method tab saves what was picked', () => {
  it('keeps Save off until something changes, then sends the picked provider account id once', async () => {
    const list = AccountListSchema.parse({
      v: 1,
      health: 'ready',
      accounts: [
        {
          kind: 'login',
          id: 'GITHUB',
          label: 'GitHub',
          username: 'octo-fixture',
          fields: { password: true },
          factors: [],
          signIns: [SI],
          createdAt: AT,
          updatedAt: AT,
        },
        {
          kind: 'login',
          id: 'GOOGLE_ME',
          label: 'Google (me)',
          username: 'me@example.test',
          fields: { password: true },
          factors: [],
          signIns: [],
          createdAt: AT,
          updatedAt: AT,
        },
        {
          kind: 'login',
          id: 'GOOGLE_WORK',
          label: 'Google (work)',
          username: 'me@work.example.test',
          fields: { password: true },
          factors: [],
          signIns: [],
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      signIns: [
        {
          id: SI,
          account: 'GITHUB',
          place: { kind: 'site', domains: ['github.com'], match: [] },
          method: { kind: 'sso', name: 'Google' },
          recipe: 'Press Sign in',
          recipeVersion: 1,
          createdAt: AT,
          updatedAt: AT,
          proposals: [],
        },
      ],
    });
    const puts: { id: string; body: unknown }[] = [];
    const view = await mount(
      <SiteDetail
        account={list.accounts[0] as never}
        accounts={list.accounts as never}
        busy={false}
        defaults={{ status: 'ready', defaults: {} } as never}
        error={null}
        onClosed={() => undefined}
        onTab={() => undefined}
        ops={{ putSignIn: async (id: string, body: unknown) => void puts.push({ id, body }) } as never}
        signIn={list.signIns[0] as never}
        tab="method"
      />,
    );
    try {
      const save = must(
        view.container.querySelector<HTMLButtonElement>('[data-accounts-method-save]'),
        'the Save button',
      );
      expect(save.disabled, 'nothing changed yet').toBe(true);
      // The SECOND match, so a dropped id or the first row's id both fail.
      await pickOption(view.container, 'Through which account', 'Google (work) · me@work.example.test');
      expect(save.disabled).toBe(false);
      await interact(() => save.click());
      expect(puts).toEqual([{ id: SI, body: { method: { kind: 'sso', name: 'Google', via: 'GOOGLE_WORK' } } }]);
    } finally {
      await view.unmount();
    }
  });
});
