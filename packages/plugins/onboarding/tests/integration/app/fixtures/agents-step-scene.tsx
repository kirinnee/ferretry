/**
 * The browser entry for the ONBOARDING "WHICH AI TOOLS SHOULD YOUR FERRETS USE?" STEP over fake data (no daemon): the REAL `createAgentsPanel`
 * (what the setup flow mounts) drawn by the REAL `FlowPage` (cover, frame, footer). The one fake is the client: the registry's
 * harnesses with their install facts, the machine scan's plans, the provider catalog (Logins' `REAL_PROVIDER_PRESET_CATALOG`) and the
 * install route.
 *
 *   ?theme=<family>-<mode>   or   ?style=<id>&palette=<id>&mode=<light|dark>   (the three theme axes)
 *   &facts=checking|all|mixed|none|stub   no install fact has arrived yet (every row "Checking…") | every tool installed | a mix: installed,
 *                               installable (one pinned), and one Ferretry cannot install (default mixed) | no other tool is on this
 *                               computer, so the built-in Ferretry row is the ticked one | the same, but the harness is not built yet
 *                               (found: false): no built-in row at all and nothing ticked
 *                               (every state also lists the built-in "Ferretry (built in)" row)
 *   &install=running|failed     (with facts=mixed) pressing Next installs OpenCode: it stays on its "installing" step | it fails with the installer's own sentence
 *   &motion=reduced             the app's own Motion = Reduced
 */
import { LivingBackground } from '@ferretry/app/ui';
import { WithDeviceTheme } from '@ferretry/app/testing/settings-shell';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { REAL_PROVIDER_PRESET_CATALOG as PROVIDER_PRESETS } from '@ferretry/plugin-logins/contract/testing';
import { type ReactNode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createAgentsPanel } from '../../../../app/features/agents/agents-panel.tsx';
import { readSetupScanAhead } from '../../../../app/features/setup-flow/machine-scan.ts';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';
import { hostScan } from '../../../fixtures/host-scan.ts';

const params = new URLSearchParams(window.location.search);
if (params.has('style')) {
  const html = document.documentElement;
  html.setAttribute('data-style', params.get('style') ?? 'studio');
  html.setAttribute('data-palette', params.get('palette') ?? 'studio');
  html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
} else document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
if (params.get('motion') === 'reduced') document.documentElement.dataset.motion = 'reduced';
const mode = params.get('mode') === 'dark' || (params.get('theme') ?? '').endsWith('dark') ? 'dark' : 'light';
const facts = params.get('facts') ?? 'mixed';

const found = (version: string) => ({ found: true as const, version });
const missing = (reason: string) => ({ found: false as const, reason });
const ANTIGRAVITY = 'Install it yourself: antigravity.google/download · needs a Google sign-in';
/** Ferretry's own agent, one row for both keys: found, except while the harness stub answers "not built yet" (`stub`). */
const BUILTIN = ['ferretry-free', 'ferretry-strict'].map(key => ({
  key,
  label: key === 'ferretry-free' ? 'Ferretry (free)' : 'Ferretry (strict)',
  accepts: ['api-key', 'proxy', 'endpoint'],
  install: facts === 'stub' ? missing('The Ferretry harness is not built yet.') : found('5.0.0'),
}));
const TOOLS =
  facts === 'checking'
    ? [
        { key: 'claude-code', label: 'Claude Code', accepts: ['anthropic', 'api-key'] },
        { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'] },
        { key: 'opencode', label: 'OpenCode', accepts: ['api-key', 'proxy', 'endpoint'] },
        { key: 'copilot', label: 'GitHub Copilot', accepts: ['api-key'] },
        { key: 'antigravity', label: 'Antigravity', accepts: [] },
      ]
    : facts === 'none' || facts === 'stub'
      ? [
          {
            key: 'claude-code',
            label: 'Claude Code',
            accepts: ['anthropic', 'api-key'],
            install: missing('Claude Code is not installed'),
          },
          { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'], install: missing('Codex is not installed') },
          { key: 'antigravity', label: 'Antigravity', accepts: [], install: missing(ANTIGRAVITY) },
        ]
      : facts === 'all'
        ? [
            { key: 'claude-code', label: 'Claude Code', accepts: ['anthropic', 'api-key'], install: found('2.1.0') },
            { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'], install: found('0.71.0') },
            { key: 'opencode', label: 'OpenCode', accepts: ['api-key', 'proxy', 'endpoint'], install: found('2.0.4') },
            { key: 'copilot', label: 'GitHub Copilot', accepts: ['api-key'], install: found('1.0.9') },
            { key: 'antigravity', label: 'Antigravity', accepts: [], install: found('1.5.24') },
          ]
        : [
            { key: 'claude-code', label: 'Claude Code', accepts: ['anthropic', 'api-key'], install: found('2.1.0') },
            { key: 'codex', label: 'Codex', accepts: ['openai', 'api-key'], install: found('0.71.0') },
            {
              key: 'opencode',
              label: 'OpenCode',
              accepts: ['api-key', 'proxy', 'endpoint'],
              install: missing('OpenCode is not installed'),
            },
            {
              key: 'copilot',
              label: 'GitHub Copilot',
              accepts: ['api-key'],
              install: missing('GitHub Copilot is not installed'),
            },
            { key: 'antigravity', label: 'Antigravity', accepts: [], install: missing(ANTIGRAVITY) },
          ];
const HARNESSES = [...TOOLS, ...BUILTIN];

const SCAN = (() => {
  const scan = hostScan(true);
  const codex = { harness: 'codex', label: 'Codex', installed: true };
  const planned = (harness: string, label: string) => ({
    harness,
    label,
    installed: false,
    install: { kind: 'runnable', command: `install ${harness}`, pinned: true },
  });
  return {
    ...scan,
    tools: [...scan.tools, codex, planned('opencode', 'OpenCode'), planned('copilot', 'GitHub Copilot')],
  };
})();

const INSTALL = params.get('install');
const HOW =
  'Download OpenCode 1.2.3 from registry.npmjs.org (size and SHA-256 are checked first; npm and Node never run).';
const FAILED =
  'OpenCode could not be installed: The OpenCode download is not the release this version expects, so it was thrown away.';

const client = {
  call: async (route: string) => {
    if (route === 'POST /v1/runtimes/machine/tools/install') {
      if (INSTALL === 'failed') throw new Error(FAILED);
      return await new Promise(() => undefined);
    }
    if (route === 'GET /v1/runtimes/machine/tools/install/progress')
      return {
        running: INSTALL === 'running',
        items: [
          INSTALL === 'failed'
            ? { harness: 'opencode', how: HOW, stage: 'failed', sentence: FAILED }
            : { harness: 'opencode', how: HOW, stage: 'installing' },
        ],
      };
    if (route === 'GET /v1/logins/presets') return PROVIDER_PRESETS;
    if (route === 'GET /v1/onboarding') return { steps: [], complete: false, setUp: false, harnesses: HARNESSES };
    if (route === 'GET /v1/runtimes/setup/scan') return SCAN;
    if (route === 'GET /v1/claude-code/update') return { installed: { state: 'ok', version: '2.1.0' } };
    if (route === 'GET /v1/codex/update') return { installed: { state: 'ok', version: '0.71.0' } };
    throw new Error(`unexpected route ${route}`);
  },
} as unknown as PluginClient;

const STEP: FlowStep = {
  key: 'onboarding.agents',
  plugin: 'onboarding',
  id: 'agents',
  title: 'Which AI tools should your ferrets use?',
  phase: 'daemon',
  order: 2,
  appliesTo: [],
  onlyOn: [],
  stepHost: true,
  state: 'pending',
};
const PROGRESS = {
  segments: [
    { id: 'onboarding.agents', label: 'AI tools' },
    { id: 'claude-code.sign-in', label: 'Claude Code' },
  ],
  current: 'onboarding.agents',
  step: 1,
  of: 2,
  pages: true as const,
  nextLabel: 'Claude Code',
};
const noop = (): void => undefined;

// The setup flow starts the machine's scan the moment it opens (`useSetupFlow`); the page only reads that read.
readSetupScanAhead(client);
const Panel = createAgentsPanel(client);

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

function Picker(): ReactNode {
  return (
    <FlowPage
      step={STEP}
      daemon="fy_daemon_a"
      progress={PROGRESS}
      direction="forward"
      canBack={false}
      segment={() => ({})}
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
            <Picker />
          </WithDeviceTheme>
        </main>
      </div>
    </div>,
  );
