/**
 * The browser entry for "the Work lanes": the REAL `BoardPage` over a scripted daemon that serves tasks the way a Work
 * daemon does: each one says its `lane`, its `badges`, and (a Work task) a `work` block, and a Work task is stored under
 * its Work lane. Legacy tasks (no `work`) stand in New, Doing and Done, read from their old lanes.
 *
 *   ?style=<style>&palette=<palette>&mode=light|dark   ?search=<the page's own query string, e.g. state=all or at=ready>
 */

import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { BoardPage } from '../../../../app/views/board-page.tsx';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import {
  boardAnswer,
  boardTask,
  COUNTS,
  fakeEnvironment,
  fakePort,
  laneSetFor,
  PROJECT,
  servedBoard,
} from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.style = params.get('style') ?? 'studio';
html.dataset.palette = params.get('palette') ?? 'studio';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `${html.dataset.palette}-${html.dataset.mode}`;

const LEAD = 'mvuc7tsf-0c3d50df';
const NOW = Date.parse('2026-08-01T12:00:00.000Z');

const work = (
  id: string,
  title: string,
  lane: string,
  kind: string,
  stage: string,
  extra: Record<string, unknown> = {},
) =>
  boardTask(id, {
    title,
    owner: LEAD,
    laneId: lane,
    lane,
    work: { kind, stage },
    badges: [],
    effectiveTopic: null,
    ...extra,
  });

const tasks = [
  work('F1', 'Flaky upload test', 'new', 'make', 'triage'),
  work('F2', 'Why sync stalls', 'discovery', 'find-out', 'discovery'),
  work('F3', 'Billing export spec', 'spec', 'make', 'spec', {
    badges: ['needs-you'],
    openAsks: [{ ferret: LEAD, id: 'A1' }],
  }),
  work('F4', 'Onboarding copy', 'ready', 'make', 'work', {
    badges: ['blocked'],
    blockedBy: [{ id: 'F5' }],
  }),
  work('F12', 'Cache pull list', 'ready', 'make', 'stalled', { badges: ['stalled'] }),
  work('F5', 'Rebuild search index', 'doing', 'make', 'work', {
    badges: ['deadline'],
    assignee: LEAD,
    activity: 'active',
  }),
  work('F6', 'Rotate signing key', 'doing', 'act', 'work', { assignee: LEAD, activity: 'active' }),
  work('F7', 'Settings page', 'built', 'make', 'built', { activity: 'idle' }),
  work('F8', 'Watch weekend errors', 'proving', 'watch', 'built', { activity: 'idle' }),
  work('F9', 'Retire inbox route', 'parked', 'make', 'parked', { activity: 'idle' }),
  boardTask('F11', { title: 'Tidy scratch folder', owner: LEAD, laneId: 'todo', lane: 'new', badges: [] }),
  // Legacy tasks: stored under an old lane (never marked, no `work`), the way every task is on a machine that wrote none.
  boardTask('F13', { title: 'Port the old importer', owner: LEAD, laneId: 'implement', lane: 'doing', badges: [] }),
  boardTask('F14', { title: 'Ship the changelog', owner: LEAD, laneId: 'closed', lane: 'done', badges: [] }),
  // A SNOOZED legacy task: stored under its old lane (Doing's), read as parked by the daemon, counted apart in the lane counts.
  boardTask('F15', {
    title: 'Reprint the old manual',
    owner: LEAD,
    laneId: 'implement',
    lane: 'parked',
    badges: [],
    snoozed: { until: '2099-01-01T00:00:00.000Z', laneId: 'implement' },
  }),
];

const env = fakeEnvironment();
const served = servedBoard(async () => boardAnswer(tasks, { laneSet: null, projectId: null }));
// The daemon's counts name each lane by the id its tasks are STORED under (an old lane for a legacy task).
const stored: Record<string, number> = {};
for (const task of tasks) stored[task.laneId] = (stored[task.laneId] ?? 0) + 1;
const store = new DaemonBoardStore(
  fakePort({
    ...served,
    counts: async (daemon, query) => ({
      ...((await served.counts?.(daemon, query)) ?? { counts: COUNTS, version: 1, quarantined: [] }),
      lanes: { [PROJECT]: stored },
      snoozed: { [PROJECT]: { implement: 1 } },
    }),
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/work/ferretry', laneSet: laneSetFor() }] as never,
  }),
  env,
);

const phone = window.innerWidth < 700;

function Scene() {
  const [search, setSearch] = useState(params.get('search') ?? '');
  return (
    <BoardPage
      callsigns={new Map([[LEAD, 'Denisha']])}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={NOW}
      onNavigate={() => undefined}
      onSearch={next => {
        window.history.replaceState(null, '', `${window.location.pathname}${next === '' ? '' : `?${next}`}`);
        setSearch(next);
      }}
      phone={phone}
      search={search}
      store={store}
    />
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
