import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { mount } from '@ferretry/app/testing';
import { DownloadLinksList } from '../../../../app/features/registries/download-links-list.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { AT, downloadLink, downloadList, LINK_ID, madeDownload } from '../support/download-links.ts';
import { ITEM } from '../support/registry-views.ts';
import { fakeClient } from '../support/registry-client.ts';
import { byText, click, settle } from '../support/dom-form.ts';
import { deferred } from '../support/shared-screens.ts';

const clipboardBefore = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const itemBefore = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
afterEach(() => {
  if (clipboardBefore === undefined) Reflect.deleteProperty(navigator, 'clipboard');
  else Object.defineProperty(navigator, 'clipboard', clipboardBefore);
  if (itemBefore === undefined) Reflect.deleteProperty(globalThis, 'ClipboardItem');
  else Object.defineProperty(globalThis, 'ClipboardItem', itemBefore);
});
class PromisedClipboardItem {
  constructor(readonly data: Record<string, Promise<Blob>>) {}
}

beforeEach(() => {
  document.body.replaceChildren();
});
const q = (selector: string): HTMLElement | null => document.querySelector(selector);
const text = (): string => document.body.textContent ?? '';
const connection = daemonConnection({ daemonId: 'alpha' });

describe('Your links', () => {
  it('starts a promised clipboard write inside the press, before the machine answers', async () => {
    const answer = deferred<{ url: string }>();
    let written: Promise<Blob> | undefined;
    let started = false;
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: PromisedClipboardItem });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async (items: PromisedClipboardItem[]) => {
          started = true;
          written = items[0]?.data['text/plain'];
          await written;
        },
      },
    });
    const fake = fakeClient({
      'GET /v1/registry-links': () => downloadList([downloadLink({ kind: 'public' })]),
      [`POST /v1/registry-links/${LINK_ID}/copy`]: () => answer.promise,
    });
    const view = await mount(<DownloadLinksList connection={connection} createClient={fake.factory} />);
    await settle();
    await click(q('[data-download-list-copy]'));
    expect(started).toBe(true);
    expect(q('[data-download-result]')).toBeNull();
    answer.resolve({ url: madeDownload().url });
    await settle();
    expect(await (await written)?.text()).toBe(madeDownload().url);
    expect(text()).toContain('Link copied.');
    expect(q('[data-download-address]')).toBeNull();
    await view.unmount();
  });
  for (const promised of [true, false])
    it(`offers a fresh Copy press after clipboard refusal (ClipboardItem=${promised})`, async () => {
      let presses = 0;
      const copied: string[] = [];
      Object.defineProperty(globalThis, 'ClipboardItem', {
        configurable: true,
        value: promised ? PromisedClipboardItem : undefined,
      });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: async () => {
            presses++;
            throw new Error(madeDownload().url);
          },
          writeText: async (url: string) => {
            if (++presses === 1) throw new Error(url);
            copied.push(url);
          },
        },
      });
      const fake = fakeClient({
        'GET /v1/registry-links': () => downloadList([downloadLink({ kind: 'public' })]),
        [`POST /v1/registry-links/${LINK_ID}/copy`]: () => ({ url: madeDownload().url }),
      });
      const view = await mount(<DownloadLinksList connection={connection} createClient={fake.factory} />);
      await settle();
      await click(q('[data-download-list-copy]'));
      await settle();
      expect(text()).toContain('Press Copy once more.');
      expect(text()).not.toContain('The machine could not be reached');
      expect((q('[data-download-address]') as HTMLInputElement | null)?.value).toBe(madeDownload().url);
      expect(q('[data-registry-failure]')).toBeNull();
      expect(q('[role="status"]')?.textContent ?? '').not.toContain(madeDownload().url);
      expect(q('[data-download-new]')).toBeNull();
      await click(q('[data-download-copy]'));
      expect(copied).toEqual([madeDownload().url]);
      expect(fake.calls.filter(call => call.method === 'POST')).toHaveLength(1);
      await view.unmount();
    });
  it('keeps a machine-copy failure separate from a clipboard refusal and never echoes its error', async () => {
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: PromisedClipboardItem });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async () => {
          throw new Error(madeDownload().url);
        },
      },
    });
    const fake = fakeClient({
      'GET /v1/registry-links': () => downloadList([downloadLink({ kind: 'public' })]),
      [`POST /v1/registry-links/${LINK_ID}/copy`]: () => {
        throw new Error(madeDownload().url);
      },
    });
    const view = await mount(<DownloadLinksList connection={connection} createClient={fake.factory} />);
    await settle();
    await click(q('[data-download-list-copy]'));
    await settle();
    expect(q('[data-registry-failure]')?.textContent).toContain('The machine could not be reached');
    expect(text()).not.toContain(madeDownload().url);
    expect(text()).not.toContain('Press Copy once more.');
    expect(q('[data-download-result]')).toBeNull();
    await view.unmount();
  });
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
