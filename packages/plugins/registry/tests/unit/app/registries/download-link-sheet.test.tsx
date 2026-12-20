import { beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { mount, must } from '@ferretry/app/testing';
import { DownloadLinkSheet } from '../../../../app/features/registries/download-link-sheet.tsx';
import { DownloadLinkResult } from '../../../../app/features/registries/download-link-result.tsx';
import { ShareChoiceSheet } from '../../../../app/features/registries/share-choice-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { downloadPreview, madeDownload } from '../support/download-links.ts';
import { DIGEST, ITEM, ownedRegistry } from '../support/registry-views.ts';
import { fakeClient } from '../support/registry-client.ts';
import { click, settle, typeInto } from '../support/dom-form.ts';
import { choose, labelsOf } from '../support/select-box.ts';

beforeEach(() => {
  document.body.replaceChildren();
});
const q = (selector: string): HTMLElement | null => document.querySelector(selector);
const text = (): string => document.body.textContent ?? '';
const connection = daemonConnection({ daemonId: 'alpha' });
async function open(extra: Parameters<typeof fakeClient>[0] = {}) {
  const fake = fakeClient({
    'GET /v1/registry-links/store': () => ({
      available: true,
      origin: 'https://links.example.test',
      sentence: 'Ready',
    }),
    'POST /v1/registry-links/preview': () => downloadPreview(),
    'POST /v1/registry-links': () => madeDownload(),
    ...extra,
  });
  const copied: string[] = [];
  const shared: string[] = [];
  const view = await mount(
    <DownloadLinkSheet
      connection={connection}
      createClient={fake.factory}
      selection={{ itemId: ITEM, version: 2 }}
      label="pdf-tools"
      onClose={() => {}}
      copyText={async value => {
        copied.push(value);
      }}
      shareText={async value => {
        shared.push(value);
      }}
    />,
  );
  await settle();
  return { fake, view, copied, shared };
}

describe('make a download link', () => {
  it('previews the frozen files and encrypted store before any mint, with Opens once / one day by default', async () => {
    const { fake, view } = await open();
    expect(text()).toContain('What leaves this machine');
    expect(text()).toContain('# pdf tools');
    expect(text()).toContain('https://links.example.test');
    expect(text()).toContain('Secret names are shared; secret values stay');
    expect(text()).toContain('The first person who opens it uses it up');
    expect((q('[data-download-kind="one-time"]') as HTMLInputElement).checked).toBe(true);
    expect(q('[role="combobox"]')?.textContent).toContain('1 day');
    expect(fake.calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'GET /v1/registry-links/store',
      'POST /v1/registry-links/preview',
    ]);
    await click(q('[data-download-make]'));
    await settle();
    expect(fake.calls.at(-1)?.body).toEqual({
      item: { itemId: ITEM, version: 2, digest: DIGEST },
      kind: 'one-time',
      expires: '1d',
    });
    expect(text()).toContain('Copy or share it before closing');
    expect(q('[data-download-qr] svg')).not.toBeNull();
    expect(q('[data-download-address]')?.tagName).toBe('INPUT');
    expect(document.querySelector('a[href*="#"]')).toBeNull();
    expect(document.querySelector('[role="status"]')?.textContent ?? '').not.toContain(madeDownload().url);
    await click(q('[data-download-copy]'));
    await click(q('[data-download-native-share]'));
    await settle();
    expect(fake.calls.filter(call => call.method === 'POST' && call.path === '/v1/registry-links')).toHaveLength(1);
    await view.unmount();
    expect(q('[data-download-address]')).toBeNull();
  });
  it('gives Anyone its own expiry/cap choices and an explicit Never ends warning', async () => {
    const { fake, view } = await open();
    await click(q('[data-download-kind="public"]'));
    expect(await labelsOf(must(q('[role="combobox"]'), 'expiry choices'))).toEqual([
      '1 day',
      '7 days',
      '30 days',
      'Never ends',
    ]);
    await choose(must(q('[role="combobox"]'), 'expiry choices'), 'Never ends');
    expect(q('[data-download-never]')?.textContent).toContain('Anyone who gets it');
    await typeInto(q('[data-download-cap]'), '0');
    expect((q('[data-download-make]') as HTMLButtonElement).disabled).toBe(true);
    await typeInto(q('[data-download-cap]'), '50');
    await click(q('[data-download-make]'));
    await settle();
    expect(fake.calls.at(-1)?.body).toMatchObject({ kind: 'public', expires: 'never', installCap: 50 });
    await view.unmount();
  });
  it('checks availability before preview and never mints from an unavailable store', async () => {
    const { fake, view } = await open({
      'GET /v1/registry-links/store': () => ({ available: false, sentence: 'Off' }),
    });
    expect(text()).toContain('The link store is unavailable');
    expect(fake.calls).toHaveLength(1);
    expect(q('[data-download-make]')).toBeNull();
    await view.unmount();
  });
  for (const change of [{ tooBig: true }, { problems: [{ subject: 'file', reason: 'excluded' }] }])
    it(`does not share an incomplete or oversized preview (${JSON.stringify(change)})`, async () => {
      const { fake, view } = await open({ 'POST /v1/registry-links/preview': () => downloadPreview(change) });
      expect((q('[data-download-make]') as HTMLButtonElement).disabled).toBe(true);
      await click(q('[data-download-make]'));
      expect(fake.calls.some(call => call.path === '/v1/registry-links')).toBe(false);
      await view.unmount();
    });
  it('failed previews retry without a mint, and a changed-since-preview mint requires a new preview', async () => {
    let previews = 0;
    const { fake, view } = await open({
      'POST /v1/registry-links/preview': () => {
        if (++previews === 1) throw new Error('unreachable');
        return downloadPreview();
      },
      'POST /v1/registry-links': () => {
        throw new DaemonCallError(409, 'changed_since_preview', 'private transport message');
      },
    });
    expect(text()).toContain('Reconnect');
    await click(q('[data-registry-preview-again]'));
    await settle();
    expect(q('[data-download-make]')).not.toBeNull();
    expect(fake.calls.filter(call => call.path === '/v1/registry-links/store').map(call => call.quiet)).toEqual([
      undefined,
      false,
    ]);
    await click(q('[data-download-make]'));
    await settle();
    expect(q('[data-download-make]')).toBeNull();
    expect(text()).toContain('Check Your links before making another');
    expect(text()).not.toContain('private transport message');
    await click(q('[data-registry-preview-again]'));
    await settle();
    expect(previews).toBe(3);
    expect(fake.calls.filter(call => call.path === '/v1/registry-links')).toHaveLength(1);
    await view.unmount();
  });
  it('ignores duplicate Make presses while a mint is pending and offers a fresh preview afterwards', async () => {
    let resolve: (value: ReturnType<typeof madeDownload>) => void = () => {};
    const pending = new Promise<ReturnType<typeof madeDownload>>(done => {
      resolve = done;
    });
    const { fake, view } = await open({ 'POST /v1/registry-links': () => pending });
    await click(q('[data-download-make]'));
    await click(q('[data-download-make]'));
    expect(fake.calls.filter(call => call.path === '/v1/registry-links')).toHaveLength(1);
    resolve(madeDownload());
    await settle();
    await click(q('[data-download-new]'));
    await settle();
    expect(fake.calls.filter(call => call.path.endsWith('/preview'))).toHaveLength(2);
    await view.unmount();
  });
});

describe('deliver a download link', () => {
  it('copies/shares the full address only on a press; no URL reaches title or live text', async () => {
    const made = madeDownload();
    const copied: string[] = [];
    const shared: string[] = [];
    const view = await mount(
      <DownloadLinkResult
        made={made}
        onNew={() => {}}
        copyText={async value => {
          copied.push(value);
        }}
        shareText={async value => {
          shared.push(value);
        }}
      />,
    );
    expect(copied).toEqual([]);
    expect(shared).toEqual([]);
    await click(q('[data-download-copy]'));
    await click(q('[data-download-native-share]'));
    expect(copied).toEqual([made.url]);
    expect(shared).toEqual([made.url]);
    expect(document.title).not.toContain(made.url);
    expect(q('[data-download-qr] svg')?.getAttribute('aria-label')).not.toContain(made.url);
    await view.unmount();
  });
  it('says how to recover from clipboard failure without leaking an error message', async () => {
    const view = await mount(
      <DownloadLinkResult
        made={madeDownload()}
        onNew={() => {}}
        copyText={async () => {
          throw new Error(madeDownload().url);
        }}
      />,
    );
    await click(q('[data-download-copy]'));
    expect(text()).toContain('Select the address and copy it');
    expect(q('[role="status"]')?.textContent).not.toContain(madeDownload().url);
    await view.unmount();
  });
  it('a cancelled share is quiet; a failed share offers Copy', async () => {
    let fail = false;
    const view = await mount(
      <DownloadLinkResult
        made={madeDownload()}
        onNew={() => {}}
        shareText={async () => {
          throw fail ? new Error('failed') : new DOMException('cancelled', 'AbortError');
        }}
      />,
    );
    await click(q('[data-download-native-share]'));
    expect(text()).not.toContain('Could not share');
    fail = true;
    await click(q('[data-download-native-share]'));
    expect(text()).toContain('Copy the link instead');
    await view.unmount();
  });
  it('does not display or deliver an expired address', async () => {
    const view = await mount(
      <DownloadLinkResult made={madeDownload({ expiresAt: '2020-01-01T00:00:00.000Z' })} onNew={() => {}} />,
    );
    expect(q('[data-download-address]')).toBeNull();
    expect(q('[data-download-copy]')).toBeNull();
    expect(text()).toContain('This link has expired');
    await view.unmount();
  });
});

describe('share choices', () => {
  it('a registry offers only an invitation through the existing sheet', async () => {
    const fake = fakeClient({ 'GET /v1/registry-members': () => ({ members: [] }) });
    const view = await mount(
      <ShareChoiceSheet
        connection={connection}
        createClient={fake.factory}
        label="Team skills"
        registries={[ownedRegistry()]}
        onClose={() => {}}
      />,
    );
    expect(q('[data-share-send-copy]')).toBeNull();
    expect(text()).toContain('every item in Team skills');
    await click(q('[data-share-invite-registry]'));
    await settle();
    expect(q('[data-registry-sheet="share"]')).not.toBeNull();
    expect(fake.calls.map(call => call.path)).toEqual(['/v1/registry-members']);
    await view.unmount();
  });
  it('an unlisted item can send a copy without inventing registry membership', async () => {
    const { client, factory } = fakeClient({
      'GET /v1/registry-links/store': () => ({ available: false, sentence: 'Off' }),
    });
    const view = await mount(
      <ShareChoiceSheet
        connection={connection}
        createClient={factory}
        label="pdf-tools"
        selection={{ source: { kind: 'skill', skill: 'pdf-tools' } }}
        registries={[]}
        onClose={() => {}}
      />,
    );
    expect(q('[data-share-invite-registry]')).toBeNull();
    expect(text()).toContain('publish this item in one first');
    await click(q('[data-share-send-copy]'));
    await settle();
    expect(q('[data-registry-sheet="download-link"]')).not.toBeNull();
    expect(client).toBeDefined();
    await view.unmount();
  });
});
