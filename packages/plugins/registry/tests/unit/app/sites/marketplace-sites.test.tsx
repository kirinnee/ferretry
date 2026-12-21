import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { MarketplaceSites } from '../../../../app/features/sites/marketplace-sites.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { byText, click, settle, typeInto } from '../support/dom-form.ts';
import { deferred } from '../support/shared-screens.ts';
import { AT, SITE_ID, offersOf, site } from './support.ts';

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
      'POST /v1/registry-sites/offers': () => offersOf(),
      'POST /v1/registry-sites': () => pending.promise,
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    expect(text()).toContain('No marketplace sites added yet.');
    expect(fake.calls).toHaveLength(1);
    expect((q('[data-site-add]') as HTMLButtonElement).disabled).toBe(true);
    await typeInto(q('[data-site-address]'), 'https://market.example.org');
    await click(q('[data-site-add]'));
    await settle();
    // nothing is added until the person has read what it offers
    expect(fake.calls[1]?.path).toBe('/v1/registry-sites/offers');
    expect(fake.calls[1]?.body).toEqual({ address: 'https://market.example.org' });
    expect(fake.calls).toHaveLength(2);
    expect(q('[data-will-install-line]')?.textContent).toBe('This lists what it installs, not what it does.');
    await click(q('[data-site-confirm]'));
    await interact(() => q('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(text()).toContain('Adding…');
    expect(fake.calls[2]?.body).toEqual({ address: 'https://market.example.org' });
    added = true;
    pending.resolve(site());
    await settle();
    expect(q('strong')?.textContent).toBe('market.example.org');
    expect(text()).toContain('2 servers');
    expect(text()).toContain('read ');
    expect((q('[data-site-address]') as HTMLInputElement).value).toBe('');
    expect(fake.calls[3]?.quiet).toBe(false);
    expect(q('[data-will-install]')).toBeNull();
    await view.unmount();
  });
  it('shows what the address offers before adding, and a changed address clears it', async () => {
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({ sites: [] }),
      'POST /v1/registry-sites/offers': () => offersOf(),
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    await typeInto(q('[data-site-address]'), 'https://market.example.org');
    await click(q('[data-site-add]'));
    await settle();
    expect(q('[data-will-install]')?.textContent).toContain('It offers 2 MCP servers.');
    // The add fetches the site again, so the preview is a sample of today's catalog and says so.
    expect(q('[data-will-install-note]')?.textContent).toBe(
      'A first look at what this site lists today; it can change.',
    );
    expect(q('[data-will-install-item="io.example/weather"]')?.textContent).toContain('MCP server · 1.2.3');
    expect(q('[data-will-install-more]')).toBeNull();
    await click(q('[data-site-cancel]'));
    expect(q('[data-will-install]')).toBeNull();
    await click(q('[data-site-add]'));
    await settle();
    expect(q('[data-will-install]')).not.toBeNull();
    await typeInto(q('[data-site-address]'), 'https://market.example.org/other');
    expect(q('[data-will-install]')).toBeNull();
    expect(fake.calls.filter(call => call.method === 'POST' && call.path === '/v1/registry-sites')).toHaveLength(0);
    await view.unmount();
  });
  it('says when the list is only the first page, counts what is not drawn, and offers no add for a site already added', async () => {
    const many = Array.from({ length: 25 }, (_, index) => ({ name: `io.example/s${index}`, kind: 'mcp' as const }));
    let current = offersOf({ offers: many, total: 40, more: true });
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({ sites: [] }),
      'POST /v1/registry-sites/offers': () => current,
    });
    const view = await mount(<MarketplaceSites connection={connection} createClient={fake.factory} />);
    await settle();
    await typeInto(q('[data-site-address]'), 'https://market.example.org');
    await click(q('[data-site-add]'));
    await settle();
    expect(q('[data-will-install]')?.textContent).toContain('It offers at least 40 MCP servers, on its first page.');
    expect(q('[data-will-install-more]')?.textContent).toBe('And 15 more. The first 25 are shown.');
    await click(q('[data-site-cancel]'));
    current = offersOf({ added: true, offers: [], total: 0 });
    await click(q('[data-site-add]'));
    await settle();
    expect(q('[data-will-install]')?.textContent).toContain('It lists no servers.');
    expect(q('[data-site-already]')?.textContent).toBe('This site is already added.');
    expect(q('[data-site-confirm]')).toBeNull();
    expect(q('[data-site-cancel]')?.textContent).toBe('Close');
    await view.unmount();
  });
  it('shows refusal sentences below the field, preserving the address for correction', async () => {
    const fake = fakeClient({
      'GET /v1/registry-sites': () => ({ sites: [] }),
      'POST /v1/registry-sites/offers': () => {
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
