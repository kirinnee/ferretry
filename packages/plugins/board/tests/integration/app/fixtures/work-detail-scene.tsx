/**
 * The browser entry for "a Work task's detail": the REAL `BoardPage` over fake data, with a Work task at the spec stage open as a
 * drawer (a page on a phone): its triage record, its spec waiting for the owner's yes with two versions, a tripped review round and
 * a running watch. Fake data only.
 *
 *   ?theme=<family>-<mode>
 *   ?approve=ok|refused   what the yes answers
 */

import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import { BoardPage } from '../../../../app/views/board-page.tsx';
import {
  boardAnswer,
  fakeEnvironment,
  fakePort,
  laneSetFor,
  PROJECT,
  servedBoard,
} from '../../../unit/app/board-support.ts';
import { ROUNDS, RUN, specTask, WATCH } from '../../../unit/app/work-detail-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const NOW = Date.parse('2026-08-01T12:00:00.000Z');
const task = specTask({ title: 'Refuse a blank name when a task is made' });
const refused = params.get('approve') === 'refused';

const store = new DaemonBoardStore(
  fakePort({
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/work/ferretry', laneSet: laneSetFor() }] as never,
    ...servedBoard(async () => boardAnswer([task], { laneSet: laneSetFor(), projectId: PROJECT })),
    card: async () => ({ card: task, laneSet: laneSetFor() }),
    workLoops: async () => ({ rounds: ROUNDS, run: RUN, watch: WATCH }),
    approveSpec: async () =>
      refused
        ? ({
            ok: false,
            error: { status: 403, message: 'a device that may not approve asked', boardCode: null },
          } as never)
        : ({
            ok: true,
            value: {
              task,
              laneSet: laneSetFor(),
              made: [],
              approval: { state: 'approved', approver: 'owner', reasons: [] },
              retriage: [],
            },
          } as never),
  }),
  fakeEnvironment(),
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <BoardPage
    callsigns={new Map()}
    machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
    now={NOW}
    onNavigate={() => undefined}
    onSearch={() => undefined}
    openCard={{ daemonId: THIS_MACHINE.daemonId, taskId: task.id }}
    phone={window.innerWidth < 700}
    search=""
    store={store}
  />,
);
