/**
 * The browser entry for the TOOLS PAGE over FAKE data (no daemon): the REAL `FlowPage` (frame, shell button, "Not now") around the REAL
 * `ToolsList`, and the same list drawn alone as Settings › Tools draws it. Every name and line is made up.
 *
 *   ?theme=<family>-<mode>        (studio-light, studio-dark, paint-light, ...)
 *   ?case=idle        three or more tools missing, the needed ones ticked, an extra unticked, "What runs" closed
 *   ?case=running     a press is under way: one tool here, one installing, the rest waiting
 *   ?case=done        the press ended and every tool is here (the button says Continue)
 *   ?case=failed      one tool did not work: its reason, its line to run by hand, and Try again
 *   ?case=by-hand     nothing Ferretry can get here (sudo would ask for a password): ONE line for all, with Copy
 *   ?case=no-tmux     tmux is the only tool missing and Ferretry cannot get it: says no ferret can start yet
 *   ?case=settings    the list in Settings with tools missing   ?case=settings-here   the same with everything here
 */
import { LivingBackground } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstallJob, ToolId, ToolRow, ToolsView } from '../../../../contract/index.ts';
import { byHandOf } from '../../../../daemon/lib/tool-recipes.ts';
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
// the REAL axes the app publishes on the root (style, palette, mode); the legacy data-theme alone does not move the colours
{
  const [style = 'studio', mode = 'light'] = (params.get('theme') ?? 'studio-light').split('-');
  const root = document.documentElement;
  root.dataset.style = style;
  root.dataset.palette = 'geist';
  root.dataset.mode = mode;
  root.dataset.theme = `geist-${mode}`;
}
const scene = params.get('case') ?? 'idle';

const STEP: FlowStep = {
  key: 'onboarding.host-tools',
  plugin: 'onboarding',
  id: 'host-tools',
  title: 'Tools on this machine',
  phase: 'daemon',
  order: 2,
  appliesTo: [{ daemon: 'fy_daemon_a', name: 'studio-box' }],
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
const noop = (): void => undefined;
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

const LABEL: Record<ToolId, [string, string, ToolRow['need']]> = {
  tmux: ['tmux', 'runs every Claude Code and Codex ferret', 'required'],
  git: ['git', 'branches, worktrees and pull requests', 'recommended'],
  chrome: ['Google Chrome', 'browser pages', 'recommended'],
  x11: ['Sign-in window', 'for websites that need a real window (Xvfb, x11vnc)', 'recommended'],
  fonts: ['Fonts', 'so browser pages are not empty', 'recommended'],
  gh: ['gh', 'GitHub from the command line', 'extra'],
  jq: ['jq', 'reading JSON in scripts', 'extra'],
  cloudflared: ['cloudflared', 'the tunnel carrier', 'extra'],
};
// The REAL lines of the table (never a shortened one): what a person would be shown on an apt machine.
const HAND: Partial<Record<ToolId, string>> = Object.fromEntries(
  (['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq'] as const).map(id => [id, byHandOf('apt', id)]),
);

const row = (id: ToolId, state: ToolRow['state'], runs: boolean): ToolRow => {
  const [label, use, need] = LABEL[id];
  if (state === 'present') return { id, label, use, need, state };
  const hand = HAND[id] ?? '';
  return {
    id,
    label,
    use,
    need,
    state,
    hand,
    get:
      runs && id !== 'cloudflared'
        ? {
            command: `one ${id} $apt install -y ${id}`,
            from: [`${id} from this system’s own package source (apt)`],
          }
        : { byHand: hand },
  };
};
// a Linux machine: no cloudflared row there
const ALL: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq'];

type Pw = { computer: string; user?: string; pausedUntil?: string };
const viewOf = (missing: readonly ToolId[], runs: boolean, job?: InstallJob, password?: Pw): ToolsView => ({
  platform: 'linux',
  manager: 'apt',
  handFirst: 'sudo apt-get update',
  prelude: [
    'exec </dev/null',
    "trap '' PIPE",
    "echo '@@begin'",
    'apt="apt-get -o DPkg::Lock::Timeout=300"',
    '$apt update',
  ],
  end: ["echo '@@end'"],
  tools: ALL.map(id => row(id, missing.includes(id) ? 'missing' : 'present', runs)),
  ...(job === undefined ? {} : { job }),
  ...(password === undefined ? {} : { password }),
});

const RUNNING: InstallJob = {
  id: 'tools-1',
  state: 'running',
  tools: [
    { id: 'tmux', state: 'here' },
    { id: 'git', state: 'installing' },
    { id: 'chrome', state: 'waiting' },
    { id: 'x11', state: 'waiting' },
  ],
};
const DONE: InstallJob = {
  id: 'tools-1',
  state: 'finished',
  tools: [
    { id: 'tmux', state: 'here' },
    { id: 'git', state: 'here' },
    { id: 'chrome', state: 'here' },
    { id: 'x11', state: 'here' },
  ],
};
const FAILED: InstallJob = {
  id: 'tools-1',
  state: 'finished',
  tools: [
    { id: 'tmux', state: 'here' },
    { id: 'git', state: 'here' },
    {
      id: 'chrome',
      state: 'failed',
      why: 'It did not install.',
      ...(HAND.chrome === undefined ? {} : { byHand: HAND.chrome }),
    },
    { id: 'x11', state: 'here' },
  ],
};

const FOUR: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11'];
const WRONG: InstallJob = {
  id: 'tools-2',
  state: 'finished',
  refused: 'wrong-password',
  triesLeft: 2,
  tools: FOUR.map(id => ({
    id,
    state: 'failed' as const,
    why: 'That password was not accepted. Nothing was changed.',
    byHand: HAND[id] ?? '',
  })),
};
const pw = scene.startsWith('pw-');
const password = (): Pw | undefined =>
  scene === 'pw-noname'
    ? { computer: 'studio-box' }
    : scene === 'pw-paused'
      ? { computer: 'studio-box', user: 'maya', pausedUntil: new Date(Date.now() + 15 * 60_000).toISOString() }
      : { computer: 'studio-box', user: 'maya' };
let current: InstallJob | undefined = scene === 'running' ? RUNNING : undefined;
const hereAfterPress = (): readonly ToolId[] =>
  current?.tools.filter(tool => tool.state === 'here').map(tool => tool.id) ?? [];
const missingFor = (): readonly ToolId[] =>
  scene === 'by-hand' ? [...FOUR, 'gh'] : scene === 'no-tmux' ? ['tmux'] : [...FOUR, 'gh', 'jq'];
const read = async (): Promise<ToolsView> => {
  if (pw)
    return viewOf(
      ([...FOUR, 'gh', 'jq'] as const).filter(
        id => !hereAfterPress().includes(id),
      ),
      true,
      current,
      password(),
    );
  if (scene === 'settings-here') return viewOf([], true);
  return viewOf(
    (scene === 'settings' ? ([...FOUR, 'gh'] as readonly ToolId[]) : missingFor()).filter(
      id => !hereAfterPress().includes(id),
    ),
    scene !== 'by-hand' && scene !== 'no-tmux',
    current,
  );
};
const install = async (): Promise<InstallJob> => {
  current = scene === 'failed' ? FAILED : scene === 'pw-wrong' ? WRONG : DONE;
  return current;
};

const list = (step?: StepHost): ReactNode => (
  <ToolsList {...(step === undefined ? {} : { step })} read={read} install={install} pollMs={200} />
);

function Scene(): ReactNode {
  if (scene === 'settings' || scene === 'settings-here')
    return (
      <main className="flex min-w-0 flex-col gap-3 p-4" data-scene-main="">
        <h1 className="m-0 text-lg">Computer tools</h1>
        {list()}
      </main>
    );
  return <FlowPage {...common} render={(host: StepHost) => list(host)} silenceMs={600_000} />;
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
