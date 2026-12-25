import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { BoardPage } from '../../../../app/views/board-page.tsx';
import { boardTask, COUNTS, deferred, fakeEnvironment, fakePort, laptop, PROJECT } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const NOW = Date.parse('2026-08-01T12:00:00.000Z');
const savedAt = NOW - 3_600_000;
const silent = deferred<never>();
const lanes: Record<string, ReturnType<typeof boardTask>[]> = {
  doing: [boardTask('F1', { title: 'Paint the shed' }), boardTask('F2', { title: 'Oil the garden gate' })],
  ready: [boardTask('F3', { title: 'Order more nails', laneId: 'ready', lane: 'ready' })],
};
const wait = async () => await silent.promise;
const store = new DaemonBoardStore(
  fakePort({
    projects: wait, version: wait, counts: wait, find: wait,
    peekProjectNames: async () => [{ id: PROJECT as never, name: 'atlas' }],
    peekCounts: async () => ({ body: { counts: { ...COUNTS, closedHidden: 7 }, lanes: { [PROJECT]: { doing: 2, ready: 1 } }, version: 1, quarantined: [] }, savedAt }),
    peekFind: async (_d, _q, unit) => {
      const tasks = unit.kind === 'lane' ? lanes[unit.lane] : undefined;
      return tasks === undefined ? undefined : { body: { v: 1, tasks, next: null, version: 1, category: null }, savedAt };
    },
  }),
  fakeEnvironment(),
);
if (params.get('state') === 'failed') setTimeout(() => silent.reject(new Error('no connection')), 300);
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    <BoardPage callsigns={new Map()} machines={[{ connection: laptop, name: 'Laptop' }]} now={NOW} onNavigate={() => undefined} onSearch={() => undefined} phone={window.innerWidth < 700} search="" store={store} />
  </WithRegisteredSurfaces>,
);
