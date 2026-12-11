/**
 * The browser entry for the ONBOARDING "SIGN IN TO YOUR AI TOOLS" STEP over fake data (no daemon): the REAL `createSignInPanel` (what the
 * setup flow mounts) drawn by the REAL `FlowPage`, with Logins' REAL panels (`claude-code-sign-in`, `codex-sign-in`, `add-login`) placed in
 * the slots the page mounts them in (`WithSlotPanels`, the shell's own path). The one fake is the client: the registry's harnesses, the
 * machine's logins and Logins' own routes for a sign-in.
 *
 *   ?theme=<family>-<mode>   or   ?style=<id>&palette=<id>&mode=<light|dark>   (the three theme axes)
 *   &state=one        Claude is ready, Codex needs a sign-in (the row is open, with Sign in and Use an API key)
 *         ready       both needed one, then both are signed in a moment later (every row Ready)
 *         signing     as `one`; the test presses Sign in and the REAL Codex flow shows its link
 *   &pool=personal|work   (with state=one) every login file already names that pool; without it no file names one
 *         agy         only Antigravity is ticked (the tool whose own CLI signs in, `signIn: 'machine'`); the test presses Sign in
 *         agy-codex   Codex needs a sign-in and Antigravity is beside it
 *         builtin     only the built-in Ferretry agent is ticked and has no key login yet (Use an API key only, and the subscription sentence)
 *         builtin-claude  as `builtin`, beside Claude Code which is Ready
 *   &motion=reduced   the app's own Motion = Reduced
 */
import { LivingBackground } from '@ferretry/app/ui';
import { ACCEPTED_LOGINS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import {
  noteClientDaemon,
  registeredPanel,
  WithDeviceTheme,
  WithSlotPanels,
} from '@ferretry/app/testing/settings-shell';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  REAL_PROVIDER_PRESET_CATALOG as PROVIDER_PRESETS,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { type ReactNode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createSignInPanel } from '../../../../app/features/sign-in/sign-in-panel.tsx';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
if (params.has('style')) {
  const html = document.documentElement;
  html.setAttribute('data-style', params.get('style') ?? 'studio');
  html.setAttribute('data-palette', params.get('palette') ?? 'studio');
  html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
} else document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
if (params.get('motion') === 'reduced') document.documentElement.dataset.motion = 'reduced';
const mode = params.get('mode') === 'dark' || (params.get('theme') ?? '').endsWith('dark') ? 'dark' : 'light';
const state = params.get('state') ?? 'one';
const namedPool = params.get('pool');

const found = (version: string) => ({ found: true as const, version });
const AGY_STATE = state === 'agy' || state === 'agy-codex' || state === 'agy-driven';
/** The daemon-driven Antigravity sign-in (its own routes): the press answers the link, the code answers signed in. */
let agyFlow: Record<string, unknown> = { state: 'idle' };
const AGY_LINK =
  'https://accounts.google.com/o/oauth2/auth?access_type=offline&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback';
const BUILTIN_STATE = state === 'builtin' || state === 'builtin-claude';
const BUILTIN_KEYS = ['ferretry-free', 'ferretry-strict'];
const HARNESSES = [
  { key: 'claude-code', label: 'Claude Code', accepts: ['anthropic', 'api-key'], install: found('2.1.0') },
  { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'], install: found('0.71.0') },
  ...(BUILTIN_STATE
    ? BUILTIN_KEYS.map(key => ({
        key,
        label: key === 'ferretry-free' ? 'Ferretry (free)' : 'Ferretry (strict)',
        accepts: [...ACCEPTED_LOGINS],
        subscriptionRefusal: SUBSCRIPTION_REFUSAL,
        install: found('built in'),
      }))
    : []),
  ...(AGY_STATE
    ? [{ key: 'antigravity', label: 'Antigravity', signIn: 'machine' as const, install: found('1.5.26') }]
    : []),
];
/** The absolute command the machine resolves for Antigravity: Ferretry's own pinned download (shown only behind "Show full command"). */
const AGY_COMMAND = '/home/me/.ferretry/state/antigravity/downloads/agy/1.5.26/antigravity';
const MACHINE = {
  name: 'studio-mac',
  format: 'none',
  setUp: true,
  agentPermissions: 'auto',
  defaultRuntime: null,
  agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false },
  browserMode: 'headless',
  browserProxy: null,
  browserPorts: 'random',
  browserFirewallFailure: 'warn',
  autoResume: true,
  agendaMode: false,
  publicUsageFeed: false,
  lastAutoResume: null,
  tools: [{ harness: 'antigravity', label: 'Antigravity', installed: true, command: AGY_COMMAND, signIn: 'machine' }],
  runtimeCount: 1,
  runningSessions: 0,
  authority: { mayApply: true, applyRefusal: 'granted' },
};

const status = (word: 'ready' | 'needs_sign_in') => ({
  word,
  label: word === 'ready' ? 'Ready' : 'Sign in',
  reason: word === 'ready' ? ('access_current' as const) : ('not_signed_in' as const),
  explanation: word === 'ready' ? 'The access token is current.' : 'Not signed in on this machine.',
  lastCheckInconclusive: false,
});
const login = (harness: 'claude-code' | 'codex', word: 'ready' | 'needs_sign_in') =>
  sampleLogin(`${harness}-main`, {
    harness,
    harnesses: [harness],
    status: status(word),
    signIn: word === 'ready' ? { available: false, reason: 'already signed in' } : { available: true },
  });
const list = (...logins: ReturnType<typeof login>[]) => ({ format: 1, machine: 'studio-mac', logins });

let current =
  state === 'ready'
    ? list(login('claude-code', 'needs_sign_in'), login('codex', 'needs_sign_in'))
    : state === 'agy'
      ? list()
      : state === 'agy-codex'
        ? list(login('codex', 'needs_sign_in'))
        : state === 'builtin'
          ? list()
          : state === 'builtin-claude'
            ? list(login('claude-code', 'ready'))
            : list(login('claude-code', 'ready'), login('codex', 'needs_sign_in'));

const handlers = new Set<(event: unknown) => void>();
if (state === 'ready')
  setTimeout(() => {
    current = list(login('claude-code', 'ready'), login('codex', 'ready'));
    for (const handler of [...handlers]) handler({ id: 'codex-main', kind: 'signed-in' });
  }, 700);

const OPEN = { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
/** The device-grant sign-in the daemon starts for the Codex login: the link first, then a code. */
const FLOW = {
  harness: 'codex',
  flowId: 'flow-one',
  startedAt: '2026-11-01T10:00:00.000Z',
  expiresAt: '2026-11-01T10:10:00.000Z',
  loginId: 'codex-main',
  identity: 'codex:studio',
  state: 'awaiting-callback',
  verificationUrl: 'https://auth.example.test/oauth/authorize?state=fake',
};
/** The login files the Personal / Work choice reads and writes: one text per login, as the kernel's config routes serve it. */
const files = new Map<string, string>();
const fileOf = (path: string): string => {
  const id = path.replace(/^logins\//u, '').replace(/\.yaml$/u, '');
  const harness = id.startsWith('codex') ? 'codex' : 'claude-code';
  return files.get(path) ?? `harness: ${harness}\nstore: host\n${namedPool === null ? '' : `pool: ${namedPool}\n`}`;
};
const client = {
  call: async (route: string, options?: { query?: { path?: string }; body?: { path: string; text: string } }) => {
    if (route === 'GET /v1/config/file') {
      const path = options?.query?.path ?? '';
      return { path, exists: true, text: fileOf(path), etag: `etag-${String(files.size)}` };
    }
    if (route === 'PUT /v1/config/file' && options?.body !== undefined) {
      files.set(options.body.path, options.body.text);
      return { path: options.body.path, etag: 'etag-written', outcome: 'applied' };
    }
    if (route === 'GET /v1/onboarding') return { harnesses: HARNESSES };
    if (route === 'GET /v1/logins') return current;
    if (route === 'GET /v1/runtimes/machine') return MACHINE;
    if (route === 'GET /v1/grants') return OPEN;
    if (route === 'GET /v1/logins/presets') return PROVIDER_PRESETS;
    if (route.endsWith('/v1/antigravity/sign-in') || route.endsWith('/v1/antigravity/sign-in/code')) {
      if (route.startsWith('POST') && route.endsWith('/code')) agyFlow = { state: 'signed-in' };
      else if (route.startsWith('POST'))
        agyFlow = { state: 'awaiting-code', expiresAt: '2026-12-11T07:00:00.000Z', verificationUrl: AGY_LINK };
      else if (route.startsWith('DELETE')) agyFlow = { state: 'idle' };
      return agyFlow;
    }
    if (route === 'POST /v1/logins/sign-in' || route === 'GET /v1/logins/sign-in/:flowId') return FLOW;
    throw new Error(`unexpected route ${route}`);
  },
  subscribe: (_event: unknown, handler: (event: unknown) => void) => {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  },
} as unknown as PluginClient;
noteClientDaemon(client, 'fy_daemon_fake');

/** Logins' half gets its OWN client over the same fake daemon, one the shell never noted a daemon for (as the Codex scene does). */
const loginsClient = {
  call: (client as unknown as { call: unknown }).call,
  subscribe: (client as unknown as { subscribe: unknown }).subscribe,
};
const slots = {
  'claude-code.sign-in': [registeredPanel('logins', 'claude-code-sign-in', loginsClient)],
  'codex.sign-in': [registeredPanel('logins', 'codex-sign-in', loginsClient)],
  settings: [
    registeredPanel('logins', 'add-login', loginsClient),
    registeredPanel('antigravity', 'sign-in', loginsClient),
  ],
};

const STEP: FlowStep = {
  key: 'onboarding.sign-in',
  plugin: 'onboarding',
  id: 'sign-in',
  title: 'Sign in to your AI tools',
  phase: 'daemon',
  order: 3,
  appliesTo: [],
  onlyOn: [],
  stepHost: true,
  state: 'pending',
  group: 'Sign in',
};
const PROGRESS = {
  segments: [
    { id: 'onboarding.agents', label: 'AI tools' },
    { id: 'onboarding.sign-in', label: 'Sign in' },
    { id: 'claude-code.import-choice', label: 'Claude Code' },
  ],
  current: 'onboarding.sign-in',
  step: 2,
  of: 3,
  pages: true as const,
  nextLabel: 'Claude Code',
};
const noop = (): void => undefined;
const Panel = createSignInPanel(client);

/** The shell's theme store paints the default look on mount, so the picked style, palette and mode are written over it a moment later. */
function PaintLook(): null {
  useEffect(() => {
    if (!params.has('style')) return;
    const timer = setTimeout(() => {
      const html = document.documentElement;
      html.setAttribute('data-style', params.get('style') ?? 'studio');
      html.setAttribute('data-palette', params.get('palette') ?? 'studio');
      html.setAttribute('data-mode', mode);
    }, 100);
    return () => clearTimeout(timer);
  }, []);
  return null;
}

function Page(): ReactNode {
  return (
    <FlowPage
      step={STEP}
      daemon="fy_daemon_fake"
      progress={PROGRESS}
      direction="forward"
      canBack
      segment={() => ({
        agentsOn:
          state === 'agy' || state === 'agy-driven'
            ? 'antigravity'
            : state === 'agy-codex'
              ? 'codex,antigravity'
              : state === 'builtin'
                ? BUILTIN_KEYS.join(',')
                : state === 'builtin-claude'
                  ? `claude-code,${BUILTIN_KEYS.join(',')}`
                  : 'claude-code,codex',
        agentsOff: '',
      })}
      remember={noop}
      onDone={noop}
      onSkip={noop}
      onNotNeeded={noop}
      onNext={noop}
      onBack={noop}
      onLater={noop}
      silenceMs={600_000}
      render={(host: StepHost) => <Panel step={host} />}
    />
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <div style={{ bottom: 0, display: 'flex', left: 0, position: 'fixed', right: 0, top: 0 }} data-scene-frame="">
        <main
          style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', position: 'relative' }}
          data-scene-main=""
          data-scroller=""
        >
          <WithDeviceTheme mode={mode}>
            <PaintLook />
            <WithSlotPanels slots={slots}>
              <Page />
            </WithSlotPanels>
          </WithDeviceTheme>
        </main>
      </div>
    </div>,
  );
