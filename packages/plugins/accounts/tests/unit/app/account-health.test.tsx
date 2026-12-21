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
    VERCEL: { reused: [], strength: 'unchecked', old: false, twoFactorAvailable: true },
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
  expect(q('[data-accounts-row="VERCEL"]')?.textContent).toContain('2FA available');
  expect(q('[data-accounts-row="VERCEL"]')?.textContent).not.toContain('Weak password');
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

it('shows 2FA available for a passwordless account with its password checks unchecked', async () => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    if (call.route === 'GET /v1/accounts/health') return health;
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  await click(view.container.querySelector<HTMLElement>('[data-accounts-row="VERCEL"] button'));
  const text = view.container.querySelector('[data-accounts-health]')?.textContent ?? '';
  expect(text).toContain('2FA available');
  expect(text).toContain('password checks are not run');
  expect(text).not.toContain('Password strength');
});

it('lists accounts while health is still being checked', async () => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    if (call.route === 'GET /v1/accounts/health') return new Promise(() => undefined);
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  expect(view.container.querySelector('[data-accounts-row="GITHUB"]')).not.toBeNull();
  expect(view.container.textContent).toContain('Checking health');
  expect((view.container.querySelector('[data-accounts-health-filter]') as HTMLButtonElement).disabled).toBe(false);
});

it('keeps health failure visible and the full list shown rather than claiming healthy accounts', async () => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  expect(view.container.textContent).toContain('Health could not be checked.');
  expect((view.container.querySelector('[data-accounts-health-filter]') as HTMLButtonElement).disabled).toBe(false);
  await click(view.container.querySelector<HTMLElement>('[data-accounts-row="GITHUB"] button'));
  expect(view.container.querySelector('[data-accounts-health]')?.textContent).toContain('Try refreshing Accounts.');
});

it('shows no password as unchecked, and wraps several reused account names in the health section', async () => {
  const account = list().accounts[0]!;
  const view = await mount(
    <AccountHealthSection account={account} accounts={list().accounts} health={{ v: 1, accounts: {} }} />,
  );
  mounted.push(view);
  expect(view.container.textContent).toContain('not in the health check yet');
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

it('does not keep the old health active after a refresh: it shows checking until that revision resolves', async () => {
  let release: (value: AccountsHealth) => void = () => undefined;
  let healthCalls = 0;
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    if (call.route === 'GET /v1/accounts/health') {
      healthCalls++;
      return healthCalls === 1
        ? health
        : new Promise<AccountsHealth>(resolve => {
            release = resolve;
          });
    }
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (call.route === 'PUT /v1/accounts/:id') return list().accounts[0];
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  expect(q('[data-accounts-row="VERCEL"]')?.textContent).toContain('2FA available');
  await click(q('[data-accounts-row="VERCEL"] button'));
  expect(q('[data-accounts-health]')?.textContent).toContain('2FA available');
  await typeInto(q('[data-accounts-password]'), 'SyntheticReplacement!123');
  await click(q('[data-accounts-save]'));
  await settle();
  // The refreshed list is on screen, the second scan is still open: the old answer is not shown.
  expect(healthCalls).toBe(2);
  expect(q('[data-accounts-health]')?.textContent).toContain('Checking health');
  expect(q('[data-accounts-health]')?.textContent).not.toContain('2FA available');
  await click(q('[data-accounts-back]'));
  expect(q('[data-accounts-row="GITHUB"]')).not.toBeNull();
  expect(q('[data-accounts-row="VERCEL"]')?.textContent).not.toContain('2FA available');
  expect(view.container.textContent).toContain('Checking health');
  release({ v: 1, accounts: { VERCEL: { reused: [], strength: 'unchecked', old: false, twoFactorAvailable: false } } });
  await settle();
  expect(view.container.textContent).not.toContain('Checking health');
  expect(q('[data-accounts-row="VERCEL"]')?.textContent).not.toContain('2FA available');
});

it('keeps the FULL list and a usable Health toggle while a refresh triggered from the filtered list waits for its health', async () => {
  let release: (value: AccountsHealth) => void = () => undefined;
  let healthCalls = 0;
  let apart = false;
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts') return list();
    if (call.route === 'GET /v1/accounts/health') {
      healthCalls++;
      return healthCalls === 1
        ? health
        : new Promise<AccountsHealth>(resolve => {
            release = resolve;
          });
    }
    if (call.route === 'GET /v1/accounts/look-alike') return { v: 1, groups: apart ? [] : [['GITHUB', 'GITHUB_WORK']] };
    if (call.route === 'POST /v1/accounts/:id/apart') {
      apart = true;
      return { v: 1 };
    }
    throw new Error('unavailable');
  });
  const view = await mount(<AccountsSurface client={fake.client} />);
  mounted.push(view);
  await settle();
  await settle();
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  await click(q('[data-accounts-health-filter]'));
  expect(q('[data-accounts-row="GOOGLE"]')).toBeNull(); // filtered while this revision has a result
  await click(q('[data-accounts-apart]'));
  await settle();
  expect(healthCalls).toBe(2);
  // The refresh is in flight: the whole list is back, the toggle works, and it says it is checking.
  expect(view.container.textContent).toContain('Checking health');
  expect(q('[data-accounts-row="GOOGLE"]')).not.toBeNull();
  expect(q('[data-accounts-row="GITHUB"]')).not.toBeNull();
  const toggle = q('[data-accounts-health-filter]') as HTMLButtonElement;
  expect(toggle.disabled).toBe(false);
  await click(toggle);
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await click(toggle);
  expect(q('[data-accounts-row="GOOGLE"]')).not.toBeNull();
  // The current revision has its result: filtering resumes.
  release(health);
  await settle();
  expect(view.container.textContent).not.toContain('Checking health');
  expect(q('[data-accounts-health-filter]')?.getAttribute('aria-pressed')).toBe('true');
  expect(q('[data-accounts-row="GOOGLE"]')).toBeNull();
  expect(q('[data-accounts-row="VERCEL"]')).not.toBeNull();
});
