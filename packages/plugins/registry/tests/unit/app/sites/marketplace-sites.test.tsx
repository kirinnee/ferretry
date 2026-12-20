import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { MarketplaceSites } from '../../../../app/features/sites/marketplace-sites.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { byText, click, settle, typeInto } from '../support/dom-form.ts';
import { deferred } from '../support/shared-screens.ts';
import { AT, SITE_ID, site } from './support.ts';

beforeEach(() => document.body.replaceChildren());
const connection = daemonConnection({ daemonId: 'alpha' });
const q = (selector: string): HTMLElement | null => document.querySelector(selector);
const text = (): string => document.body.textContent ?? '';

describe('Marketplace sites', () => {
  it('has one address field, adds only on a press, then lists the returned host', async () => {
    let added = false;
    const pending = deferred<ReturnType<typeof site>>();
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({ sites: added ? [site()] : [] }),
      'POST /v1/registry-sites': () => pending.promise,
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    expect(text()).toContain('No marketplace sites added yet.');
    expect(fake.calls).toHaveLength(1);
    expect((q('[data-site-add]') as HTMLButtonElement).disabled).toBe(true);
    await typeInto(q('[data-site-address]'), 'https://market.example.org');
    await click(q('[data-site-add]'));
    await interact(() => q('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(text()).toContain('Adding…');
    expect(fake.calls[1]?.body).toEqual({ address: 'https://market.example.org' });
    added = true;
    pending.resolve(site());
    await settle();
    expect(q('strong')?.textContent).toBe('market.example.org');
    expect(text()).toContain('2 servers');
    expect(text()).toContain('read ');
    expect((q('[data-site-address]') as HTMLInputElement).value).toBe('');
    expect(fake.calls[2]?.quiet).toBe(false);
    await view.unmount();
  });
  it('shows refusal sentences below the field, preserving the address for correction', async () => {
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({ sites: [] }),
      'POST /v1/registry-sites': () => {
        throw new DaemonCallError(422, 'site_refused', 'Use a public HTTPS address.');
      },
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await typeInto(q('[data-site-address]'), 'https://market.example.org');
    await click(q('[data-site-add]'));
    await settle();
    expect(q('form [role="alert"]')?.textContent).toContain('Use a public HTTPS address.');
    expect((q('[data-site-address]') as HTMLInputElement).value).toBe('https://market.example.org');
    expect((q('[data-site-add]') as HTMLButtonElement).disabled).toBe(true);
    await typeInto(q('[data-site-address]'), 'https://market.example.org/list');
    expect((q('[data-site-add]') as HTMLButtonElement).disabled).toBe(false);
    expect(q('[role="alert"]')).toBeNull();
    await view.unmount();
  });
  it('shows failed sites with their retained count, age and note, and unread sites as reading', async () => {
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({
        sites: [
          site({ state: 'failed', note: 'The host did not answer.', readAt: AT }),
          site({ id: 'site:bbbbbbbbbbbb', state: 'reading', name: 'second.example.org', rows: 0, readAt: undefined }),
        ],
      }),
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    expect(text()).toContain('failed');
    expect(text()).toContain('The host did not answer.');
    expect(text()).toContain('reading');
    expect(text()).toContain('Not read yet');
    await view.unmount();
  });
  it('confirms removal, can keep it, removes only on confirm and reloads', async () => {
    let removed = false;
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({ sites: removed ? [] : [site()] }),
      [`DELETE /v1/registry-sites/${encodeURIComponent(SITE_ID)}`]: () => {
        removed = true;
        return { removed: SITE_ID };
      },
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    await click(q('[data-site-remove]'));
    expect(text()).toContain('Copies already installed stay.');
    expect(removed).toBe(false);
    await click(byText(document, 'button', 'Keep site'));
    expect(q('[role="alertdialog"]')).toBeNull();
    await click(q('[data-site-remove]'));
    await click(q('[data-site-remove-confirm]'));
    await settle();
    expect(removed).toBe(true);
    expect(text()).toContain('No marketplace sites');
    await view.unmount();
  });
  it('keeps a site when removal fails and can refresh a failed initial read', async () => {
    let failed = true;
    const fake = fakeClient({
      'GET /v1/registry-sites': () => {
        if (failed) throw new Error('private fixture');
        return { sites: [site()] };
      },
      [`DELETE /v1/registry-sites/${encodeURIComponent(SITE_ID)}`]: () => {
        throw new DaemonCallError(409, 'site_unknown', 'This site is not added.');
      },
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    expect(text()).toContain('Reconnect');
    expect(text()).not.toContain('private fixture');
    failed = false;
    await click(byText(document, 'button', 'Try again'));
    await settle();
    await click(q('[data-site-remove]'));
    await click(q('[data-site-remove-confirm]'));
    await settle();
    expect(text()).toContain('This site is not added.');
    expect(q('[data-site-row]')).not.toBeNull();
    await click(byText(document, 'button', 'Refresh sites'));
    await settle();
    expect(fake.calls.at(-1)?.quiet).toBe(false);
    await view.unmount();
  });
  it('ignores a read that finishes after unmount', async () => {
    const answer = deferred<{ sites: ReturnType<typeof site>[] }>();
    const fake = fakeClient({ 'GET /v1/registry-sites': () => answer.promise });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await view.unmount();
    answer.resolve({ sites: [site()] });
    await settle();
    expect(q('[data-site-row]')).toBeNull();
  });
  it('ignores a failed read after unmount', async () => {
    const answer = deferred<{ sites: ReturnType<typeof site>[] }>();
    const fake = fakeClient({ 'GET /v1/registry-sites': () => answer.promise });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await view.unmount();
    answer.reject(new Error('late fixture failure'));
    await settle();
    expect(q('[role="alert"]')).toBeNull();
  });
});
