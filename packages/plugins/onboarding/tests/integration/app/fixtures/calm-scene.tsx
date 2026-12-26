/**
 * THROWAWAY PICTURES of the calm tools page: the REAL `ToolsList` (first run, inside the real `FlowPage`; and Settings, drawn alone) over fake data.
 * Words of the rows are the daemon's own (`TOOL_INFO`). Made-up names only: the computer "studio", the user "anna".
 *   ?theme=watercolour-light|watercolour-dark   ?case=all-missing | two-here | password | failed | settings-two | settings-all | by-hand
 */
import { LivingBackground } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstallJob, ToolId, ToolRow, ToolsView } from '../../../../contract/index.ts';
import { byHandOf, TOOL_INFO } from '../../../../daemon/lib/tool-recipes.ts';
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'all-missing';
const noop = (): void => undefined;

const ALL: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq'];
const missingFor = (): readonly ToolId[] =>
  scene === 'two-here' || scene === 'settings-two'
    ? ['chrome', 'x11', 'fonts', 'gh', 'jq']
    : scene === 'settings-all'
      ? []
      : scene === 'by-hand'
        ? ['tmux']
        : ['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq'];
const row = (id: ToolId, missing: readonly ToolId[]): ToolRow => {
  const info = TOOL_INFO[id];
  if (!missing.includes(id)) return { id, label: info.label, use: info.use, need: info.need, state: 'present' };
  const hand = byHandOf('apt', id);
  return {
    id,
    label: info.label,
    use: info.use,
    need: info.need,
    state: 'missing',
    hand,
    get:
      scene === 'by-hand'
        ? { byHand: hand }
        : { command: `one ${id} $apt install -y ${id}`, from: [`${id} from this system’s own package source (apt)`] },
  };
};
const FAILED: InstallJob = {
  id: 'tools-1',
  state: 'finished',
  tools: [
    { id: 'tmux', state: 'here' },
    { id: 'git', state: 'here' },
    { id: 'chrome', state: 'failed', why: 'It did not install.', byHand: byHandOf('apt', 'chrome') },
    { id: 'x11', state: 'here' },
    { id: 'fonts', state: 'here' },
  ],
};
const view = (): ToolsView => {
  const missing = missingFor();
  return {
    platform: 'linux',
    manager: 'apt',
    handFirst: 'sudo apt-get update',
    prelude: ['exec </dev/null', "trap '' PIPE", "echo '@@begin'", 'apt="apt-get -o DPkg::Lock::Timeout=300"', '$apt update'],
    end: ["echo '@@end'"],
    tools: ALL.map(id => row(id, missing)),
    ...(scene === 'password' || scene === 'settings-password' ? { password: { computer: 'studio', user: 'anna' } } : {}),
    ...(scene === 'failed' ? { job: FAILED } : {}),
  };
};
const read = async (): Promise<ToolsView> => view();
const install = async (): Promise<InstallJob> => FAILED;

const STEP: FlowStep = {
  key: 'onboarding.host-tools',
  plugin: 'onboarding',
  id: 'host-tools',
  title: 'Tools on this machine',
  phase: 'daemon',
  order: 2,
  appliesTo: [{ daemon: 'fy_daemon_a', name: 'studio' }],
  onlyOn: [],
  stepHost: true,
  state: 'pending',
};
const PROGRESS = {
  segments: [
    { id: 'onboarding', label: 'This machine' },
    { id: 'claude-code', label: 'Claude Code' },
    { id: 'device', label: 'This device' },
  ],
  current: 'claude-code',
  step: 2,
  of: 3,
  pages: true as const,
};
const common = {
  step: STEP,
  daemon: 'fy_daemon_a',
  progress: PROGRESS,
  direction: 'forward' as const,
  canBack: true,
  segment: () => ({}),
  remember: noop,
  onDone: noop,
  onSkip: noop,
  onNotNeeded: noop,
  onNext: noop,
  onBack: noop,
  onLater: noop,
};

function FirstRun(): ReactNode {
  const [nix, setNix] = useState(true);
  return (
    <FlowPage
      {...common}
      render={(host: StepHost) => (
        <ToolsList
          step={host}
          read={read}
          install={install}
          pollMs={600_000}
          {...(scene === 'by-hand' ? {} : { nix: {
            ticked: nix,
            onChange: setNix,
            title: nix ? 'Install tools with Nix' : 'Install tools with Nix',
            line: nix
              ? 'Installs Nix first. A minute or two, 400 MB with these programs.'
              : 'Off: everything but Chrome comes from apt, this computer’s own packages.',
          } })}
        />
      )}
      silenceMs={600_000}
    />
  );
}

function Scene(): ReactNode {
  if (scene.startsWith('settings'))
    return (
      <main className="flex min-w-0 flex-col gap-3 p-4" data-scene-main="">
        <h1 className="m-0 text-lg">Computer tools</h1>
        <ToolsList read={read} install={install} pollMs={600_000} />
      </main>
    );
  return <FirstRun />;
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
