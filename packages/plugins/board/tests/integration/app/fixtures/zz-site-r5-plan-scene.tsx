/**
 * THROWAWAY (never merged), for the website: the REAL task detail (`BoardDetail`) of a task whose plan was written before any building,
 * over a scripted machine. MADE-UP words only.   ?theme=studio-light|studio-dark
 * Round 3: the plan card is about ANOTHER job than the one Mika is building on the board (&F29 "Yearly invoice report", in Spec).
 * Round 3b: the task holds its plan (spec version 1), as a Spec task does: the page's own Spec section waits for the owner's yes.
 */
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { ferretNamer } from '../../../../app/lib/board-present.ts';
import { BoardDetail } from '../../../../app/views/detail/board-detail.tsx';
import { boardTask, fakeEnvironment, fakePort, laptop } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
document.body.style.margin = '0';

const NOW = Date.now();
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const KAI = 'f-kai';
const MIKA = 'f-mika';
const KAI_HIMSELF = { kind: 'ferret', name: KAI, ferret: KAI } as const;

const PLAN = [
  '1. Add a Yearly report page under Invoices.',
  '2. Group the totals by month.',
  '3. Add a test with a full year of invoices.',
].join('\n');

/** The plan Kai wrote (spec version 1): what done looks like and its one decision (the Brief above it has the steps). */
const SPEC =
  'A Yearly report page under Invoices: twelve monthly totals and one for the year. Only paid invoices count. A month without invoices shows a zero.';
const SPEC_BYTES = new TextEncoder().encode(SPEC).length;

// Kai (the lead) owns the card and wrote its plan; nobody is assigned to build it before the owner's yes.
const task = boardTask('F29', {
  title: 'Yearly invoice report',
  laneId: 'spec',
  lane: 'spec',
  work: { kind: 'make', stage: 'spec', spec: { version: 1, bytes: SPEC_BYTES, markdown: SPEC } },
  brief: PLAN,
  ask: { text: 'Plan the yearly invoice report first. Nobody builds before the plan stands.', source: `session:${KAI}` },
  owner: KAI,
  assignee: null,
  createdAt: iso(60),
  createdBy: KAI_HIMSELF,
  history: [
    { seq: 1, at: iso(60), actor: KAI_HIMSELF, type: 'created', laneId: 'spec' },
    { seq: 2, at: iso(12), actor: KAI_HIMSELF, type: 'spec-written', version: 1, bytes: SPEC_BYTES, approver: 'owner' },
  ],
  lastTouchedAt: iso(12),
  touchedBy: KAI,
});

const store = new DaemonBoardStore(
  fakePort({
    card: async (_daemon, id) => (id === 'F29' ? { card: task } : null),
    ids: async () => ['F29'],
    // What the daemon answers for this task now (`GET .../spec`): version 1 waits for the owner, and this caller's yes counts.
    specState: async () => ({
      task: { id: 'F29' },
      stage: 'spec',
      version: 1,
      state: 'waiting-owner',
      approver: 'owner',
      canApprove: true,
      reasons: [],
    }),
  }),
  fakeEnvironment(),
);

const phone = window.innerWidth < 700;
const root = document.getElementById('root');
if (root === null) throw new Error('no root');
createRoot(root).render(
  <WithRegisteredSurfaces>
    <div data-site="plan">
      <BoardDetail
        inline
        machine={{ connection: laptop, name: 'kai-laptop' }}
        names={ferretNamer(new Map([[KAI, 'kai'], [MIKA, 'mika']]))}
        now={NOW}
        onClose={() => undefined}
        onNavigate={() => undefined}
        phone={phone}
        projectName={() => 'invoices'}
        siblings={[]}
        store={store}
        taskId="F29"
      />
    </div>
  </WithRegisteredSurfaces>,
);
