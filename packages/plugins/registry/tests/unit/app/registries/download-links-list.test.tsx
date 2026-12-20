import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { mount } from '@ferretry/app/testing';
import { DownloadLinksList } from '../../../../app/features/registries/download-links-list.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { AT, downloadLink, downloadList, LINK_ID, madeDownload } from '../support/download-links.ts';
import { ITEM } from '../support/registry-views.ts';
import { fakeClient } from '../support/registry-client.ts';
import { byText, click, settle } from '../support/dom-form.ts';

beforeEach(() => {
  document.body.replaceChildren();
});
const q = (selector: string): HTMLElement | null => document.querySelector(selector);
const text = (): string => document.body.textContent ?? '';
const connection = daemonConnection({ daemonId: 'alpha' });

describe('Your links', () => {
  it('lists fetch counts and ends, offers public Copy on a press, and never reconstructs one-time addresses', async () => {
    const links = [
      downloadLink({ kind: 'public', opens: 3 }),
      downloadLink({ linkId: `lnk_${'o'.repeat(22)}`, opens: 1 }),
    ];
    const fake = fakeClient({
      'GET /v1/registry-links': () => downloadList(links),
      [`POST /v1/registry-links/${LINK_ID}/copy`]: () => ({ url: madeDownload().url }),
    });
    const copied: string[] = [];
    const view = await mount(
      <DownloadLinksList
        connection={connection}
        createClient={fake.factory}
        copyText={async value => {
          copied.push(value);
        }}
      />,
    );
    await settle();
    expect(text()).toContain('Opened 3 times');
    expect(text()).toContain('Opened 1 time');
    expect(text()).toContain('Anyone with the link');
    expect(text()).toContain('Opens once');
    expect(text()).toContain('Copies already opened stay');
    expect(text()).toContain('Its address was shown once');
    expect(document.querySelectorAll('[data-download-list-copy]')).toHaveLength(1);
    expect(copied).toEqual([]);
    expect(fake.calls).toHaveLength(1);
    await click(q('[data-download-list-copy]'));
    await settle();
    expect(copied).toEqual([madeDownload().url]);
    expect(text()).not.toContain(madeDownload().url);
    await view.unmount();
  });
  it('confirms End with the consequence, waits for the owner route, then reads the list again', async () => {
    let ended = false;
    const fake = fakeClient({
      'GET /v1/registry-links': () => downloadList([downloadLink({ state: ended ? 'ended' : 'live' })]),
      [`DELETE /v1/registry-links/${LINK_ID}`]: () => {
        ended = true;
        return downloadLink({ state: 'ended' });
      },
    });
    const view = await mount(<DownloadLinksList connection={connection} createClient={fake.factory} />);
    await settle();
    await click(q('[data-download-end]'));
    expect(text()).toContain('New opens stop; copies already opened stay');
    expect(fake.calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
    await click(byText(document, 'button', 'Keep link'));
    expect(q('[role="alertdialog"]')).toBeNull();
    await click(q('[data-download-end]'));
    await click(q('[data-download-end-confirm]'));
    await settle();
    expect(ended).toBe(true);
    expect(fake.calls.filter(call => call.method === 'GET')).toHaveLength(2);
    expect(q('[data-download-end]')).toBeNull();
    await view.unmount();
  });
  it('does not offer Copy or End for expired/used/ended links and exposes offline/lapsed count limits', async () => {
    const links = [
      downloadLink({ kind: 'public', expiresAt: AT, opens: 0 }),
      downloadLink({ linkId: `lnk_${'u'.repeat(22)}`, state: 'used', storeState: 'unreachable' }),
      downloadLink({ linkId: `lnk_${'e'.repeat(22)}`, state: 'ended', storeState: 'lapsed' }),
    ];
    const fake = fakeClient({
      'GET /v1/registry-links': () => ({ ...downloadList(links), sentence: 'One link needs attention.' }),
    });
    const view = await mount(<DownloadLinksList connection={connection} createClient={fake.factory} />);
    await settle();
    expect(q('[data-download-list-copy]')).toBeNull();
    expect(q('[data-download-end]')).toBeNull();
    expect(text()).toContain('Expired');
    expect(text()).toContain('These counts may be out of date');
    expect(text()).toContain('trying to restore it');
    expect(text()).toContain('One link needs attention');
    await view.unmount();
  });
  it('an empty filtered list can retry a failed read', async () => {
    let failed = true;
    const fake = fakeClient({
      [`GET /v1/registry-links?itemId=${ITEM}`]: () => {
        if (failed) throw new Error('unreachable');
        return downloadList([]);
      },
    });
    const view = await mount(<DownloadLinksList connection={connection} itemId={ITEM} createClient={fake.factory} />);
    await settle();
    expect(text()).toContain('Reconnect');
    failed = false;
    await click(q('[data-registry-preview-again]'));
    await settle();
    expect(text()).toContain('No links yet');
    await click(byText(document, 'button', 'Refresh links'));
    await settle();
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls.map(call => call.quiet)).toEqual([undefined, false, false]);
    await view.unmount();
  });
  it('a denied End keeps the row and offers a safe retry without echoing a transport error', async () => {
    const fake = fakeClient({
      'GET /v1/registry-links': () => downloadList(),
      [`DELETE /v1/registry-links/${LINK_ID}`]: () => {
        throw new DaemonCallError(503, 'signing_unavailable', madeDownload().url);
      },
    });
    const view = await mount(<DownloadLinksList connection={connection} createClient={fake.factory} />);
    await settle();
    await click(q('[data-download-end]'));
    await click(q('[data-download-end-confirm]'));
    await settle();
    expect(text()).toContain('Check its identity');
    expect(text()).not.toContain(madeDownload().url);
    expect(q('[data-download-link-row]')).not.toBeNull();
    await view.unmount();
  });
});
