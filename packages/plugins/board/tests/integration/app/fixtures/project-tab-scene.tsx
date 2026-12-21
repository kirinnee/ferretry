/**
 * The browser entry for "the Board tab of a project's page": Board's REAL `projects.board` panel (the board page narrowed to
 * one project) drawn in the box Projects' tab panel gives it: a page that scrolls on its own, a column that may not grow
 * wider than the screen, with the tab bar above. Fake names, a scripted daemon port, no network.
 *
 *   ?theme=<palette>-<mode>
 */

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { projectHooks } from '../../../../app/views/project-hooks.tsx';
import type { BoardRuntime } from '../../../../app/views/runtime.ts';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import {
  boardAnswer,
  boardTask,
  fakeEnvironment,
  fakePort,
  laneSetFor,
  PROJECT,
  servedBoard,
} from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.theme = params.get('theme') ?? 'studio-light';

const LEAD = 'mvuc7tsf-0c3d50df';
const tasks = [
  boardTask('F3', { title: 'Rich CI cache summary', laneId: 'plan', owner: LEAD }),
  boardTask('F4', { title: 'Release notes for 4.111', laneId: 'implement', owner: LEAD }),
  boardTask('F5', { title: 'Fix the flaky uploader retry', laneId: 'review', owner: LEAD }),
  boardTask('F6', { title: 'Lane editor copy', laneId: 'todo', owner: LEAD }),
];

const store = new DaemonBoardStore(
  fakePort({
    ...servedBoard(async () => boardAnswer(tasks, { laneSet: null, projectId: null })),
    projects: async () => [{ id: PROJECT, name: 'ferretry', path: '/work/ferretry', laneSet: laneSetFor() }] as never,
  }),
  fakeEnvironment(),
);
const runtime: BoardRuntime = {
  client: { call: async () => [] as never },
  store,
  ferrets: async () => [{ id: LEAD, name: 'Denisha' }],
  onChanged: () => () => {},
};
const panel = projectHooks(runtime).board.panel;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div data-scene-ready="" style={{ height: '100dvh' }}>
    <main className="grid h-full min-h-0 content-start gap-panel overflow-y-auto p-panel">
      <div className="grid min-w-0 gap-panel">
        <div className="flex min-w-0 gap-xs overflow-x-auto border-b border-border-strong pb-xs" role="tablist">
          <button className="kt-tab min-h-[44px] shrink-0" aria-selected="true" role="tab" type="button">
            Board
          </button>
          <button className="kt-tab min-h-[44px] shrink-0" aria-selected="false" role="tab" type="button">
            PRs
          </button>
        </div>
        <div className="grid min-w-0 content-start gap-panel" data-project-tabpanel="board">
          {createElement(panel as never, { project: PROJECT, daemon: 'fake' })}
        </div>
      </div>
    </main>
  </div>,
);
