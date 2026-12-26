/**
 * THROWAWAY PICTURES of "Nix first" (NIX-FIRST-DESIGN.md, "The pages"), over fake data, from the REAL parts: `StepPageFrame`, the Express
 * pages (`ReadyPage` as it is), the Express classes (`fy-ex-*`, `fy-cc__card`), the tools page's list (`ToolsList`, `ChoiceList`) and its
 * password field. Nothing here is product code. Made-up names only: the computer "studio", the user "anna".
 *
 *   ?theme=watercolour-light|watercolour-dark   (Paint: the style that comes with Watercolour)
 *   ?case=e1 e2 e3 e4 e5 e6 c1-ticked c1-unticked c1-nix
 */
import { ChoiceList, CodeBlock, StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { CopyButton, LivingBackground, Spinner } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { ChevronRight, Lock, SlidersHorizontal, Zap } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstallJob, ToolId, ToolRow, ToolsView } from '../../../../contract/index.ts';
import { byHandOf } from '../../../../daemon/lib/tool-recipes.ts';
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';
import { PASSWORD_LABEL, SUDO_LINE } from '../../../../app/features/host-tools/tools-model.ts';
import { PLANS, STAGES, haveOf, type Task } from '../../../../app/features/express/express-model.ts';
import { ReadyPage } from '../../../../app/features/express/pages.tsx';
import '../../../../app/features/express/express.css';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

// The measured numbers (zak, 10:22 AM PST), ONE constant each. Express: Nix + tmux, git and Chrome together; Custom: Nix with the ticked programs.
const EXPRESS_TIME = 'A few minutes';
const EXPRESS_ROOM = '1.5 GB';
const CUSTOM_TIME = 'A minute or two';
const CUSTOM_ROOM = '400 MB';
const COMPUTER = 'studio';
const USER = 'anna';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'e1';
const noop = (): void => undefined;

const progressAt = (stage: number): StepProgressProps => ({
  segments: STAGES.map(label => ({ id: label, label })),
  current: STAGES[stage - 1] ?? STAGES[0],
  step: stage,
  of: STAGES.length,
  pages: true,
  ...(STAGES[stage] === undefined ? {} : { nextLabel: STAGES[stage] }),
});
const NO_NEXT = { label: 'Next', hidden: true } as const;

/** One choice as a card, as the Express pages draw it (their own classes). */
function Go({ icon, title, line, extra, pill }: { icon?: ReactNode; title: string; line: string; extra?: string; pill?: string }): ReactNode {
  return (
    <button type="button" className="fy-cc__card fy-ex-go" onClick={noop}>
      {icon === undefined ? null : (
        <span className="fy-cc__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="fy-ex-go__text">
        <span className="fy-ex-go__title">
          {title}
          {pill === undefined ? null : (
            <span className="fy-cl__pill" data-badge="">
              {pill}
            </span>
          )}
        </span>
        <span className="fy-cc__line">{line}</span>
        {extra === undefined ? null : <span className="fy-cc__line">{extra}</span>}
      </span>
      <ChevronRight className="fy-ex-go__arrow" size={20} aria-hidden="true" />
    </button>
  );
}

const E1 = (): ReactNode => (
  <StepPageFrame
    title="Express or Advanced?"
    line={`Connected to ${COMPUTER}.`}
    page="nix.e1"
    pose="wave"
    next={NO_NEXT}
    later={{ means: 'You can do this later in Settings.', onClick: noop }}
  >
    <div className="fy-ex-stack">
      <Go
        icon={<Zap size={22} />}
        title="Express"
        pill="Recommended"
        line="Tell us one thing you have. We do the rest."
        extra={`Installs Nix, tmux, git and Chrome. ${EXPRESS_TIME}, ${EXPRESS_ROOM}, your computer’s password once.`}
      />
      <Go
        icon={<SlidersHorizontal size={22} />}
        title="Advanced"
        line="Choose the programs, logins and permissions yourself."
      />
    </div>
  </StepPageFrame>
);

const RUNS = [
  `Nix ${'2.36.1'}, the installer from releases.nixos.org, checked against its fixed checksum`,
  'Then tmux, git and Google Chrome',
];
/** The password page: the field, its rules and its pause as today's tools page has them (same label, same input, same words). */
const E2 = (): ReactNode => (
  <StepPageFrame
    title="Your computer’s password"
    line={`To install Nix and the missing programs on ${COMPUTER}. ${EXPRESS_TIME}, ${EXPRESS_ROOM}.`}
    page="nix.e2"
    pose="sit"
    back={{ onClick: noop }}
    next={{ label: 'Install', disabled: false, onClick: noop }}
    quiet={{ label: 'Go on without it', onClick: noop }}
  >
    <div className="fy-ex-stack">
      <div className="flex min-w-0 flex-col gap-2" data-tools-password="">
        <label className="text-cell font-medium text-fg" htmlFor="nix-password-field">
          {PASSWORD_LABEL} of {USER}
        </label>
        <input
          id="nix-password-field"
          type="password"
          name="nix-sudo-password"
          autoComplete="off"
          defaultValue="not a real one"
          className="kt-input min-h-[44px] min-w-0 rounded-control border border-border bg-surface-2 px-2 text-fg"
        />
        <p className="fy-ex-small m-0 flex items-center gap-1">
          <Lock size={16} aria-hidden="true" /> Goes to sudo once. Not kept.
        </p>
      </div>
      <p className="m-0 text-meta text-muted">From Nix: tmux, git, fonts, sign-in window. From Google: Chrome.</p>
      <details className="min-w-0">
        <summary className="cursor-pointer text-cell text-muted">What runs</summary>
        <div className="mt-2 flex min-w-0 flex-col gap-2">
          <ul className="m-0 list-none p-0 text-meta text-muted">
            {RUNS.map(line => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="m-0 text-meta text-muted">{SUDO_LINE}</p>
        </div>
      </details>
    </div>
  </StepPageFrame>
);

/** "What do you have?" with the one quiet line at the foot (the frame's own `note`). */
/* The frame draws NO footer while the main button is hidden and nothing else is offered (display: none), so a `note` on such a page is never seen.
   For this picture the footer is shown, to draw where the one quiet line would stand; the real page needs the frame to keep its footer when it has a note. */
const E3 = (): ReactNode => (
  <>
  <style>{'.fy-spf__footer{display:block !important}'}</style>
  <StepPageFrame
    title="What do you have?"
    line="Pick one. You can add more later."
    page="nix.e3"
    pose="sit"
    progress={progressAt(1)}
    back={{ onClick: noop }}
    next={NO_NEXT}
    note={
      <p role="status" className="fy-ex-said m-0" data-express-installing="">
        <Spinner size={18} />
        <span>Nix is installing. You can go on.</span>
      </p>
    }
  >
    <div className="fy-ex-stack fy-ex-choices">
      {PLANS.map(have => (
        <Go key={have.id} title={have.name} line={have.plan?.line ?? ''} />
      ))}
      <section className="fy-ex-keys" aria-labelledby="fy-ex-keys">
        <h2 id="fy-ex-keys" className="fy-ex-heading">
          Or a key from
        </h2>
        <div className="fy-ex-tiles">
          {['DeepSeek', 'GLM / Z.ai', 'MiniMax', 'Kimi', 'OpenRouter', 'Mistral'].map(name => (
            <button key={name} type="button" className="fy-cc__card fy-ex-tile" onClick={noop}>
              {name}
            </button>
          ))}
        </div>
      </section>
    </div>
  </StepPageFrame>
  </>
);

const DEEPSEEK = haveOf('deepseek');
const task = (id: string, words: ReactNode, state: Task['state']): Task => ({ id: id as Task['id'], words: words as string, state });
const READY_DONE = task('login', 'DeepSeek key saved', 'done');
const ready = (tasks: readonly Task[]): ReactNode =>
  DEEPSEEK === undefined ? null : (
    <ReadyPage
      have={DEEPSEEK}
      tasks={tasks}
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
const E4 = (): ReactNode =>
  ready([
    READY_DONE,
    task('nix', 'Nix is ready', 'done'),
    task('tmux', 'Installing tmux and git', 'now'),
    task('tool', 'Getting Claude Code ready', 'waiting'),
    task('answer', 'Asking it to say hello', 'waiting'),
  ]);
const E5 = (): ReactNode =>
  ready([
    READY_DONE,
    task(
      'nix',
      <span className="flex min-w-0 flex-col" data-skipped="">
        <style>{'.fy-ex-tasks li:has([data-skipped]){color:var(--fg)} .fy-ex-tasks li:has([data-skipped]) .fy-ex-tasks__mark::after{content:"";width:10px;height:2px;border-radius:1px;background:var(--muted)}'}</style>
        <span>Nix was left out, so we use apt</span>
        <span className="fy-ex-small">This computer could not reach releases.nixos.org.</span>
      </span>,
      'waiting',
    ),
    task('tmux', 'Installing tmux and git', 'now'),
    task('tool', 'Getting Claude Code ready', 'waiting'),
    task('answer', 'Asking it to say hello', 'waiting'),
  ]);

const TMUX_LINE = byHandOf('apt', 'tmux');
const E6 = (): ReactNode => (
  <StepPageFrame
    title="One line for you"
    line={`No ferret can start without tmux. Run this in a terminal on ${COMPUTER}:`}
    page="nix.e6"
    pose="sit"
    progress={progressAt(3)}
    back={{ onClick: noop }}
    next={{ label: 'Check again', onClick: noop }}
  >
    <div className="fy-ex-stack">
      <div className="flex min-w-0 items-start gap-2" data-tools-by-hand="">
        <div className="min-w-0 flex-1">
          <CodeBlock code={TMUX_LINE} lang="bash" />
        </div>
        <CopyButton text={TMUX_LINE} label="Copy this line" />
      </div>
    </div>
  </StepPageFrame>
);

// ---- C1: the Custom tools page, today's list with a tick box on top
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
const ALL: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq'];
const MISSING: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11', 'gh', 'jq'];
// Where each program comes from, said after what it is for (lizzette's wish): Chrome always from Google, the rest from Nix (or from apt when unticked).
const FROM = scene === 'c1-unticked' ? 'apt' : 'Nix';
const NO_CHROME = scene === 'c1-nochrome';
const sourceOf = (id: ToolId): string => (id === 'chrome' ? (NO_CHROME ? 'Google has no Chrome for this system. Chromium from Nix: about 2 GB.' : 'from Google') : `from ${FROM}`);
const row = (id: ToolId): ToolRow => {
  const [label, plain, need] = LABEL[id];
  const use = scene.startsWith('c1') ? `${plain} · ${sourceOf(id)}` : plain;
  if (!MISSING.includes(id)) return { id, label, use, need, state: 'present' };
  return {
    id,
    label,
    use,
    need,
    state: 'missing',
    hand: byHandOf('apt', id),
    get: { command: `one ${id} $apt install -y ${id}`, from: [`${id} from this system’s own package source (apt)`] },
  };
};
const VIEW: ToolsView = {
  platform: 'linux',
  manager: 'apt',
  handFirst: 'sudo apt-get update',
  prelude: ['exec </dev/null', "trap '' PIPE", "echo '@@begin'", 'apt="apt-get -o DPkg::Lock::Timeout=300"', '$apt update'],
  end: ["echo '@@end'"],
  tools: ALL.map(row),
};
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
const read = async (): Promise<ToolsView> => VIEW;
const install = async (): Promise<InstallJob> => ({ id: 'tools-1', state: 'finished', tools: [] });

function NixBox({ kind }: { kind: 'ticked' | 'unticked' | 'nix' }): ReactNode {
  const [on, setOn] = useState(kind !== 'unticked');
  const option =
    kind === 'nix'
      ? {
          id: 'nix',
          title: 'Use the Nix on this computer',
          value: 'Into a folder of Ferretry’s own. Your Nix settings stay as they are.',
        }
      : {
          id: 'nix',
          title: 'Install tools with Nix',
          value: on
            ? `Installs Nix first. ${CUSTOM_TIME}, ${CUSTOM_ROOM} with these programs.`
            : 'Off: everything but Chrome comes from apt, this computer’s own packages.',
        };
  return (
    <ChoiceList
      label="How to install"
      mode="many"
      value={on ? ['nix'] : []}
      onChange={ids => setOn(ids.includes('nix'))}
      groups={[{ id: 'how', label: 'How', options: [option] }]}
    />
  );
}
const C1 = ({ kind }: { kind: 'ticked' | 'unticked' | 'nix' }): ReactNode => (
  <FlowPage
    {...common}
    render={(host: StepHost) => (
      <div className="flex min-w-0 flex-col gap-3">
        <NixBox kind={kind} />
        <ToolsList step={host} read={read} install={install} pollMs={600_000} />
      </div>
    )}
    silenceMs={600_000}
  />
);

function Scene(): ReactNode {
  switch (scene) {
    case 'e2':
      return <E2 />;
    case 'e3':
      return <E3 />;
    case 'e4':
      return <E4 />;
    case 'e5':
      return <E5 />;
    case 'e6':
      return <E6 />;
    case 'c1-ticked':
    case 'c1-nochrome':
      return <C1 kind="ticked" />;
    case 'c1-unticked':
      return <C1 kind="unticked" />;
    case 'c1-nix':
      return <C1 kind="nix" />;
    default:
      return <E1 />;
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
