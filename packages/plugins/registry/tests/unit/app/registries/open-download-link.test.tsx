import { beforeEach, expect, test } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { DaemonCallError } from '@ferretry/app';
import { OpenDownloadLink, LOST_DOWNLOAD } from '../../../../app/features/registries/open-download-link.tsx';
import { LinkInstallSheet } from '../../../../app/features/registries/link-install-sheet.tsx';
import { DownloadLinkTab } from '../../../../app/lib/download-link-tab.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryLinkOpenedSchema, formatLinkFragment, LINK_GONE_SENTENCE } from '../../../../contract/wire/index.ts';
import { linkWorld } from '../../../support/worker/links.ts';
import { fakeClient } from '../support/registry-client.ts';
import { installPreview } from '../support/registry-views.ts';
import { byText, click, settle } from '../support/dom-form.ts';

beforeEach(() => {
  document.body.replaceChildren();
});
const text = () => document.body.textContent ?? '';
const button = (label: string) => byText(document, 'button', label);

async function fixture(
  options: { paired?: number; failReady?: boolean; failDelivery?: boolean; failFetch?: string; known?: string } = {},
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
      return { ready: true };
    },
    'POST /v1/registry/links/open': () => {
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
      if (options.failFetch) throw Error(options.failFetch);
      fetched();
      return w.bundle;
    },
  };
  const props = {
    fragment: formatLinkFragment(seed),
    tab,
    network,
    defaultStore: undefined,
    pairedCount: options.paired ?? 1,
    choose: async () => chosen,
    knownName: async () => options.known,
    onPair: () => {},
    onClose: () => {},
  };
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

test('before opening only pinned fingerprint, disclosed store and peek facts show, never fetched title or files', async () => {
  const r = await fixture({ paired: 0 });
  expect(r.peeks).toBe(1);
  expect(r.fetches).toBe(0);
  expect(text()).toContain('Someone sent you a copy');
  expect(text()).toContain('links.example.test');
  expect(text()).toContain('Opening uses it up.');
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
  const { fragment: _fragment, ...resumeProps } = r.props;
  const resumed = await mount(<OpenDownloadLink {...resumeProps} />);
  await settle();
  expect(text()).toContain('Your copy is ready');
  await click(button('Continue review'));
  await settle();
  expect(r.fetches).toBe(1);
  expect(r.fake.calls.filter(call => call.path.endsWith('/resume'))).toHaveLength(1);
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
    expect(text()).toContain(failFetch === LINK_GONE_SENTENCE ? LINK_GONE_SENTENCE : LOST_DOWNLOAD);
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
