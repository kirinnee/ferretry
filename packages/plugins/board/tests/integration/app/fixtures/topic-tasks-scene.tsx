/**
 * The browser entry for "the topic page's Board panels" (Work E16): the REAL `topicTasks` and `topicHealthLine` over a scripted
 * board that answers `GET /v1/board/topics/:ask` the way E7b's does (topic, tree, to-do, counts), under the Board's own stylesheet.
 *
 *   ?theme=<family>-<mode>
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import type { TopicTask } from '../../../../contract/index.ts';
import { topicHealthLine, topicTasks } from '../../../../app/views/topic-tasks.tsx';
import type { BoardRuntime } from '../../../../app/views/runtime.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const task = (id: string, title: string, lane: TopicTask['lane'], over: Partial<TopicTask> = {}): TopicTask => ({
  id,
  title,
  parent: null,
  lane,
  stage: 'work',
  kind: 'make',
  owner: 'lead',
  assignee: null,
  open: lane !== 'done',
  waits: [],
  children: [],
  ...over,
});

const tasks: TopicTask[] = [
  task('F1', 'Write the topic page spec', 'spec', { stage: 'spec', children: ['F2'] }),
  task('F2', 'Build the Tasks tab', 'doing', { parent: 'F1', assignee: 'lead', children: ['F3'] }),
  task('F3', 'Draw a child under its parent, with a long title that must wrap on a 390 pixel phone', 'doing', {
    parent: 'F2',
    waits: [{ kind: 'build-after', on: 'F2' }],
  }),
  task('F4', 'Pick the tab names', 'done', { stage: 'done' }),
  task('F5', 'Ask which colour the health line is', 'ready', { waits: [{ kind: 'decision' }] }),
];

const tree = {
  topic: { id: 'A1', title: 'Ship the topic page', state: 'open' },
  top: ['F1', 'F4', 'F5'],
  tasks,
  lanes: { spec: 1, doing: 2, done: 1, ready: 1 },
  counts: { total: 5, open: 4, closed: 1 },
  todo: [],
  truncated: false,
};

const runtime = {
  client: { call: async () => tree },
  store: { subscribe: () => () => undefined },
  ferrets: async () => [{ id: 'lead', name: 'Denisha' }],
} as unknown as BoardRuntime;

const Lanes = topicTasks(runtime) as (props: PanelProps) => React.ReactNode;
const Line = topicHealthLine(runtime) as (props: PanelProps) => React.ReactNode;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <RouterProvider>
      <main style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div data-frame="health">
          <Line {...({ subject: 'A1' } as PanelProps)} />
        </div>
        <div data-frame="tasks">
          <Lanes {...({ subject: 'A1' } as PanelProps)} />
        </div>
      </main>
    </RouterProvider>,
  );
