import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../../app/views/detail/board-detail.tsx';
import { BoardTask } from '../../../../app/views/board-task.tsx';
import { boardTask, fakeEnvironment, fakePort, laptop } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const nova = { kind: 'ferret', ferret: 'nova', name: 'nova' };
const owner = { kind: 'owner' };
const time = { kind: 'time', at: '2026-08-03T16:00:00.000Z' };
const pr = { kind: 'merged', repo: 'acme/zinc', number: 41 };
const make = (id: string, title: string, snooze: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) =>
  boardTask(id, {
    title,
    summary: 'The header shows the new logo on every page.',
    laneId: snooze === undefined ? 'doing' : 'parked',
    lane: snooze === undefined ? 'doing' : 'parked',
    badges: snooze === undefined ? [] : ['blocked'],
    work: { kind: 'make', stage: 'work', ...(snooze === undefined ? {} : { snooze: { since: '2026-08-01T09:00:00.000Z', ...snooze } }) },
    ...extra,
  });
const tasks = [
  make('F3', 'New logo in the header', { by: nova, why: 'waits for the new logo', asked: 'it can wait till the logo is in', ends: [time, pr, { kind: 'release' }] }),
  make('F4', 'Tidy the footer links', { by: owner, why: 'after the weekend', ends: [time] }),
  make('F5', 'Measure the start page again', { by: nova, why: 'only the merged page is worth measuring', ends: [pr], toldAt: '2026-08-01T10:00:00.000Z' }),
  make('F6', 'Move the images', { by: owner, why: 'after the release', ends: [{ kind: 'release', version: '5.1.0' }] }, { blockedBy: [{ id: 'F9' }] }),
  make('F7', 'A task that is awake', undefined),
];
const store = new DaemonBoardStore(
  fakePort({
    card: async (_daemon, id) => {
      const found = tasks.find(entry => entry.id === id);
      return found === undefined ? null : { card: found };
    },
    ids: async () => tasks.map(task => task.id),
  }),
  fakeEnvironment(),
);
const now = Date.parse('2026-08-01T12:00:00.000Z');
const names = ferretNamer(new Map());
const id = params.get('task');
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    {id === null ? (
      <ul style={{ display: 'grid', gap: 8, padding: 12, listStyle: 'none', maxWidth: 420 }}>
        {tasks.map(task => (
          <BoardTask card={{ task, machine: 'laptop' } as never} category="backlog" density="page" href="#" key={task.id} names={names} now={now} showMachine={false} touch={window.innerWidth < 700} />
        ))}
      </ul>
    ) : (
      <BoardDetail inline machine={{ connection: laptop, name: 'Laptop' }} names={names} now={now} onClose={() => undefined} onNavigate={() => undefined} phone={window.innerWidth < 700} projectName={each => each} siblings={[]} store={store} taskId={id} />
    )}
  </WithRegisteredSurfaces>,
);
