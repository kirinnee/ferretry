/**
 * The browser entry for the setup flow's last step, "Your first ferret" (onboarding O7), over FAKE data (no daemon): the REAL
 * `createFirstFerretStep` panel inside the shell's `StepPageFrame`, with the footer the flow draws from the page's own act
 * ("Start ferret" is the one primary). The client answers from a tiny fake machine and records every call in `window.__firstFerretCalls`.
 *
 *   ?style=<id>&palette=<id>&mode=<light|dark>   (the three theme axes)   ?motion=reduced
 *   &state=one    one tool ready, two scan folders (no tool segment)
 *         two     Claude and Codex ready, two scan folders (the "Runs on" segment)
 *         none    one tool ready, the scan found nothing (a new empty project is the only row)
 *         off     no tool ready (the page says so and Start is disabled)
 *   &refuse=1     the daemon refuses the start (the page says one sentence and stays)
 */
import { StepPageFrame } from '@ferretry/app';
import { LivingBackground } from '@ferretry/app/ui';
import { noteClientDaemon, WithDeviceTheme } from '@ferretry/app/testing/settings-shell';
import type { StepAct, StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createFirstFerretStep } from '../../../../app/views/first-ferret-step.tsx';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
const html = document.documentElement;
html.setAttribute('data-style', params.get('style') ?? 'studio');
html.setAttribute('data-palette', params.get('palette') ?? 'studio');
html.setAttribute('data-mode', mode);
if (params.get('motion') === 'reduced') html.dataset.motion = 'reduced';
const state = params.get('state') ?? 'one';

declare global {
  interface Window {
    __firstFerretCalls: { route: string; body?: unknown; headers?: unknown }[];
    __memory: Record<string, string | number | boolean | undefined>;
    __nexts: number;
  }
}
window.__firstFerretCalls = [];
window.__memory = {};
window.__nexts = 0;

const at = '2026-08-01T10:00:00.000Z';
const runtime = (wrapper: string, harness: 'claude-code' | 'codex') => ({
  id: `rt-${wrapper}`,
  name: wrapper,
  wrapper,
  harness,
  credential: { id: `login-${wrapper}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: { harness, available: { available: true }, applied: [], skipped: [], conflicts: [], partial: [] },
  modelSet: { source: 'harness-default' },
  launch: state === 'off' ? { available: false, reason: 'Sign in to launch' } : { available: true },
  sameAs: [],
});
const RUNTIMES = {
  format: 'present',
  runtimes: [runtime('claude-default', 'claude-code'), ...(state === 'two' ? [runtime('codex-default', 'codex')] : [])],
};
const scan = (paths: readonly string[]) => ({
  machine: 'studio-mac',
  format: 'present',
  tools: [],
  harnesses: [
    {
      harness: 'claude-code',
      installed: true,
      account: { state: 'signed-in' },
      mcpServers: [],
      skills: [],
      secretKeys: [],
      missingCommands: [],
      problems: [],
      projectInstructions: paths.map(path => ({ path, file: 'CLAUDE.md', verified: true })),
    },
  ],
  runtimes: [],
  updates: [],
  duplicates: [],
  notes: [],
  importing: { available: true },
});
const FOUND = ['/home/sam/atlas', '/home/sam/work/harbour-notes'];

const client = {
  call: async (route: string, init?: { body?: unknown; headers?: unknown }) => {
    window.__firstFerretCalls.push({ route, body: init?.body, headers: init?.headers });
    if (route === 'GET /v1/runtimes/setup/scan') return scan(state === 'none' ? [] : FOUND);
    if (route === 'GET /v1/runtimes') return RUNTIMES;
    if (route === 'GET /v1/projects') return [];
    if (route === 'GET /v1/projects/folders')
      return { path: '/home/sam', crumbs: [{ name: '~', path: '/home/sam' }], entries: [], truncated: false };
    if (route === 'POST /v1/projects') {
      const body = init?.body as { path: string };
      return {
        id: '11111111-1111-4111-8111-111111111111',
        name: body.path.split('/').at(-1),
        path: body.path,
        source: 'existing-folder',
        createdAt: at,
      };
    }
    if (route === 'POST /v1/ferrets') {
      if (params.get('refuse') !== null)
        throw Object.assign(new Error('That folder is outside your home folder.'), { status: 422 });
      return { id: 'ferret-fake' };
    }
    throw new Error(`unexpected route ${route}`);
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;
noteClientDaemon(client, 'fy_daemon_fake');

const Panel = createFirstFerretStep(client) as unknown as (props: { step: StepHost }) => ReactNode;

function Scene(): ReactNode {
  const [act, setAct] = useState<StepAct | null>(null);
  const [ready, setReady] = useState(false);
  const host: StepHost = {
    phase: 'client',
    appliesTo: [],
    get segment() {
      return window.__memory;
    },
    remember: patch => void Object.assign(window.__memory, patch),
    ready: () => setReady(true),
    skip: () => undefined,
    notNeeded: () => undefined,
    commit: () => undefined,
    done: () => undefined,
    busy: () => undefined,
    act: spec => setAct(spec),
    next: () => {
      window.__nexts += 1;
    },
    back: () => undefined,
  };
  // The shell paints its default look on mount; the picked style, palette and mode are written over it a moment later.
  useEffect(() => {
    const timer = setTimeout(() => {
      html.setAttribute('data-style', params.get('style') ?? 'studio');
      html.setAttribute('data-palette', params.get('palette') ?? 'studio');
      html.setAttribute('data-mode', mode);
    }, 100);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="fy-sf-root" data-scene-ready={ready ? '' : undefined}>
      <LivingBackground />
      <div style={{ bottom: 0, display: 'flex', left: 0, position: 'fixed', right: 0, top: 0 }}>
        <main style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', position: 'relative' }} data-scroller="">
          <WithDeviceTheme mode={mode}>
            <StepPageFrame
              title="Your first ferret"
              back={{}}
              later={{ label: 'Finish later', onClick: () => undefined }}
              next={{
                label: act?.label ?? 'Start ferret',
                onClick: () => act?.onClick(),
                disabled: act === null || act.disabled === true,
                busy: act?.busy === true,
              }}
              progress={{
                segments: [
                  { id: 'onboarding.agents', label: 'AI tools' },
                  { id: 'runtimes.your-setup', label: 'Your setup' },
                  { id: 'projects.first-ferret', label: 'First ferret' },
                ],
                current: 'projects.first-ferret',
                step: 3,
                of: 3,
                pages: true as const,
                nextLabel: 'Your ferret',
              }}
            >
              <Panel step={host} />
            </StepPageFrame>
          </WithDeviceTheme>
        </main>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
