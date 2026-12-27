/**
 * THROWAWAY PICTURES of the pages that now end in Next (GitHub, passkey, MCP add and test), drawn by the REAL pages inside the
 * REAL setup frame over made-up data (computer "studio", user "anna"). Never merged. ?theme=watercolour-light|dark &case=github|passkey|mcp-add|mcp-test
 */
import { LivingBackground } from '@ferretry/app/ui';
import { StepPageFrame } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import { FlowPage, type FlowPageProps } from '../../../../app/features/setup-flow/page-frame.tsx';
import { McpPage } from '../../../../app/features/mcp/mcp-page.tsx';
import { PasskeyStep } from '../../../../../access/app/features/onboarding/passkey-step.tsx';
import { daemonConnection } from '../../../../../access/app/shell-pairing.ts';
import { toBase64Url } from '../../../../../access/app/shell-grants.ts';
import { GithubStep } from '../../../../../projects/app/features/create-project/github-step.tsx';
import { createProgress } from '../../../../../projects/app/features/create-project/create-project-model.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'github';
const noop = (): void => undefined;

const STEP = (id: string, title: string) => ({
  key: `x.${id}`, plugin: 'x', id, title, phase: 'daemon' as const, order: 2, appliesTo: [], onlyOn: [], stepHost: true as const,
});
const flow = (id: string, title: string, render: (host: StepHost) => ReactNode): FlowPageProps => ({
  step: STEP(id, title) as FlowPageProps['step'],
  daemon: 'fy_daemon_a',
  progress: { segments: [{ id: 'x', label: 'Your setup' }], current: 'x', step: 2, of: 3, pages: true },
  direction: 'forward', canBack: true, segment: () => ({}), remember: noop, onDone: noop, onSkip: noop, onNotNeeded: noop, onNext: noop, onBack: noop, onLater: noop,
  render,
});

// MCP: made-up server "acme"
const ID = 'a'.repeat(64);
const SERVER = { id: ID, name: 'acme', from: 'repo', file: '/work/app/.mcp.json', command: 'npx', args: ['acme-server'], env: [], headers: [], everywhere: false, profiles: [] };
const ADDED = { ...SERVER, id: 'f'.repeat(64), from: 'added', everywhere: true, file: undefined };
const RUNTIME = { id: 'claude-code', name: 'claude-code', wrapper: 'claude-code', harness: 'claude-code', credential: { id: 'main', store: 'ferretry' }, profile: 'default', stack: { harness: 'claude-code', available: { available: true }, applied: [], skipped: [], conflicts: [], partial: [] }, modelSet: { source: 'harness-default' }, sameAs: [], launch: { available: true } };
const mcpCall = (added: boolean) => async (route: string): Promise<unknown> => {
  switch (route) {
    case 'GET /v1/mcp/servers/adopt': return { candidates: added ? [ADDED] : [SERVER], profiles: [], problems: [] };
    case 'GET /v1/runtimes': return { format: 'present', runtimes: [RUNTIME] };
    case 'GET /v1/mcp/auth': return { connections: [] };
    default: throw new Error(`no route ${route}`);
  }
};

// Passkey: made-up machine and device
const ORIGIN = 'https://ferretry.pages.dev';
const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://daemon.example.test', deviceId: 'device-one' } as never);
const closes = new Date(Date.now() + 7 * 60_000).toISOString();
const passkeyClient = { request: async (path: string, schema: { parse: (v: unknown) => unknown }) => schema.parse(path === '/v1/passkeys' ? { passkeys: [], registration: 'first-window', registrationClosesAt: closes } : {}) };

// GitHub: made-up accounts
const accounts = { accounts: [{ id: 'acc_1', login: 'anna-dev' }, { id: 'acc_2', login: 'studio-bot' }], error: null, stepUp: false, reload: noop, confirm: noop } as never;
const project = { id: '22222222-2222-4222-8222-222222222222', name: 'lantern', path: '/home/anna/lantern', source: 'confirmed-discovery', createdAt: '2026-08-06T11:00:00.000Z' } as never;
const repos = [{ path: 'a', remote: 'https://github.com/studio/lantern', provider: 'github' }] as never;
const fakeClient = { call: async () => ({}) } as never;

function Scene(): ReactNode {
  switch (scene) {
    case 'passkey':
      return <FlowPage {...flow('passkey', 'Add a passkey', host => <PasskeyStep step={host} connection={connection} createClient={async () => passkeyClient as never} origin={() => ORIGIN} supported={() => true} />)} />;
    case 'mcp-add':
      return <FlowPage {...flow('mcp', 'Your MCP servers', host => <McpPage step={host} call={mcpCall(false) as never} />)} />;
    case 'mcp-test':
      return <FlowPage {...flow('mcp', 'Your MCP servers', host => <McpPage step={host} call={mcpCall(true) as never} />)} />;
    default:
      return <GithubStep client={fakeClient} connectAccount={undefined} project={project} repos={repos} progress={createProgress('github', ['folder', 'name', 'repos', 'github', 'defaults', 'done'] as never) as never} accounts={accounts} onLinked={noop} onNext={noop} />;
  }
}
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
void StepPageFrame;
void toBase64Url;
