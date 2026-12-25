/** Three cards: a builder works, a reviewer works, the loop has just stopped (invented names). ?theme=studio-light|studio-dark */
import { createRoot } from 'react-dom/client';
import '../../../../app/styles.css';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { taskPlaces } from '../../../../app/lib/board-view.ts';
import { type BoardTaskEnv, KanbanView } from '../../../../app/views/board-views.tsx';
import { boardModelOf, boardTask } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const model = await boardModelOf([
  boardTask('F1', { title: 'Rich CI cache summary', laneId: 'doing', lane: 'doing', loopNow: 'Round 1. Theo builds' }),
  boardTask('F2', { title: 'Tidy the sign-in page', laneId: 'doing', lane: 'doing', loopNow: 'Round 2 of 6. Nova reviews' }),
  boardTask('F3', { title: 'Move the image cache', laneId: 'doing', lane: 'doing', loopNow: 'The loop stopped' }),
  boardTask('F4', { title: 'A card with no loop', laneId: 'doing', lane: 'doing' }),
]);
const env: BoardTaskEnv = {
  names: ferretNamer(new Map()),
  now: Date.parse('2026-08-01T12:00:00.000Z'),
  showMachine: false,
  hrefFor: entry => `/d/laptop/board/${entry.task.id}`,
  onNavigate: () => undefined,
  places: taskPlaces(model),
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="p-3">
    <KanbanView env={env} hideClosed={false} model={model} projectName={() => 'ferretry'} />
  </main>,
);
