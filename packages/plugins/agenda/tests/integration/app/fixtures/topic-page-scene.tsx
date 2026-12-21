/**
 * The browser entry for "the topic page" (Work E16): the REAL `TopicPage` over a scripted daemon (`support/app/topic-world.ts`), with
 * the slots Board and Loops fill drawn by stand-ins that use those plugins' own class names and markup. A plugin never imports
 * another's app half, so the REAL Board panels are drawn by Board's own visual test (`topic-tasks.visual.test.ts`); here the real
 * Board stylesheet (the page's one stylesheet carries every plugin's) styles the stand-in lanes.
 *
 *   ?theme=<family>-<mode>   ?tab=now|tasks|decisions|watches|log
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { TopicPage } from '../../../../app/features/agenda/topic-page.tsx';
import { openAgenda, summary, topicRead, topicWorld } from '../../../support/app/topic-world.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const world = topicWorld();
world.topic = topicRead({
  agendas: [
    summary(2, { title: 'Ship the topic page this week?', urgency: 3, at: '2026-12-18T08:00:00.000Z' }),
    summary(3, { title: 'Which colour is the health line?', at: '2026-12-18T09:00:00.000Z' }),
    summary(4, { title: 'Old question', state: 'answered', at: '2026-12-10T09:00:00.000Z' }),
  ],
});
world.agendas = {
  A2: openAgenda(2, {
    agenda: {
      title: 'Ship the topic page this week?',
      premise: 'p',
      whereWeAre: 'The page is built and waits for a look.',
    },
  }),
  A3: openAgenda(3),
};
world.ranking = {
  decisions: [
    {
      key: 'ask:A3',
      kind: 'decision',
      ask: { id: 'A3', title: 'Which colour is the health line?', topic: 'A1', urgency: 1 },
      blocked: ['F2'],
      frees: ['F2', 'F3'],
      weight: 2,
    },
  ],
};

const lane = (name: string, category: string, tasks: [string, string, string, number][]) => (
  <section
    aria-label={`${name}, ${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`}
    className="fy-board-lane"
    data-category={category}
    data-density="page"
    key={name}
  >
    <h3 className="fy-board-lane__head">
      <span className="fy-board-lane__name">{name}</span>
      <span className="fy-board-lane__count">{tasks.length}</span>
    </h3>
    <ul className="fy-board-lane__cards">
      {tasks.map(([id, title, stage, depth]) => (
        <li className="fy-board-topic__task" data-depth={depth} data-open="" data-task={id} key={id}>
          <div className="fy-board-topic__line">
            <a className="fy-board-topic__id" href={`#${id}`}>
              {id}
            </a>
            <span className="fy-board-topic__title">{title}</span>
          </div>
          <div className="fy-board-topic__facts">
            <span className="kt-badge">{stage}</span>
          </div>
        </li>
      ))}
    </ul>
  </section>
);

const Tasks = () => (
  <div className="fy-board-topic" data-topic-tasks="A1">
    {lane('Spec', 'active', [['F1', 'Write the topic page spec', 'spec', 0]])}
    {lane('Doing', 'active', [
      ['F2', 'Build the Tasks tab', 'work', 0],
      ['F3', 'Draw the tree under its parent, with a long title that wraps on a phone', 'work', 1],
    ])}
    {lane('Done', 'closed', [['F4', 'Pick the tab names', 'done', 0]])}
  </div>
);

const Health = () => (
  <span className="fy-board-topic__health" data-health="at-risk">
    <span className="kt-badge" data-tone="warn">
      At risk
    </span>
    <span>1 blocked</span>
    <span>3 of 4 open</span>
  </span>
);

const view = (draw: () => React.ReactNode) => (): React.ReactNode => draw();

const slots = {
  'agenda.topic-tasks': [{ plugin: 'board', id: 'topic-tasks', view: view(() => <Tasks />) }],
  'agenda.topic-health': [{ plugin: 'board', id: 'topic-health', view: view(() => <Health />) }],
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <RouterProvider>
      <WithSlotPanels slots={slots}>
        <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} tab={params.get('tab')} topic="A1" />
      </WithSlotPanels>
    </RouterProvider>,
  );
