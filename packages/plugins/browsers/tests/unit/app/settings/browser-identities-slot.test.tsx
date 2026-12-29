import { describe, expect, it } from 'bun:test';
import { interact, mount, must, noteClientDaemon, WithSlotPanels } from '@ferretry/app/testing';
import { BrowserIdentitiesSection } from '../../../../app/features/settings/browser-identities-section.tsx';
import { BROWSER_IDENTITY_ACCOUNTS_SLOT, isBrowserIdentityAccountsSlotProps } from '../../../../contract/index.ts';
import type { CallClient } from '../../../../app/lib/clients.ts';
import { recordingClient } from '../../../support/app/client.ts';

/**
 * Settings › Browser › Identities OFFERS `browsers.identity-accounts` under each identity and draws whatever a plugin places
 * there (Accounts: "Signed-in accounts"). Browsers reads no account itself: the slot name and the identity's key are the whole
 * agreement (Accounts' own `tests/unit/app/slots.test.ts` pairs the name).
 */
const IDENTITIES = {
  maxRunning: 4,
  identities: [
    { identity: 'agent', builtIn: true, engine: 'chromium', running: false },
    { identity: 'work', builtIn: false, engine: 'chromium', running: false },
  ],
};

const DOCUMENT = { config: {}, text: 'mode: headless\n', etag: 'e1', held: false, stealthHeld: false } as never;
const Section = ({ client: bound }: { readonly client: CallClient }) => (
  <BrowserIdentitiesSection
    authority={null}
    client={bound}
    document={DOCUMENT}
    onConfirm={() => undefined}
    presses={0}
    save={async () => ({ kind: 'applied' }) as never}
  />
);

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

const client = () =>
  recordingClient(route => {
    if (route === 'GET /v1/config/file')
      return { path: 'browsers.yaml', exists: true, text: 'mode: headless\n', etag: 'e1', state: 'ok' };
    if (route === 'GET /v1/config/status') return { directory: '/x', files: [], issues: [], pending: [] };
    if (route === 'GET /v1/browser/identities') return IDENTITIES;
    if (route === 'GET /v1/browser/state') return { state: 'running' };
    if (route === 'GET /v1/grants')
      return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
    if (route === 'GET /v1/secrets') return { health: 'ready', secrets: [] };
    return new Error(`no route ${route}`);
  });

const slots = {
  [BROWSER_IDENTITY_ACCOUNTS_SLOT]: [
    {
      plugin: 'accounts',
      id: 'identity-accounts',
      view: (props: Record<string, unknown>) => (
        <i data-test-slot="identity-accounts" data-test-props={JSON.stringify(props)} />
      ),
    },
  ],
};

describe('the slot each identity offers', () => {
  it('is named as Accounts writes it, and its props are the identity’s key', () => {
    expect(BROWSER_IDENTITY_ACCOUNTS_SLOT).toBe('browsers.identity-accounts');
    expect(isBrowserIdentityAccountsSlotProps({ identity: 'work' })).toBe(true);
    expect(isBrowserIdentityAccountsSlotProps({ identity: 3 })).toBe(false);
    expect(isBrowserIdentityAccountsSlotProps(null)).toBe(false);
  });

  it('mounts the placed panel under every identity, handing it that identity’s key', async () => {
    const recorded = client();
    noteClientDaemon(recorded.client, 'studio');
    const view = await mount(
      <WithSlotPanels slots={slots}>
        <Section client={recorded.client} />
      </WithSlotPanels>,
    );
    await settle();
    try {
      const drawn = [...view.container.querySelectorAll('[data-test-slot="identity-accounts"]')].map(node =>
        JSON.parse(node.getAttribute('data-test-props') ?? '{}'),
      );
      expect(drawn).toEqual([{ identity: 'agent' }, { identity: 'work' }]);
      const work = must(view.container.querySelector('[data-browser-identity="work"]'), 'work');
      expect(work.querySelector('[data-test-slot="identity-accounts"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('draws no slot where the client is not a machine’s, and nothing where no plugin fills it', async () => {
    const plain = client();
    const bare = await mount(<Section client={plain.client} />);
    await settle();
    const unfilled = client();
    noteClientDaemon(unfilled.client, 'studio');
    const empty = await mount(
      <WithSlotPanels slots={{}}>
        <Section client={unfilled.client} />
      </WithSlotPanels>,
    );
    await settle();
    try {
      expect(bare.container.querySelector('[data-browser-identity="work"]')).not.toBeNull();
      expect(bare.container.querySelector('[data-slot]')).toBeNull();
      expect(empty.container.querySelector('[data-slot]')).toBeNull();
    } finally {
      await bare.unmount();
      await empty.unmount();
    }
  });
});
