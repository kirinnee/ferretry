/** Throwaway scene: a Discovery and a task that came from it, on the task page. Made-up words only. */
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../../app/views/detail/board-detail.tsx';
import { boardAnswer, boardTask, fakePort, laptop, PROJECT, servedBoard } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') ?? 'light';
Object.assign(document.documentElement.dataset, { theme: `watercolour-${mode}`, style: 'paint', palette: 'watercolour', mode });
const OF = { kind: 'discovery', of: 'F12' };
const next = (id: string, title: string, kind: string, lane: string, stage: string, change = 'the bed by the wall moves to the south side') =>
  boardTask(id, { title, lane, laneId: lane, ask: { text: 'Why are the tomatoes late every year?', source: 'person' }, work: { kind, stage, origin: { ...OF, change } } });
const tasks = [
  boardTask('F12', {
    title: 'Why are the tomatoes late?', lane: 'done', laneId: 'done', ask: { text: 'Why are the tomatoes late every year? And please do something about it.', source: 'person' },
    work: { kind: 'find-out', stage: 'done', answer: { text: 'The bed by the wall gets **four hours of sun**, tomatoes want six.\n\n- The seedlings also went out two weeks late.\n- The soil is fine: it was measured at three places.\n\nMoving the bed to the south side gives seven hours.', at: '2026-08-01T09:00:00.000Z', by: 'owner' }, next: ['F13', 'F14', 'F15'], discovery: { outcome: { outcome: 'clear' }, assumptions: [{ text: 'the soil is good', blocking: true, status: 'settled' }] } },
    goesOn: { open: 3, total: 3 },
  }),
  next('F13', 'Move the tomato bed', 'make', 'spec', 'spec'),
  next('F14', 'Buy a small greenhouse', 'act', 'new', 'triage'),
  next('F15', 'Watch for cold nights', 'watch', 'doing', 'work'),
];
const store = new DaemonBoardStore(
  fakePort({
    projects: async () => [{ id: PROJECT, name: 'garden', path: '/x' }] as never,
    card: async (_d: unknown, id: string) => { const card = tasks.find(each => each.id === id); return card === undefined ? null : { card }; },
    ...servedBoard(async () => boardAnswer(tasks, { projectId: PROJECT })),
  } as never),
  { now: () => Date.now(), setTimeout: (run: () => void, ms: number) => window.setTimeout(run, ms), clearTimeout: (id: unknown) => window.clearTimeout(id as number), visible: () => true, onVisible: () => () => undefined } as never,
);
createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider><WithRegisteredSurfaces>
    <div style={{ padding: 12, maxWidth: 900, margin: '0 auto' }}>
      <BoardDetail machine={{ connection: laptop, name: 'Garden computer' }} names={ferretNamer(new Map())} now={Date.parse('2026-08-01T10:00:00.000Z')} onClose={() => undefined} onNavigate={() => undefined} projectName={() => 'Garden'} store={store} taskId={params.get('task') ?? 'F12'} />
    </div>
  </WithRegisteredSurfaces></RouterProvider>,
);
