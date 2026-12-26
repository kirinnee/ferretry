/**
 * The browser entry for "the terminals plugin's instance tabs, as a person meets them": the REAL deck and the REAL jobs
 * section register through the REAL `WorkspaceInstances` store, and the shell's REAL `SideTabRow` draws what the store holds.
 * Fakes stand in for the daemon (no network).
 *
 *   ?theme=<family>-<mode>
 *   ?emulator=1   the REAL emulator in the first terminal, 300 numbered lines printed (`window.__typed`, `window.__fullScreen`)
 *
 * `window.__tabs` is set once the deck and the jobs have both registered their tabs.
 */
import { type PhoneTab, SideTabRow, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing/shell';
import { useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { browserTerminalDeckHost, SessionTerminalDeck } from '../../../../app/components/session-terminal-deck.tsx';
import { JobsSection } from '../../../../app/features/workspace/jobs-section.tsx';
import { daemonConnection, daemonSessionScope } from '../../../../app/shell.ts';
import type { JobView } from '../../../../contract/index.ts';
import { fakeDeck, terminalListing, terminalView } from '../../../support/app/terminal-deck.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const emulator = params.get('emulator') === '1';

const daemon = daemonConnection('scene-daemon');
const scope = daemonSessionScope(daemon, 'scene-session');
const store = new WorkspaceInstances();

const job = (over: Partial<JobView>): JobView => ({
  id: 'aaaaaaaaaaa1',
  sessionId: 'scene-session',
  name: 'build',
  command: 'bun test',
  cwd: '/work',
  state: 'running',
  startedAt: '2026-11-16T00:00:00.000Z' as never,
  startedBy: { by: 'person' },
  outputBytes: 0,
  attachments: 0,
  ...over,
});
const jobs = [
  job({ id: 'aaaaaaaaaaa1', name: 'dev-server', startedBy: { by: 'agent', sessionId: 'scene-session' } }),
  job({ id: 'bbbbbbbbbbb2', name: 'old-build', state: 'exited', exitCode: 1 }),
];
const client = {
  call: async <Answer,>(route: string): Promise<Answer> =>
    (route.endsWith('/output')
      ? { text: 'ok\n', next: 3, size: 3, job: jobs[0], ended: true, detach: false }
      : {
          sessionId: 'scene-session',
          jobs,
          limits: {
            runningPerFerret: 8,
            runningGlobal: 48,
            running: 1,
            retentionDays: 7,
            retainedFinishedPerFerret: 50,
          },
        }) as Answer,
};
const deck = fakeDeck(
  async () =>
    terminalListing(
      [
        terminalView('aaaa1111', {
          title: 'dev shell',
          openedBy: { by: 'agent', sessionId: 'scene-session' },
          inUse: { by: 'ferret', name: 'Kit' },
        }),
        terminalView('bbbb2222', { title: 'bash', openedBy: { by: 'human', deviceId: 'phone' } }),
      ],
      'scene-session',
    ),
  emulator ? { loadXterm: browserTerminalDeckHost().loadXterm } : {},
);

/** The daemon's side of the first terminal, once: it opens and prints. */
const print = setInterval(() => {
  const [stream] = deck.sockets;
  if (!emulator || stream === undefined) return;
  clearInterval(print);
  stream.emit('open');
  const say = (text: string): void => stream.emit('message', { data: new TextEncoder().encode(text).buffer });
  say(Array.from({ length: 300 }, (_, index) => `line ${index + 1}`).join('\r\n'));
  Object.assign(window, {
    __typed: () => stream.sent.filter(part => typeof part !== 'string').length,
    /** A program takes the whole screen, as an editor or a pager does. */
    __fullScreen: () => say('\u001b[?1049h'),
  });
}, 100);

const tabsOf = (): readonly PhoneTab[] =>
  store.list().map(({ key, label, opener, state, inUse }) => ({
    key,
    label,
    ...(opener === undefined ? {} : { opener }),
    ...(state === undefined ? {} : { state }),
    ...(inUse === undefined ? {} : { inUse }),
  }));

function Tabs() {
  const list = useSyncExternalStore(store.subscribe, store.list);
  const [active, setActive] = useState('');
  if (list.length >= 4) queueMicrotask(() => ((window as unknown as { __tabs: boolean }).__tabs = true));
  return (
    <SideTabRow
      rowId="scene"
      tabs={tabsOf()}
      active={active}
      grid={window.matchMedia('(max-width: 767px)').matches}
      choices={[]}
      onChoose={() => undefined}
      onSelect={setActive}
      label="Ferret tabs"
    />
  );
}

/** Opens each job row once, as a person pressing it would, so each becomes its own tab. */
const opened = new Set<string>();
const openJobs = (): void => {
  for (const item of document.querySelectorAll<HTMLElement>('[data-job]')) {
    const id = item.dataset.job ?? '';
    if (opened.has(id)) continue;
    opened.add(id);
    item.querySelector('button')?.click();
  }
};
setInterval(openJobs, 300);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <WorkspaceInstancesProvider store={store}>
      <div className="mx-auto flex max-w-[1280px] flex-col" data-scene-box="">
        <Tabs />
        <div style={emulator ? { display: 'flex', height: 420 } : undefined}>
          <SessionTerminalDeck connection={daemon} cwd="/work" dependencies={deck.dependencies} scope={scope} />
        </div>
        <JobsSection client={client} now={() => Date.parse('2026-11-16T00:05:00.000Z')} pollMs={60_000} scope={scope} />
      </div>
    </WorkspaceInstancesProvider>,
  );
