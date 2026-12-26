/**
 * THROWAWAY (never merged), for the website: the REAL Board page (kanban on a laptop) over a scripted machine and MADE-UP tasks.
 *   ?theme=studio-light|studio-dark   &phone=0   &q=<the page's own address search, for example state%3Dall>   &sentences=0|1
 * Round 4: the page's own default State (open): the closed lane is not drawn. No lane is hidden by CSS: the real
 * component decides what is in view. Seven tasks in all: the project's count says what the lanes hold.
 */
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import { BoardPage } from '../../../../app/views/board-page.tsx';
import {
  COUNTS,
  PROJECT,
  boardAnswer,
  boardTask,
  fakeEnvironment,
  fakePort,
  servedBoard,
} from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') ?? 'studio-light';
const phone = params.get('phone') === '1';
const search = params.get('q') ?? '';
const sentences = params.get('sentences') !== '0';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
document.body.style.margin = '0';
const grow = document.createElement('style');
grow.textContent = 'html, body, #root { height: auto !important; overflow: visible !important; min-height: 0 !important; }';
document.head.append(grow);

const NOW = Date.now();
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const KAI = 'f-kai';
const MIKA = 'f-mika';
const NOVA = 'f-nova';

const t = (id: string, lane: string, stage: string, title: string, summary: string, mins: number, extra: Record<string, unknown> = {}) =>
  boardTask(id, {
    laneId: lane,
    lane,
    work: { kind: 'make', stage },
    title,
    // A card's one sentence is the made-up summary; `sentences=0` draws the same cards without it.
    summary: sentences ? summary : '',
    owner: KAI,
    lastTouchedAt: iso(mins),
    touchedBy: KAI,
    ...extra,
  });

/** Eight tasks: two planned (Spec), two ready, two being built, one built, one done. (A card in Proving always wears a test line that a lane this wide cannot hold whole.) */
const tasks = [
  // The plan-first picture's own card: Kai's plan is written, and nothing is built before the owner's yes.
  t('F29', 'spec', 'spec', 'Yearly invoice report', 'Plan first: a page under Invoices.', 58, { assignee: KAI }),
  t('F21', 'spec', 'spec', 'Dark mode for invoices', 'Plan first: colours for every page.', 240, { assignee: KAI }),
  t('F24', 'ready', 'work', 'Export button on invoices', 'Ready for a ferret to pick up.', 120),
  t('F32', 'ready', 'work', 'Add a filter for unpaid invoices', 'Ready for a ferret to pick up.', 95),
  t('F25', 'doing', 'work', 'Build the CSV export', 'Streams rows so big exports stay small.', 3, { assignee: MIKA }),
  t('F26', 'doing', 'work', 'Move billing to new database', 'Step 3 of 5: copy old invoices.', 9, { assignee: NOVA }),
  t('F27', 'built', 'built', 'Export handles 10,000 rows', 'Built; waiting for a check.', 70, { assignee: NOVA }),
  t('F20', 'done', 'done', 'Invoice list page', 'Ships with the invoice list.', 3 * 24 * 60),
];
const projects = [{ id: PROJECT, name: 'invoices', path: '/work/invoices' }] as never;
// Three tasks have a ferret on them now (Mika on the export, Nova on the billing move, Kai on the plan): the header's own count.
const counts = { ...COUNTS, closedHidden: 1, active: 3 };
const store = new DaemonBoardStore(
  fakePort({
    ...servedBoard(async () => boardAnswer(tasks, { projectId: PROJECT, counts })),
    projects: async () => projects,
  }),
  fakeEnvironment(),
);
const callsigns = new Map<string, string>([
  [KAI, 'kai'],
  [MIKA, 'mika'],
  [NOVA, 'nova'],
]);
const root = document.getElementById('root');
if (root === null) throw new Error('no root');
createRoot(root).render(
  <BoardPage
    callsigns={callsigns}
    machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
    now={NOW}
    onNavigate={() => undefined}
    onSearch={() => undefined}
    phone={phone}
    pinProject={PROJECT as never}
    search={search}
    store={store}
  />,
);
