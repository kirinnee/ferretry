import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { BoardPage } from '../../../../app/views/board-page.tsx';
import { boardTask, COUNTS, fakeDaemon, fakeEnvironment, fakePort, laptop, OTHER_PROJECT, PROJECT } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const task = (id: string, title: string, lane: string, projectId = PROJECT) => boardTask(id, { title, lane, laneId: lane, projectId, visibility: 'public' });
const tasks = [
  task('F1', 'New logo in the header', 'doing'),
  task('F2', 'Tidy the footer links', 'doing'),
  task('F3', 'Measure the start page', 'spec'),
  ...(params.has('two') ? [task('F4', 'Paint the shed', 'built', OTHER_PROJECT)] : []),
];
const lanes: Record<string, Record<string, number>> = {};
for (const each of tasks) ((lanes[each.projectId] ??= {})[each.laneId] = (lanes[each.projectId]![each.laneId] ?? 0) + 1);
const never = async () => {
  if (params.has('fail')) throw new Error('the connection was lost');
  return await new Promise<never>(() => undefined);
};
const now = Date.parse('2026-08-01T12:00:00.000Z');
const counts = { counts: COUNTS, lanes, version: 1, quarantined: [] };
const store = new DaemonBoardStore(
  fakePort({
    ...fakeDaemon(tasks).port,
    projects: async () => [{ id: PROJECT, name: 'atlas', path: '/a' }, ...(params.has('two') ? [{ id: OTHER_PROJECT, name: 'shed', path: '/b' }] : [])] as never,
    counts: async () => counts as never,
    ...(params.has('away')
      ? { projects: never, version: params.has('fail') ? async () => null : never, counts: never, find: never, peekCounts: async () => ({ body: counts, savedAt: now - 3_600_000 }) as never }
      : {}),
  }),
  fakeEnvironment(),
);
const Page = () => {
  const [search, setSearch] = useState(`at=${params.get('at') ?? 'built'}`);
  return (
    <BoardPage callsigns={new Map()} machines={[{ connection: laptop, name: 'Laptop' }]} now={now} onNavigate={() => undefined} onSearch={setSearch} phone={window.innerWidth < 700} search={search} store={store} />
  );
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces><Page /></WithRegisteredSurfaces>,
);
