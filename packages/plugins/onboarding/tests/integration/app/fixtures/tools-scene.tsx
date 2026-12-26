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
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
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
  current: 'onboarding',
  step: 2,
  of: 5,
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
  x11: ['Xvfb and x11vnc', 'a real sign-in window', 'recommended'],
  gh: ['gh', 'GitHub from the command line', 'extra'],
  jq: ['jq', 'reading JSON in scripts', 'extra'],
  cloudflared: ['cloudflared', 'the tunnel carrier', 'extra'],
};
const HAND: Partial<Record<ToolId, string>> = {
  tmux: 'sudo apt-get install -y tmux',
  git: 'sudo apt-get install -y git',
  chrome:
    'sudo install -d -m 0755 /etc/apt/keyrings && sudo /usr/lib/apt/apt-helper download-file https://dl.google.com/linux/linux_signing_key.pub /etc/apt/keyrings/google-chrome.asc && sudo apt-get install -y google-chrome-stable',
  x11: 'sudo apt-get install -y xvfb x11vnc',
  gh: 'sudo apt-get install -y gh',
  jq: 'sudo apt-get install -y jq',
  cloudflared: 'Follow Cloudflare’s own steps for your system at https://pkg.cloudflare.com/',
};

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
const ALL: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11', 'gh', 'jq', 'cloudflared'];

const viewOf = (missing: readonly ToolId[], runs: boolean, job?: InstallJob): ToolsView => ({
  platform: 'linux',
  manager: 'apt',
  handFirst: 'sudo apt-get update',
  prelude: ['exec </dev/null', "echo '@@begin'", 'apt="apt-get -o DPkg::Lock::Timeout=300"', '$apt update'],
  end: ["echo '@@end'"],
  tools: ALL.map(id => row(id, missing.includes(id) ? 'missing' : 'present', runs)),
  ...(job === undefined ? {} : { job }),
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
      why: 'It did not install. The line below is the way to try it in your own terminal.',
      ...(HAND.chrome === undefined ? {} : { byHand: HAND.chrome }),
    },
    { id: 'x11', state: 'here' },
  ],
};

const FOUR: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11'];
let current: InstallJob | undefined = scene === 'running' ? RUNNING : undefined;
const hereAfterPress = (): readonly ToolId[] =>
  current?.tools.filter(tool => tool.state === 'here').map(tool => tool.id) ?? [];
const missingFor = (): readonly ToolId[] =>
  scene === 'by-hand' ? [...FOUR, 'gh'] : scene === 'no-tmux' ? ['tmux'] : [...FOUR, 'gh', 'jq'];
const read = async (): Promise<ToolsView> => {
  if (scene === 'settings-here') return viewOf([], true);
  return viewOf(
    (scene === 'settings' ? [...FOUR, 'gh', 'cloudflared'] : missingFor()).filter(id => !hereAfterPress().includes(id)),
    scene !== 'by-hand' && scene !== 'no-tmux',
    current,
  );
};
const install = async (): Promise<InstallJob> => {
  (window as unknown as { __installs?: number }).__installs =
    ((window as unknown as { __installs?: number }).__installs ?? 0) + 1;
  current = scene === 'failed' ? FAILED : DONE;
  return current;
};

const list = (step?: StepHost): ReactNode => (
  <ToolsList {...(step === undefined ? {} : { step })} read={read} install={install} pollMs={200} />
);

function Scene(): ReactNode {
  if (scene === 'settings' || scene === 'settings-here')
    return (
      <main className="mx-auto flex max-w-[640px] flex-col gap-3 p-4" data-scene-main="">
        <h1 className="m-0 text-lg">Tools</h1>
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
