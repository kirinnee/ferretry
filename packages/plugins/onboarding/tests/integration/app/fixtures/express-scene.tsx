/**
 * THROWAWAY PICTURES of Express with the programs: the REAL pages (`StartPage`, `AskPage`, `HavePage`, `ReadyPage`, `LinePage`) over fake data,
 * words from the real model (`express-tools.ts`). Made-up names only: the computer "studio", the user "anna".
 *   ?theme=watercolour-light|watercolour-dark   ?case=e1 e2 e2-wrong foot e4 e6 end
 */
import { LivingBackground } from '@ferretry/app/ui';
import { type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { InstallJob, ToolId, ToolRow, ToolsView } from '../../../../contract/index.ts';
import { byHandOf, TOOL_INFO } from '../../../../daemon/lib/tool-recipes.ts';
import { haveOf, tasksOf } from '../../../../app/features/express/express-model.ts';
import {
  didNotInstall,
  installLine,
  installingRow,
  planOf,
  footNote,
  stillInstalling,
} from '../../../../app/features/express/express-tools.ts';
import { HavePage, ReadyPage, StartPage, ToolsNote } from '../../../../app/features/express/pages.tsx';
import { AskPage, LinePage } from '../../../../app/features/express/tools-pages.tsx';
import '../../../../app/features/express/express.css';
import '../../../../app/features/setup-flow/flow.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'e1';
const noop = (): void => undefined;

const IDS: readonly ToolId[] = ['tmux', 'git', 'chrome', 'x11', 'fonts'];
const row = (id: ToolId, missing: readonly ToolId[]): ToolRow => {
  const info = TOOL_INFO[id];
  if (!missing.includes(id)) return { id, label: info.label, use: info.use, need: info.need, state: 'present' };
  return {
    id,
    label: info.label,
    use: info.use,
    need: info.need,
    state: 'missing',
    hand: byHandOf('apt', id),
    get: { command: `one ${id} $apt install -y ${id}`, from: [`${id} from this system’s own package source (apt)`] },
  };
};
const base = (missing: readonly ToolId[], more: Partial<ToolsView> = {}): ToolsView => ({
  platform: 'linux',
  manager: 'apt',
  handFirst: 'sudo apt-get update',
  prelude: ['exec </dev/null', "echo '@@begin'", 'apt="apt-get -o DPkg::Lock::Timeout=300"', '$apt update'],
  end: ["echo '@@end'"],
  tools: IDS.map(id => row(id, missing)),
  password: { computer: 'studio', user: 'anna' },
  ...more,
});
const WRONG: InstallJob = {
  id: 'tools-1',
  state: 'finished',
  tools: IDS.map(id => ({ id, state: 'failed' as const, why: 'That password was not accepted. Nothing was changed.' })),
  refused: 'wrong-password',
  triesLeft: 2,
};
const RUNNING: InstallJob = {
  id: 'tools-2',
  state: 'running',
  tools: [
    { id: 'tmux', state: 'installing' },
    { id: 'git', state: 'waiting' },
    { id: 'chrome', state: 'waiting' },
    { id: 'x11', state: 'waiting' },
    { id: 'fonts', state: 'waiting' },
  ],
};
const CHROME_LEFT: InstallJob = {
  id: 'tools-2',
  state: 'running',
  tools: [
    { id: 'tmux', state: 'here' },
    { id: 'git', state: 'here' },
    { id: 'chrome', state: 'installing' },
    { id: 'x11', state: 'here' },
    { id: 'fonts', state: 'here' },
  ],
};
const FONTS_FAILED: InstallJob = {
  id: 'tools-2',
  state: 'finished',
  tools: [
    { id: 'tmux', state: 'here' },
    { id: 'git', state: 'here' },
    { id: 'chrome', state: 'here' },
    { id: 'x11', state: 'here' },
    { id: 'fonts', state: 'failed', why: 'It did not install.' },
  ],
};

const read = async (): Promise<ToolsView> => base([...IDS]);
const have = haveOf('deepseek');

function Scene(): ReactNode {
  const all = base([...IDS]);
  const plan = planOf(all);
  if (scene === 'e1')
    return (
      <StartPage
        machine="studio"
        toolsLine={installLine(plan)}
        onExpress={noop}
        onAdvanced={noop}
        onSkip={noop}
      />
    );
  if ((scene === 'e2' || scene === 'e2-wrong') && plan !== undefined)
    return (
      <AskPage
        view={scene === 'e2' ? all : base([...IDS], { job: WRONG })}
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
  if (scene === 'foot')
    return (
      <ToolsNote.Provider value={footNote(base([...IDS], { job: RUNNING }))}>
        <HavePage onBack={noop} onPick={noop} onElse={noop} />
      </ToolsNote.Provider>
    );
  if (have === undefined) return null;
  if (scene === 'e4')
    return (
      <ReadyPage
        have={have}
        tasks={tasksOf(have, 'claude-code', 'tool', false, installingRow(base([...IDS], { job: RUNNING })))}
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
  if (scene === 'e6')
    return <LinePage view={base(['tmux', 'git', 'chrome', 'x11', 'fonts'])} checking={false} onCheck={noop} onBack={noop} />;
  return (
    <ReadyPage
      have={have}
      tasks={[]}
      problem={undefined}
      answer="Hello! What should we build?"
      ferret="Juniper"
      offers={[]}
      notes={[
        stillInstalling(base(['chrome'], { job: CHROME_LEFT })),
        didNotInstall(base(['fonts'], { job: FONTS_FAILED })),
      ].filter((note): note is string => note !== undefined)}
      onBack={noop}
      onRetry={noop}
      onStart={noop}
      onMore={noop}
    />
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
