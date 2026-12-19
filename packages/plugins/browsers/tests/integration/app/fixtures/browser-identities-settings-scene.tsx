/**
 * Settings › Browser › Identities: the REAL Browser tab over a scripted client — no daemon, no network. Every identity name,
 * address and secret name is synthetic. The daemon lists `agent`, `work` (running, a proxy of its own) and `docs` (starting, with a saved proxy for its next launch); the file also
 * holds `partner`, an identity with a proxy of its own that waits for the owner.
 *
 *   ?theme=<family>-<mode>
 */

import { noteClientDaemon, registeredPanel, WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import type { CallClient } from '../../../../app/lib/clients.ts';
import { BrowserIdentitiesSection } from '../../../../app/features/settings/browser-identities-section.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

/** Written the way an owner would write them: `partner` is held, so it is in the file and not in the daemon's list. */
const CONFIG_TEXT = `mode: headless
identities:
  work:
    proxy:
      url: http://work-proxy.example.test:8080
      username: \${secret:WORK_PROXY_USER}
      password: \${secret:WORK_PROXY_PASSWORD}
  docs: {}
  partner:
    proxy:
      url: http://partner-proxy.example.test:3128
`;

const IDENTITIES = {
  maxRunning: 4,
  identities: [
    {
      identity: 'agent',
      builtIn: true,
      engine: 'chromium',
      running: false,
      lastUsedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    },
    {
      identity: 'work',
      builtIn: false,
      engine: 'chromium',
      running: true,
      startedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
      proxy: { name: 'work-proxy.example.test:8080', own: true },
      liveProxy: null,
    },
    {
      identity: 'docs',
      builtIn: false,
      engine: 'chromium',
      running: false,
      starting: true,
      proxy: { name: 'next-proxy.example.test:8080', own: true },
    },
  ],
};

/**
 * What ACCOUNTS answers (`GET /v1/accounts/sign-in-trees`), in the shape its daemon answers it (Accounts' own strict schema parses
 * it in the panel below): GitHub signs in through Google alice and both are live in `work`; nothing is noticed in `agent` or `docs`.
 * Names and hosts only, synthetic.
 */
const SIGNED_IN = {
  v: 1,
  trees: [
    {
      profile: 'work',
      nodes: [
        {
          signIn: 'si_0000000000000001',
          account: { id: 'GITHUB', label: 'GitHub' },
          place: { kind: 'site', domains: ['github.com'], match: [] },
          parent: 'si_0000000000000002',
          signedIn: true,
          seenAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        },
        {
          signIn: 'si_0000000000000002',
          account: { id: 'GOOGLE', label: 'Google alice' },
          place: { kind: 'site', domains: ['accounts.google.com'], match: [] },
          signedIn: true,
          seenAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        },
      ],
    },
  ],
};

const client: CallClient = {
  call: (async (route: string) => {
    if (route === 'GET /v1/config/file')
      return { path: 'browsers.yaml', exists: true, text: CONFIG_TEXT, etag: 'e1', state: 'pending' };
    if (route === 'GET /v1/config/status') return { directory: '/x', files: [], issues: [], pending: [] };
    if (route === 'GET /v1/browser/identities') return IDENTITIES;
    if (route === 'GET /v1/accounts/sign-in-trees') return SIGNED_IN;
    if (route === 'GET /v1/browser/state') return { state: 'running' };
    if (route === 'GET /v1/grants')
      return { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] };
    if (route === 'GET /v1/secrets') return { health: 'ready', secrets: [] };
    throw new Error(`the picture asks nothing of ${route}`);
  }) as CallClient['call'],
};

// The section is a machine's own half (its client is a machine's); Accounts' REAL panel is placed in the slot each identity offers,
// built from the app's registry over the same fake machine, exactly as the shell builds it. The stub shell has no grants cache, so
// the section is drawn directly (the tab around it reads the change authority from the shell).
const DOCUMENT = {
  config: {
    identities: {
      work: {},
      docs: {},
      partner: { proxy: { url: 'http://partner-proxy.example.test:3128' } },
    },
  },
  text: CONFIG_TEXT,
  etag: 'e1',
  held: true,
  stealthHeld: false,
} as never;
noteClientDaemon(client, 'studio');
const accountsPanel = registeredPanel('accounts', 'identity-accounts', { call: client.call });

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="flex min-w-0 flex-col gap-5 bg-bg p-panel" data-scene="identities">
    <WithSlotPanels slots={{ 'browsers.identity-accounts': [accountsPanel] }}>
      <BrowserIdentitiesSection
        authority={null}
        client={client}
        document={DOCUMENT}
        save={async () => ({ kind: 'applied' }) as never}
      />
    </WithSlotPanels>
  </div>,
);
