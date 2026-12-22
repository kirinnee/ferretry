import { beforeEach, expect, test } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { DaemonCallError, UnsavedChangesGuard } from '@ferretry/app';
import { DownloadOpeningGuard } from '../../../../app/views/download-link-view.tsx';
import { DownloadNotSpent } from '../../../../app/lib/download-link-network.ts';
import { OpenDownloadLink, LOST_DOWNLOAD } from '../../../../app/features/registries/open-download-link.tsx';
import { LinkInstallSheet } from '../../../../app/features/registries/link-install-sheet.tsx';
import { DownloadLinkTab } from '../../../../app/lib/download-link-tab.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryLinkOpenedSchema, LINK_GONE_SENTENCE } from '../../../../contract/wire/index.ts';
import { linkWorld } from '../../../support/worker/links.ts';
import { fakeClient } from '../support/registry-client.ts';
import { installPreview } from '../support/registry-views.ts';
import { byText, click, settle } from '../support/dom-form.ts';

beforeEach(() => {
  document.body.replaceChildren();
});
const text = () => document.body.textContent ?? '';
const button = (label: string) => byText(document, 'button', label);

/** The seed is nowhere in the page, and the signer shows as its fingerprint head only: never the whole identifier. */
const expectSeedAndSignerHidden = (seed: { readonly key: string; readonly publisher: string }): void => {
  const full = seed.publisher.replace(/^fy_daemon_/u, '');
  expect(text()).not.toContain(seed.key);
  expect(text()).not.toContain(full);
  expect(text()).not.toContain('fy_daemon_');
  expect(document.querySelector('[data-fingerprint]')?.textContent).toBe(`${full.slice(0, 10)}…`);
};

async function fixture(
  options: {
    paired?: number;
    failReady?: boolean;
    scopes?: string[];
    beforeFetch?: () => Promise<void>;
    beforeDelivery?: () => Promise<void>;
    failDelivery?: boolean;
    failFetch?: string;
    known?: string;
  } = {},
) {
  const w = await linkWorld();
  const now = Date.now();
  const seed = {
    key: 'A'.repeat(43),
    bundleId: w.secrets.bundleId,
    publisher: w.link.publisher,
    storeOrigin: 'https://links.example.test',
  };
  const opened = RegistryLinkOpenedSchema.parse({
    openedId: `cip_${'A'.repeat(22)}`,
    expiresAt: new Date(now + 600_000).toISOString(),
    provenance: {
      source: 'link',
      publisher: w.link.publisher,
      publisherName: w.link.publisherName,
      linkId: w.link.linkId,
      itemId: w.item.itemId,
      kind: 'skill',
      name: w.item.name,
      version: 3,
      digest: w.link.item.digest,
    },
    summary: w.item.summary,
    kind: 'one-time',
  });
  let fetches = 0;
  let peeks = 0;
  let delivery = 0;
  const storage = new Map<string, string>();
  const tab = new DownloadLinkTab({
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => {
      storage.set(key, value);
    },
    removeItem: key => {
      storage.delete(key);
    },
  });
  const fake = fakeClient({
    'GET /v1/registry/links/ready': () => {
      if (options.failReady) throw Error('locked');
      return { ready: true, scopes: options.scopes ?? ['machine', 'project', 'runtime'] };
    },
    'POST /v1/registry/links/open': async () => {
      await options.beforeDelivery?.();
      if (options.failDelivery && delivery++ === 0) throw Error('unreachable');
      return opened;
    },
    'POST /v1/registry/links/resume': () => opened,
  });
  const chosen = {
    machine: { connection: daemonConnection({ daemonId: 'alpha' }), name: 'My laptop' },
    host: { createClient: fake.factory, projects: [], runtimes: [] },
  };
  const network = {
    peek: async () => {
      peeks++;
      return { version: 1 as const, kind: 'one-time' as const };
    },
    open: async (_seed: unknown, _origin: string, fetched: () => void) => {
      fetches++;
      await options.beforeFetch?.();
      if (options.failFetch) throw Error(options.failFetch);
      fetched();
      return w.bundle;
    },
  };
  const props = {
    tab,
    network,
    defaultStore: undefined,
    pairedCount: options.paired ?? 1,
    choose: async () => chosen,
    knownName: async () => options.known,
    onPair: () => {},
    onClose: () => {},
  };
  tab.seed(seed);
  const view = await mount(<OpenDownloadLink {...props} />);
  await settle();
  return {
    w,
    seed,
    opened,
    props,
    view,
    tab,
    storage,
    fake,
    chosen,
    get fetches() {
      return fetches;
    },
    get peeks() {
      return peeks;
    },
  };
}

test.each(['fetch', 'delivery'])(
  'leaving during one-time %s still saves the opened id, and remount resumes it',
  async stage => {
    let release = () => {};
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const r = await fixture(stage === 'fetch' ? { beforeFetch: () => waiting } : { beforeDelivery: () => waiting });
    const guard = await mount(
      <UnsavedChangesGuard>
        <DownloadOpeningGuard tab={r.tab} />
      </UnsavedChangesGuard>,
    );
    await click(button('Choose a machine'));
    await settle();
    await click(button('Open copy'));
    await settle();
    expect(r.fetches).toBe(1);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    await r.view.unmount();
    release();
    await settle();
    expect(r.tab.read()).toMatchObject({ state: 'opened', openedId: r.opened.openedId });
    const view = await mount(<OpenDownloadLink {...r.props} />);
    await settle();
    expect(text()).toContain('Review ends at');
    expect(r.fetches).toBe(1);
    const settled = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(settled);
    expect(settled.defaultPrevented).toBe(false);
    await view.unmount();
    await guard.unmount();
  },
);

test('a 429 leaves the same seed available to retry without re-peeking', async () => {
  const r = await fixture();
  let refusals = 1;
  const original = r.props.network.open;
  r.props.network.open = async (...args) => {
    if (refusals-- > 0) throw new DownloadNotSpent(17);
    return await original(...args);
  };
  await click(button('Choose a machine'));
  await settle();
  await click(button('Open copy'));
  await settle();
  expect(text()).toContain('Try again in 17 seconds');
  expect(r.tab.read()?.state).toBe('seed');
  // While the store refuses, the page still carries neither the link's seed nor the signer's full identifier.
  expectSeedAndSignerHidden(r.seed);
  await click(button('Open copy'));
  await settle();
  expect(r.tab.read()?.state).toBe('opened');
  expect(r.peeks).toBe(1);
  await r.view.unmount();
});

test('readiness without configure scopes leaves the link unused and explains another device is needed', async () => {
  const r = await fixture({ scopes: [] });
  await click(button('Choose a machine'));
  await settle();
  expect(text()).toContain(
    'This device may not install here. The link has not been used. Open it on a device that may.',
  );
  expect(text()).not.toContain('Open copy');
  expect(r.fetches).toBe(0);
  // A device that may not install here still never sees the seed or the signer's full identifier.
  expectSeedAndSignerHidden(r.seed);
  await r.view.unmount();
});

test('remounting the same arrival does not make a second automatic peek', async () => {
  const r = await fixture();
  await r.view.unmount();
  const view = await mount(<OpenDownloadLink {...r.props} />);
  await settle();
  expect(r.peeks).toBe(1);
  await view.unmount();
});

test('a project-only device is warned before opening and never offered a runtime target', async () => {
  const r = await fixture({ scopes: ['project'] });
  await click(button('Choose a machine'));
  await settle();
  expect(text()).toContain(
    'The kind is unknown until opening; an MCP setup needs permission to configure the machine.',
  );
  await click(button('Open copy'));
  await settle();
  await click(document.querySelector('[data-registry-scope] [role="combobox"]') as HTMLElement);
  expect(text()).toContain('A project');
  expect(text()).not.toContain('A runtime');
  await r.view.unmount();
});

test('before opening only pinned fingerprint, disclosed store and peek facts show, never fetched title or files', async () => {
  const r = await fixture({ paired: 0 });
  expect(r.peeks).toBe(1);
  expect(r.fetches).toBe(0);
  expect(text()).toContain('Someone sent you a copy');
  expect(text()).toContain('links.example.test');
  expect(text()).toContain('Opens once.');
  expect(text()).toContain('Pair a machine first. The link is kept in this tab and is not used up.');
  expect(text()).not.toContain(r.w.item.name);
  expect(text()).not.toContain(r.w.link.publisherName);
  expect(text()).not.toContain(r.seed.key);
  expect(document.querySelector('[data-registry-install]')).toBeNull();
  await click(button('Pair a machine'));
  expect(r.tab.read()).toMatchObject({ state: 'seed', pairingFrom: 0 });
  await r.view.unmount();
});

test('an already joined publisher label is allowed before opening, with the pinned fingerprint', async () => {
  const r = await fixture({ known: 'My team' });
  expect(text()).toContain('My team');
  expect(document.querySelector('[data-fingerprint]')).not.toBeNull();
  expect(r.fetches).toBe(0);
  await r.view.unmount();
});

test('a locked/offline chosen machine never spends the one-time link', async () => {
  const r = await fixture({ failReady: true });
  await click(button('Choose a machine'));
  await settle();
  expect(text()).toContain('The link has not been used.');
  expect(r.fetches).toBe(0);
  expect(r.tab.read()?.state).toBe('seed');
  await r.view.unmount();
});

test('a machine that goes offline after selection is checked again before the store can be spent', async () => {
  const options = { failReady: false };
  const r = await fixture(options);
  await click(button('Choose a machine'));
  await settle();
  options.failReady = true;
  await click(button('Open copy'));
  await settle();
  expect(r.fetches).toBe(0);
  expect(r.tab.read()?.state).toBe('seed');
  expect(text()).toContain('The link has not been used.');
  await r.view.unmount();
});

test('opening needs a press after machine readiness, rechecks readiness, and hands no fragment credential to the daemon', async () => {
  const r = await fixture();
  await click(button('Choose a machine'));
  await settle();
  expect(r.fetches).toBe(0);
  expect(r.fake.calls[0]?.path).toBe('/v1/registry/links/ready');
  await click(button('Open copy'));
  await settle();
  expect(r.fetches).toBe(1);
  expect(r.fake.calls.filter(call => call.path.endsWith('/ready'))).toHaveLength(2);
  const delivered = r.fake.calls.find(call => call.path === '/v1/registry/links/open');
  expect(delivered?.body).toEqual({ publisher: r.seed.publisher, bundle: r.w.bundle });
  expect(JSON.stringify(delivered)).not.toContain(r.seed.key);
  expect(r.tab.read()).toMatchObject({ state: 'opened', openedId: r.opened.openedId });
  expect(text()).toContain('From a link, signed by');
  expect(text()).toContain('Review ends at');
  expect(text()).toContain('The signer chose this name.');
  await r.view.unmount();
});

test('delivery can be retried from page memory and reload resumes by id only, without any second store fetch', async () => {
  const r = await fixture({ failDelivery: true });
  await click(button('Choose a machine'));
  await settle();
  await click(button('Open copy'));
  await settle();
  expect(r.fetches).toBe(1);
  expect(r.tab.read()).toBeUndefined();
  expect(r.storage.size).toBe(0);
  await click(button('Send it to the machine again'));
  await settle();
  expect(r.fetches).toBe(1);
  expect(r.fake.calls.filter(call => call.path.endsWith('/open'))).toHaveLength(2);
  await r.view.unmount();
  const resumed = await mount(<OpenDownloadLink {...r.props} />);
  await settle();
  expect(text()).toContain('Review ends at');
  expect(r.fetches).toBe(1);
  expect(r.fake.calls.filter(call => call.path.endsWith('/resume'))).toHaveLength(0);
  expect(text()).toContain(r.opened.provenance.name);
  await resumed.unmount();
});

test.each([LINK_GONE_SENTENCE, 'network failed'])(
  'a failed fetch clears its seed and does not offer an accidental retry: %s',
  async failFetch => {
    const r = await fixture({ failFetch });
    await click(button('Choose a machine'));
    await settle();
    await click(button('Open copy'));
    await settle();
    expect(r.fetches).toBe(1);
    expect(r.tab.read()).toBeUndefined();
    expect(text()).toContain(
      failFetch === LINK_GONE_SENTENCE ? 'It ended or was already used. Ask the sender for a new one.' : LOST_DOWNLOAD,
    );
    await r.view.unmount();
  },
);

test('an older once-only MCP copy can be explicitly reviewed with the same opened id and its deadline', async () => {
  const w = await linkWorld();
  const base = installPreview({ target: { scope: 'machine' }, secrets: [], review: [] });
  const provenance = {
    source: 'link' as const,
    publisher: w.link.publisher,
    publisherName: w.link.publisherName,
    linkId: w.link.linkId,
    itemId: w.item.itemId,
    kind: 'mcp' as const,
    name: 'example',
    version: 3,
    digest: w.link.item.digest,
  };
  const opened = RegistryLinkOpenedSchema.parse({
    openedId: `cip_${'A'.repeat(22)}`,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    provenance,
    summary: 'Example',
    kind: 'one-time',
  });
  const fake = fakeClient({
    'POST /v1/registry-installs/machine/link-preview': body => {
      if (!(body as { allowOlder?: true }).allowOlder) throw new DaemonCallError(409, 'registry_downgrade', 'Older');
      return {
        ...base,
        provenance,
        publisher: { daemonId: provenance.publisher, name: provenance.publisherName, firstSeen: true },
      };
    },
  });
  const view = await mount(
    <LinkInstallSheet
      connection={daemonConnection({ daemonId: 'alpha' })}
      host={{ createClient: fake.factory }}
      opened={opened}
      scopes={['machine', 'project', 'runtime']}
      onClose={() => {}}
    />,
  );
  await settle();
  expect(text()).toContain('Review ends at');
  await click(button('Review the older version anyway'));
  await settle();
  expect(fake.calls.at(-1)?.body).toEqual({
    openedId: opened.openedId,
    target: { scope: 'machine' },
    allowOlder: true,
  });
  expect(text()).toContain('First time you install from this signer.');
  expect(text()).not.toContain('fingerprint is pinned');
  await view.unmount();
});
