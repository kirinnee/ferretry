/**
 * The password-change state of one account (W4-1b): a change that never finished says so, keeps the old password current, and offers
 * "Make it current" (after a warning, once the owner checked the site) and "Forget it". No value is read or shown.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { AccountSummary } from '../../../contract/routes/index.ts';
import { AccountPendingChange } from '../../../app/features/accounts/account-pending-change.tsx';
import { pendingWords, showsChange } from '../../../app/lib/password-change-card.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const AT = '2026-12-21T09:00:00.000Z';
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

async function draw(over: Partial<AccountSummary> = {}, running: string[] = []) {
  const saved = { count: 0 };
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/password-changes') return { cards: [], running };
    if (call.route.includes('/password/pending/')) return { acted: true };
    if (call.route === 'PUT /v1/accounts/:id/change-url') return { ok: true };
    throw new Error(`no answer for ${call.route}`);
  });
  const view = await mount(
    <AccountPendingChange
      account={account(over)}
      busy={false}
      client={fake.client}
      onSaved={() => {
        saved.count += 1;
      }}
    />,
  );
  mounted.push(view);
  await settle();
  return { view, fake, saved: () => saved.count };
}

describe('the words', () => {
  it('says when and where a change started', () => {
    expect(pendingWords({ startedAt: AT, host: 'github.com' }, instant => `at ${instant}`)).toBe(
      `Started at ${AT} on github.com.`,
    );
  });

  it('shows the section for an account with a password or a pending change, and nothing for a bare one', () => {
    expect(showsChange({ fields: { password: true } })).toBe(true);
    expect(showsChange({ fields: { password: false }, pendingChange: { startedAt: AT, host: 'github.com' } })).toBe(
      true,
    );
    expect(showsChange({ fields: { password: false } })).toBe(false);
  });
});

describe('the section', () => {
  it('explains how to start a change when nothing is pending', async () => {
    const shown = await draw();
    expect(q(shown.view.container, '[data-accounts-pending]')).toBeNull();
    expect(shown.view.container.textContent).toContain('fy account password change GITHUB');
  });

  it('says a change did not finish, that the old password is current and the new one pending, with no value', async () => {
    const shown = await draw({ pendingChange: { startedAt: AT, host: 'github.com' } });
    expect(must(q(shown.view.container, '[data-accounts-pending-unfinished]'), 'unfinished').textContent).toBe(
      'A change did not finish — check the site.',
    );
    const text = shown.view.container.textContent ?? '';
    expect(text).toContain('on github.com');
    expect(text).toContain('The old password is still the current one');
  });

  it('says it is running, with nothing to settle, while the machine changes it', async () => {
    const shown = await draw({ pendingChange: { startedAt: AT, host: 'github.com' } }, ['GITHUB']);
    expect(must(q(shown.view.container, '[data-accounts-pending-running]'), 'running').textContent).toBe(
      'Changing the password now…',
    );
    expect(q(shown.view.container, '[data-accounts-pending-promote]')).toBeNull();
  });

  it('warns before making the pending password current, then sends one call', async () => {
    const shown = await draw({ pendingChange: { startedAt: AT, host: 'github.com' } });
    await click(q(shown.view.container, '[data-accounts-pending-promote]'));
    await settle();
    expect(must(q(shown.view.container, '[data-accounts-pending-warn]'), 'warn').className).toContain('text-warn');
    expect(shown.fake.calls.filter(call => call.route.includes('/pending/'))).toHaveLength(0);
    await click(q(shown.view.container, '[data-accounts-pending-promote]'));
    await settle();
    const acted = shown.fake.calls.filter(call => call.route.includes('/pending/'));
    expect(acted.map(call => call.route)).toEqual(['POST /v1/accounts/:id/password/pending/promote']);
    expect(shown.saved()).toBe(1);
  });

  it('forgets the pending password with one call and no warning', async () => {
    const shown = await draw({ pendingChange: { startedAt: AT, host: 'github.com' } });
    await click(q(shown.view.container, '[data-accounts-pending-discard]'));
    await settle();
    expect(shown.fake.calls.map(call => call.route)).toContain('POST /v1/accounts/:id/password/pending/discard');
    expect(shown.saved()).toBe(1);
  });

  it('records where the site changes a password, and forgets it when cleared', async () => {
    const shown = await draw({ changeUrl: 'https://github.com/settings/security' });
    const input = must(q(shown.view.container, '[data-accounts-change-url]'), 'input') as HTMLInputElement;
    expect(input.value).toBe('https://github.com/settings/security');
    await typeInto(input, '');
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await settle();
    const puts = shown.fake.calls.filter(call => call.route === 'PUT /v1/accounts/:id/change-url');
    expect(puts.at(-1)?.body).toEqual({ changeUrl: null });
  });
});
