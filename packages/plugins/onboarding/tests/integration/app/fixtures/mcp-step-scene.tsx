/**
 * The browser entry for the "YOUR MCP SERVERS" STEP over fake data (no daemon): the REAL `createMcpPanel` drawn by the REAL
 * `FlowPage`. The one fake is the client. Every value is made up.
 *
 *   ?theme=<family>-<mode>   the first look (the mode is read from it)
 */
import { LivingBackground } from '@ferretry/app/ui';
import { WithDeviceTheme } from '@ferretry/app/testing/settings-shell';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import { createMcpPanel } from '../../../../app/features/mcp/mcp-panel.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
const first = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = first;

const id = (letter: string): string => letter.repeat(64);
const row = (over: Record<string, unknown>) => ({
  from: 'repo',
  env: [],
  everywhere: false,
  profiles: [],
  ...over,
});
const found = [
  row({
    id: id('a'),
    name: 'issue-tracker',
    file: '/home/you/work/storefront/.mcp.json',
    command: 'npx',
    args: ['-y', '@example/issue-tracker-mcp', '--project', 'storefront', '--read-only', '--log-level', 'warn'],
    env: [
      { name: 'TRACKER_TOKEN', key: true },
      { name: 'TRACKER_HOST', key: false, value: 'https://tracker.example.test' },
    ],
  }),
  row({
    id: id('b'),
    name: 'docs',
    from: 'ferret',
    file: '/home/you/.claude.json',
    url: 'https://docs.example.test/mcp',
  }),
  row({
    id: id('c'),
    name: 'build-scripts',
    file: '/home/you/work/tools/.mcp.json',
    command: './scripts/serve',
    blocked: 'This repository is not trusted yet. Approve “build-scripts” from a ferret in tools first.',
  }),
];
const added = (name: string) =>
  row({ id: id(name.slice(0, 1) === 'd' ? 'd' : 'e'), name, from: 'added', everywhere: true });
let adopted = false;

const client = {
  call: async (route: string, init?: { body?: { id?: string; layer?: string; profiles?: string[] } }) => {
    if (route === 'GET /v1/mcp/servers/adopt')
      return {
        candidates: adopted ? [added('docs'), added('issue-tracker')] : found,
        profiles: ['default', 'work'],
        problems: [],
      };
    if (route === 'GET /v1/runtimes')
      return {
        format: 'present',
        runtimes: [
          {
            id: 'rt',
            name: 'claude',
            wrapper: 'claude',
            harness: 'claude-code',
            credential: { id: 'main', store: 'ferretry' },
            profile: 'default',
            stack: {
              harness: 'claude-code',
              available: { available: true },
              applied: [],
              skipped: [],
              conflicts: [],
              partial: [],
            },
            modelSet: { source: 'harness-default' },
            sameAs: [],
            launch: { available: true },
          },
        ],
      };
    if (route === 'GET /v1/runtimes/setup/scan') throw new Error('not allowed');
    if (route === 'POST /v1/mcp/servers/adopt') {
      adopted = true;
      const name = found.find(candidate => candidate.id === init?.body?.id) as { name?: string } | undefined;
      return {
        name: name?.name ?? 'docs',
        layer: init?.body?.layer,
        profiles: init?.body?.profiles ?? [],
        secrets: [],
        unchanged: false,
        held: [],
      };
    }
    if (route === 'GET /v1/mcp/auth')
      return {
        connections: [
          { component: 'docs', state: 'needs-sign-in', renewable: false, origin: { kind: 'global' }, secrets: [] },
        ],
      };
    if (route === 'POST /v1/mcp/auth/:component')
      return {
        flowId: 'f1',
        component: 'docs',
        authorizeUrl: 'https://auth.example.test/authorize',
        mode: 'paste',
        redirectUri: 'http://127.0.0.1:9/callback',
        issuer: 'https://auth.example.test',
        expiresAt: '2030-01-01T00:00:00.000Z',
      };
    if (route === 'POST /v1/mcp/check') {
      const tested = (init?.body?.id ?? '').replace('item:', '');
      return {
        id: `item:${tested}`,
        name: tested,
        transport: 'http',
        outcome: 'error',
        message: 'Could not reach it.',
        elapsedMs: 3,
        checkedAt: '2030-01-01T00:00:00.000Z',
      };
    }
    throw new Error(`unexpected route ${route}`);
  },
} as unknown as PluginClient;

const STEP: FlowStep = {
  key: 'onboarding.mcp',
  plugin: 'onboarding',
  id: 'mcp',
  title: 'Your MCP servers',
  phase: 'daemon',
  order: 55,
  appliesTo: [],
  onlyOn: [],
  stepHost: true,
  state: 'pending',
};
const PROGRESS = {
  segments: Array.from({ length: 8 }, (_, index) => ({ id: `page-${String(index)}`, label: 'Your setup' })),
  current: 'page-4',
  step: 5,
  of: 8,
  pages: true as const,
};
const noop = (): void => undefined;
const Panel = createMcpPanel(client);
const mode = first.endsWith('dark') ? 'dark' : 'light';
const memory = {};

function Scene(): ReactNode {
  return (
    <FlowPage
      step={STEP}
      daemon="fy_daemon_a"
      progress={PROGRESS}
      direction="forward"
      canBack
      segment={() => memory}
      remember={noop}
      onDone={noop}
      onSkip={noop}
      onNotNeeded={noop}
      onNext={noop}
      onBack={noop}
      onLater={noop}
      silenceMs={600_000}
      render={(host: StepHost) => <Panel step={{ ...host, segment: memory }} />}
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
        >
          <WithDeviceTheme mode={mode}>
            <Scene />
          </WithDeviceTheme>
        </main>
      </div>
    </div>,
  );
