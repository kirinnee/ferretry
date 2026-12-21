/**
 * MAKE A PASSWORD AND HISTORY (W4-1a): the sheet sends a style and a length and is told only a length; replacing asks
 * first in amber; history shows counts, dates and uses and never a value.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { AccountSummary, SignInSummary } from '../../../contract/routes/index.ts';
import { AccountHistory, AccountPassword } from '../../../app/features/accounts/account-password.tsx';
import {
  generatorBody,
  historyWords,
  madeWords,
  observedSiteRules,
  RULES_UNREADABLE,
  usedWords,
} from '../../../app/lib/password-generator.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { pickOption } from '../../support/app/select-box.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const AT = '2026-12-19T09:00:00.000Z';
const account = (over: Partial<AccountSummary> = {}): AccountSummary => ({
  id: 'GITHUB',
  label: 'GitHub',
  fields: { password: true },
  kind: 'login',
  factors: [],
  signIns: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);

describe('the words', () => {
  it('sends only what differs from the defaults, bounded', () => {
    expect(generatorBody('random', 24, '-')).toEqual({ style: 'random' });
    expect(generatorBody('random', 3, '-')).toEqual({ style: 'random', length: 8 });
    expect(generatorBody('words', 5, '.')).toEqual({ style: 'words', length: 5, separator: '.' });
    expect(generatorBody('pin', 8, '.')).toEqual({ style: 'pin' });
    expect(generatorBody('pin', 6, '.')).toEqual({ style: 'pin' });
    expect(generatorBody('pin', 99, '-')).toEqual({ style: 'pin', length: 12 });
  });

  it('says the length and the unit, singular for one', () => {
    const base = { account: 'GITHUB', ruleApplied: false, keptOld: false } as const;
    expect(madeWords({ ...base, style: 'random', length: 24 })).toBe('New password made and saved (24 characters).');
    expect(madeWords({ ...base, style: 'pin', length: 8 })).toBe('New password made and saved (8 digits).');
    expect(madeWords({ ...base, style: 'words', length: 31 })).toBe('New password made and saved (31 characters).');
    expect(madeWords({ ...base, style: 'random', length: 1 })).toBe('New password made and saved (1 character).');
  });

  it('sends what the site said: its maxlength and its rules, trimmed and bounded, never an unreadable bound', () => {
    expect(generatorBody('random', 24, '-', { maxlength: ' 20 ', rules: ' required: digit ' })).toEqual({
      style: 'random',
      maxlength: 20,
      rules: 'required: digit',
    });
    expect(generatorBody('random', 24, '-', { maxlength: 'lots', rules: '   ' })).toEqual({ style: 'random' });
    expect(generatorBody('random', 24, '-', { maxlength: '99999' })).toEqual({ style: 'random' });
    expect(generatorBody('random', 24, '-', { maxlength: '1' })).toEqual({ style: 'random', maxlength: 4 });
    expect(generatorBody('random', 24, '-', { rules: 'x'.repeat(900) }).rules).toHaveLength(500);
  });

  it('says how many are kept, when, and each use', () => {
    const when = (instant: string) => `at ${instant}`;
    expect(historyWords(undefined, when)).toBe('No old passwords kept yet.');
    expect(historyWords({ kept: 10, lastChangedAt: AT }, when)).toBe(`10 kept, last changed at ${AT}`);
    expect(historyWords({ kept: 2 }, when)).toBe('2 kept');
    expect(usedWords({ by: 'you', where: 'github.com', at: AT }, when)).toBe(`You at github.com, at ${AT}`);
    expect(usedWords({ by: 's9', where: 'sudo@box', at: AT }, when)).toBe(`Ferret s9 at sudo@box, at ${AT}`);
  });
});

describe('the generator sheet', () => {
  const draw = async (over: Partial<AccountSummary> = {}, rules = false) => {
    const saved = { count: 0 };
    const fake = fakeClient(call => {
      if (call.route === 'POST /v1/accounts/:id/password/generate')
        return {
          account: 'GITHUB',
          style: (call.body as { style: string }).style,
          length: 24,
          ruleApplied: rules,
          keptOld: true,
        };
      throw new Error(`no answer for ${call.route}`);
    });
    const view = await mount(
      <AccountPassword
        account={account(over)}
        busy={false}
        client={fake.client}
        onSaved={() => {
          saved.count += 1;
        }}
      />,
    );
    mounted.push(view);
    return { view, fake, saved: () => saved.count };
  };

  it('asks in amber before replacing a password, then sends one body and shows only a length', async () => {
    const shown = await draw({}, true);
    await click(q(shown.view.container, '[data-accounts-generator-open]'));
    await click(q(shown.view.container, '[data-accounts-generator-make]'));
    await settle();
    const ask = must(q(shown.view.container, '[data-accounts-generator-replace]'), 'amber ask');
    expect(ask.textContent).toBe('Replace the current password? The old one stays in history.');
    expect(ask.className).toContain('text-warn');
    expect(shown.fake.calls).toHaveLength(0);
    await click(q(shown.view.container, '[data-accounts-generator-make]'));
    await settle();
    expect(shown.fake.calls).toHaveLength(1);
    expect(shown.fake.calls[0]?.body).toEqual({ style: 'random' });
    const made = must(q(shown.view.container, '[data-accounts-generator-made]'), 'made').textContent ?? '';
    expect(made).toContain('New password made and saved (24 characters).');
    expect(made).toContain('The site’s own rules for this field shaped it.');
    expect(made).toContain('The old one is kept in history.');
    expect(shown.saved()).toBe(1);
  });

  it('asks nothing for an account with no password, and sends the style and length chosen', async () => {
    const shown = await draw({ fields: { password: false } });
    await click(q(shown.view.container, '[data-accounts-generator-open]'));
    await pickOption(shown.view.container, 'Style', 'Words');
    await typeInto(q(shown.view.container, '[data-accounts-generator-length]'), '5');
    await click(q(shown.view.container, '[data-accounts-generator-make]'));
    await settle();
    expect(q(shown.view.container, '[data-accounts-generator-replace]')).toBeNull();
    expect(shown.fake.calls[0]?.body).toEqual({ style: 'words', length: 5 });
  });

  it('sends the site limit and rules the owner typed to the generate call', async () => {
    const shown = await draw({ fields: { password: false } });
    await click(q(shown.view.container, '[data-accounts-generator-open]'));
    await typeInto(q(shown.view.container, '[data-accounts-generator-maxlength]'), '16');
    await typeInto(q(shown.view.container, '[data-accounts-generator-rules]'), 'required: upper, digit; minlength: 10');
    await click(q(shown.view.container, '[data-accounts-generator-make]'));
    await settle();
    expect(shown.fake.calls[0]?.body).toEqual({
      style: 'random',
      maxlength: 16,
      rules: 'required: upper, digit; minlength: 10',
    });
  });

  it('starts from the limits the recipe saw, so one tap makes a password the site takes (no owner input)', async () => {
    const fake = fakeClient(() => ({
      account: 'GITHUB',
      style: 'random',
      length: 12,
      ruleApplied: true,
      keptOld: false,
    }));
    const at = 'https://github.com';
    const signIn = {
      id: 'si_0000000000000001',
      account: 'GITHUB',
      place: { kind: 'site', domain: 'github.com' },
      method: { kind: 'password' },
      recipeSteps: [
        { origin: at, kind: 'username' },
        {
          origin: at,
          kind: 'password',
          limits: { maxLength: 12, minLength: 10, classes: ['upper', 'lower', 'digit'] },
        },
        { origin: at, kind: 'login', limits: { maxLength: 16 } },
      ],
      createdAt: AT,
      updatedAt: AT,
    } as unknown as SignInSummary;
    const view = await mount(
      <AccountPassword
        account={account({ fields: { password: false } })}
        busy={false}
        client={fake.client}
        onSaved={() => undefined}
        signIns={[signIn]}
      />,
    );
    mounted.push(view);
    await click(q(view.container, '[data-accounts-generator-open]'));
    await click(q(view.container, '[data-accounts-generator-make]'));
    await settle();
    expect(fake.calls[0]?.body).toEqual({
      style: 'random',
      maxlength: 12,
      rules: 'minlength: 10; allowed: upper, lower, digit',
    });
    expect(observedSiteRules([])).toEqual({ maxlength: '', rules: '' });
  });

  it('refuses outright, with nothing sent, when any step saw rules the page could not read', async () => {
    const fake = fakeClient(() => {
      throw new Error('nothing may be generated');
    });
    const at = 'https://github.com';
    const signIn = {
      id: 'si_0000000000000001',
      account: 'GITHUB',
      place: { kind: 'site', domain: 'github.com' },
      method: { kind: 'password' },
      recipeSteps: [
        { origin: at, kind: 'password', limits: { maxLength: 12, classes: ['digit'] } },
        { origin: at, kind: 'login', limits: { unreadable: true } },
      ],
      createdAt: AT,
      updatedAt: AT,
    } as unknown as SignInSummary;
    expect(observedSiteRules([signIn])).toEqual({ maxlength: '', rules: '', refusal: RULES_UNREADABLE });
    const view = await mount(
      <AccountPassword
        account={account({ fields: { password: false } })}
        busy={false}
        client={fake.client}
        onSaved={() => undefined}
        signIns={[signIn]}
      />,
    );
    mounted.push(view);
    await click(q(view.container, '[data-accounts-generator-open]'));
    await click(q(view.container, '[data-accounts-generator-make]'));
    await settle();
    expect(fake.calls).toHaveLength(0);
    expect(view.container.textContent).toContain('could not be read in full');
    expect(q(view.container, '[data-accounts-generator-made]')).toBeNull();
  });

  it('says why when the daemon refuses, and keeps nothing', async () => {
    const fake = fakeClient(() => {
      throw new Error('the site allows fewer characters than the kinds it requires');
    });
    const view = await mount(
      <AccountPassword
        account={account({ fields: { password: false } })}
        busy={false}
        client={fake.client}
        onSaved={() => undefined}
      />,
    );
    mounted.push(view);
    await click(q(view.container, '[data-accounts-generator-open]'));
    await click(q(view.container, '[data-accounts-generator-make]'));
    await settle();
    expect(view.container.textContent).toContain('fewer characters');
    expect(q(view.container, '[data-accounts-generator-made]')).toBeNull();
    await click(Array.from(view.container.querySelectorAll('button')).find(b => b.textContent === 'Close') ?? null);
    expect(q(view.container, '[data-accounts-generator-sheet]')).toBeNull();
  });

  it('refuses incompatible observed alphabets instead of dropping the allowed classes', async () => {
    for (const classes of [[['lower'], ['digit']], [[]]] as const) {
      const fake = fakeClient(() => {
        throw new Error('generation must not be called');
      });
      const signIns = classes.map((allowed, index) => ({
        recipeSteps: [
          { origin: `https://site${String(index)}.example`, kind: 'password', limits: { classes: [...allowed] } },
        ],
      })) as SignInSummary[];
      const view = await mount(
        <AccountPassword
          account={account({ fields: { password: false } })}
          signIns={signIns}
          busy={false}
          client={fake.client}
          onSaved={() => undefined}
        />,
      );
      mounted.push(view);
      await click(q(view.container, '[data-accounts-generator-open]'));
      await click(q(view.container, '[data-accounts-generator-make]'));
      await settle();
      expect(fake.calls).toHaveLength(0);
      expect(view.container.textContent).toContain('no password character classes in common');
    }
  });
});

describe('the history section', () => {
  it('shows how many are kept and when, and the uses with names and times only', async () => {
    const fake = fakeClient(() => ({
      account: 'GITHUB',
      passwords: [{ replacedAt: AT }],
      uses: [
        { by: 'you', where: 'github.com', at: AT },
        { by: 's7', where: 'sudo@box', at: AT },
      ],
    }));
    const view = await mount(
      <AccountHistory account={account({ history: { kept: 1, lastChangedAt: AT } })} client={fake.client} />,
    );
    mounted.push(view);
    await settle();
    expect(q(view.container, '[data-accounts-history-passwords]')?.textContent).toContain('1 kept, last changed');
    const uses = [...view.container.querySelectorAll('[data-accounts-history-use]')].map(
      each => each.textContent ?? '',
    );
    expect(uses).toHaveLength(2);
    expect(uses[0]).toStartWith('You at github.com');
    expect(uses[1]).toStartWith('Ferret s7 at sudo@box');
  });

  it('says so when nothing was used yet, or when it cannot be read', async () => {
    const none = await mount(
      <AccountHistory
        account={account()}
        client={fakeClient(() => ({ account: 'GITHUB', passwords: [], uses: [] })).client}
      />,
    );
    mounted.push(none);
    await settle();
    expect(none.container.textContent).toContain('No old passwords kept yet.');
    expect(none.container.textContent).toContain('No uses recorded yet.');
    const broken = await mount(
      <AccountHistory
        account={account()}
        client={
          fakeClient(() => {
            throw new Error('no history');
          }).client
        }
      />,
    );
    mounted.push(broken);
    await settle();
    expect(broken.container.textContent).toContain('no history');
  });
});
