/**
 * THROWAWAY PICTURES of the Nix first pages, drawn by the REAL parts (StartPage, AskPage, ReadyPage, ToolsList) over a made-up read.
 * Never merged. ?theme=watercolour-light|dark &case=e1|e2|e4|e5|c1|c1-off
 */
import { LivingBackground } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstallJob, ToolId, ToolRow, ToolsView } from '../../../../contract/index.ts';
import { installLine, installRows, planOf } from '../../../../app/features/express/express-tools.ts';
import { haveOf, tasksOf } from '../../../../app/features/express/express-model.ts';
import { ReadyPage, StartPage } from '../../../../app/features/express/pages.tsx';
import { AskPage } from '../../../../app/features/express/tools-pages.tsx';
import '../../../../app/features/express/express.css';
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'e1';
const noop = (): void => undefined;
const COMPUTER = 'studio';

const LABEL: Record<string, [string, string, ToolRow['need'], 'nix' | 'google']> = {
  tmux: ['tmux', 'needed to start ferrets', 'required', 'nix'],
  git: ['git', 'branches, worktrees and pull requests', 'recommended', 'nix'],
  chrome: ['Google Chrome', 'browser pages', 'recommended', 'google'],
  x11: ['Sign-in window', 'for websites that need a window', 'recommended', 'nix'],
  fonts: ['Fonts', 'so browser pages are not empty', 'recommended', 'nix'],
  gh: ['gh', 'GitHub from the command line', 'extra', 'nix'],
  jq: ['jq', 'reading JSON in scripts', 'extra', 'nix'],
};
const ORDER = ['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq'] as const;
const row = (id: (typeof ORDER)[number]): ToolRow => {
  const [label, use, need, src] = LABEL[id] as NonNullable<(typeof LABEL)[string]>;
  return {
    id: id as ToolId,
    label,
    use,
    need,
    state: 'missing',
    hand: `sudo apt-get install -y ${id}`,
    get: { command: `echo ${id}`, from: [`${label}`] },
    from: { nix: src, system: src === 'google' ? 'google' : 'apt' },
  } as ToolRow;
};
const NIX = { there: false, ours: false, fits: true, install: { version: '2.36.1', sizeMb: 400 }, way: 'nix' as const };
const VIEW: ToolsView = {
  platform: 'linux',
  manager: 'apt',
  handFirst: 'sudo apt-get update',
  prelude: [],
  end: [],
  tools: ORDER.map(row),
  nix: NIX,
  password: { computer: COMPUTER, user: 'anna' },
} as ToolsView;
const JOB = (nix: NonNullable<InstallJob['nix']>): InstallJob =>
  ({
    id: 'j',
    state: 'running',
    way: 'nix',
    nix,
    tools: [
      { id: 'tmux', state: 'installing' },
      { id: 'git', state: 'waiting' },
    ],
  }) as InstallJob;

const STEP: FlowStep = {
  key: 'onboarding.host-tools',
  plugin: 'onboarding',
  id: 'host-tools',
  title: 'Tools on this machine',
  phase: 'daemon',
  order: 2,
  appliesTo: [{ daemon: 'fy_daemon_a', name: COMPUTER }],
  onlyOn: [],
  stepHost: true,
  state: 'pending',
};
const common = {
  step: STEP,
  daemon: 'fy_daemon_a',
  progress: {
    segments: [
      { id: 'o', label: 'This machine' },
      { id: 'c', label: 'Claude Code' },
      { id: 'd', label: 'This device' },
    ],
    current: 'c',
    step: 2,
    of: 3,
    pages: true as const,
  },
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
const view = scene === 'c1-off' ? VIEW : VIEW;
const read = async (): Promise<ToolsView> => view;
const install = async (): Promise<InstallJob> => ({ id: 'tools-1', state: 'finished', tools: [] });
const deepseek = haveOf('deepseek');
const ready = (jobView: ToolsView): ReactNode =>
  deepseek === undefined ? null : (
    <ReadyPage
      have={deepseek}
      tasks={tasksOf(deepseek, deepseek.tools[0], 'tool', false, installRows(jobView))}
      problem={undefined}
      answer={undefined}
      ferret={undefined}
      offers={[]}
      onBack={noop}
      onRetry={noop}
      onStart={noop}
      onMore={noop}
    />
  );

function Scene(): ReactNode {
  const plan = planOf(VIEW);
  switch (scene) {
    case 'e2':
      return plan === undefined ? null : (
        <AskPage
          view={VIEW}
          plan={plan}
          words={{ restarted: false, said: undefined }}
          asking={false}
          read={read}
          onRead={noop}
          onOver={noop}
          onInstall={noop}
          onWithout={noop}
          onBack={noop}
        />
      );
    case 'e4':
      return ready({ ...VIEW, job: JOB({ state: 'ready' }) });
    case 'e5':
      return ready({
        ...VIEW,
        job: JOB({ state: 'left-out', why: 'This computer could not reach releases.nixos.org.' }),
      });
    case 'c1':
      return (
        <FlowPage
          {...common}
          render={(host: StepHost) => <ToolsList step={host} read={read} install={install} pollMs={600_000} />}
          silenceMs={600_000}
        />
      );
    default:
      return (
        <StartPage machine={COMPUTER} toolsLine={installLine(plan)} onExpress={noop} onAdvanced={noop} onSkip={noop} />
      );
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
