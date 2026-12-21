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
import { useEffect } from 'react';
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
    // The yes to a spec, closed by Board when the spec was approved: Asks keeps it in the dismissed state, the Log must say "approved".
    summary(6, {
      title: 'Approve the spec of Pick the colour',
      state: 'dismissed',
      closeReason: 'approved',
      at: '2026-12-08T09:00:00.000Z',
      closedAt: '2026-12-09T08:00:00.000Z',
    }),
    // The owner's own Not now on a spec: Asks keeps it answered (his answer), Board says what came of it; the Log must not say "answered".
    summary(7, {
      title: 'Approve the spec of Park the badge work',
      state: 'answered',
      closeReason: 'not-now',
      at: '2026-12-08T06:00:00.000Z',
      closedAt: '2026-12-09T07:00:00.000Z',
    }),
    summary(5, { title: 'Approve the spec of Write the topic page spec', at: '2026-12-18T10:30:00.000Z' }),
  ],
});
world.agendas = {
  A2: openAgenda(2, {
    agenda: {
      title: 'Ship the topic page this week?',
      premise: 'p',
      whereWeAre: 'The page is built and waits for a look.',
      links: { tasks: [] },
    },
  }),
  A3: openAgenda(3),
  // The agenda a spec raises: about the task F1, with the three options Board writes; Board's panel claims Approve.
  A5: openAgenda(5, {
    agenda: {
      title: 'Approve the spec of Write the topic page spec',
      premise: 'p',
      whereWeAre: 'F1 waits at spec version 2: nothing starts until you say yes.',
      links: { tasks: ['F1'] },
    },
    action: {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve', detail: 'The spec is right: start the work.' },
        { id: 'change', label: 'Change', detail: 'It needs changes.' },
        { id: 'not-now', label: 'Not now', detail: 'Park the task.' },
      ],
      recommended: 'approve',
      why: 'Approve starts the work when you say yes.',
    } as never,
  }),
};
// What the tasks did on this topic (Board's one history read), newest first, beside the ended agenda above.
world.history[''] = {
  entries: [
    { task: 'F2', title: 'Build the Tasks tab', at: '2026-12-18T11:00:00.000Z', text: 'moved from spec to work' },
    {
      task: 'F1',
      title: 'Write the topic page spec',
      at: '2026-12-18T10:45:00.000Z',
      text: 'spec version 2 approved by the owner',
    },
    {
      task: 'F3',
      title: 'Draw the tree under its parent, with a long title that wraps on a phone',
      at: '2026-12-17T09:00:00.000Z',
      text: 'opened a pull request #3991',
    },
  ],
  next: null,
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

/** Board's spec gate on a Decisions row, in the markup and classes the real panel uses (it claims the agenda's own Approve). */
const SpecGate = ({ claim }: { readonly claim?: (ids: readonly string[]) => void }) => {
  useEffect(() => claim?.(['approve']), [claim]);
  return (
    <div className="fy-board-spec-gate" data-spec-gate="F1">
      <p className="fy-board-topic__muted">Spec version 2 of &F1</p>
      <div className="fy-work-approve">
        <button className="kt-btn" data-variant="primary" type="button">
          Approve version 2
        </button>
      </div>
    </div>
  );
};

const slots = {
  'agenda.topic-tasks': [{ plugin: 'board', id: 'topic-tasks', view: view(() => <Tasks />) }],
  'agenda.topic-health': [{ plugin: 'board', id: 'topic-health', view: view(() => <Health />) }],
  'agenda.decision-action': [
    {
      plugin: 'board',
      id: 'decision-action',
      view: (props: { readonly agenda?: string; readonly claim?: (ids: readonly string[]) => void }) =>
        props.agenda === 'A5' ? <SpecGate claim={props.claim} /> : null,
    },
  ],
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
