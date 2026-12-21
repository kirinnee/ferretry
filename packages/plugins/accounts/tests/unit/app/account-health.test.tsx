import { afterEach, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { AccountHealthSection } from '../../../app/features/accounts/account-health.tsx';
import type { AccountsHealth } from '../../../contract/routes/health.ts';
import { list } from '../../support/app/accounts-fixtures.ts';
import { mount, type Mounted } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});
const health: AccountsHealth = {
  v: 1,
  accounts: {
    GITHUB: { reused: ['GITHUB_WORK'], strength: 'weak', old: true, twoFactorAvailable: true },
    GITHUB_WORK: { reused: ['GITHUB'], strength: 'fair', old: false, twoFactorAvailable: false },
    GOOGLE: { reused: [], strength: 'good', old: false, twoFactorAvailable: false },
  },
};

it('loads owner health, filters flagged accounts, and names reused accounts in the detail', async () => {
  let fresh = health;
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    if (call.route === 'GET /v1/accounts/health') return fresh;
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (call.route === 'PUT /v1/accounts/:id') {
      fresh = { v: 1, accounts: { GITHUB: { reused: [], strength: 'good', old: false, twoFactorAvailable: false } } };
      return list().accounts[0];
    }
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  expect(view.container.textContent).toContain('Weak password');
  await click(q('[data-accounts-health-filter]'));
  expect(q('[data-accounts-health-filter]')?.getAttribute('aria-pressed')).toBe('true');
  expect(q('[data-accounts-row="GOOGLE"]')).toBeNull();
  expect(q('[data-accounts-row="VERCEL"]')).toBeNull();
  await click(q('[data-accounts-row="GITHUB"] button'));
  expect(q('[data-accounts-health]')?.textContent).toContain('Same password as 1 other account: GitHub (work).');
  expect(q('[data-accounts-health]')?.textContent).toContain('Breach checks are off');
  expect(q('[data-accounts-health]')?.textContent).toContain('2FA keys');
  expect(view.container.innerHTML).not.toContain('ciphertext');
  await typeInto(q('[data-accounts-password]'), 'SyntheticReplacement!123');
  await click(q('[data-accounts-save]'));
  await settle();
  expect(q('[data-accounts-health]')?.textContent).toContain('Password strength: good');
  await click(q('[data-accounts-back]'));
  expect(q('[data-accounts-row="GOOGLE"]')).not.toBeNull();
});

it('keeps health failure visible and disables the filter rather than claiming healthy accounts', async () => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  expect(view.container.textContent).toContain('Health could not be checked.');
  expect((view.container.querySelector('[data-accounts-health-filter]') as HTMLButtonElement).disabled).toBe(true);
  await click(view.container.querySelector<HTMLElement>('[data-accounts-row="GITHUB"] button'));
  expect(view.container.querySelector('[data-accounts-health]')?.textContent).toContain('Try refreshing Accounts.');
});

it('shows no password as unchecked, and wraps several reused account names in the health section', async () => {
  const account = list().accounts[0]!;
  const view = await mount(
    <AccountHealthSection account={account} accounts={list().accounts} health={{ v: 1, accounts: {} }} />,
  );
  mounted.push(view);
  expect(view.container.textContent).toContain('No password saved');
  const multi = await mount(
    <AccountHealthSection
      account={account}
      accounts={list().accounts}
      health={{ v: 1, accounts: { GITHUB: { ...health.accounts.GITHUB!, reused: ['GITHUB_WORK', 'UNKNOWN'] } } }}
    />,
  );
  mounted.push(multi);
  expect(multi.container.textContent).toContain('Same password as 2 other accounts: GitHub (work), UNKNOWN.');
});
