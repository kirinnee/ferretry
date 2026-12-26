/** THROWAWAY (never merged), for the website: the REAL Board page (kanban on a laptop, one lane at a time on a phone) over a scripted machine and MADE-UP tasks. ?theme=studio-light|studio-dark &phone=1 &lane=doing */
import { createRoot } from 'react-dom/client';
import { DaemonBoardStore } from '../../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../../app/lib/machine.ts';
import { BoardPage } from '../../../../app/views/board-page.tsx';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from '../../../unit/app/board-support.ts';

const params = new URLSearchParams(location.search);
const theme = params.get('theme') ?? 'studio-light';
const phone = params.get('phone') === '1';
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
    summary,
    owner: KAI,
    lastTouchedAt: iso(mins),
    touchedBy: KAI,
    ...extra,
  });

const tasks = [
  t('F21', 'new', 'triage', 'Dark mode for the invoice page', '', 40),
  t('F22', 'discovery', 'discovery', 'Find out why exports are slow', 'Mika is timing each step.', 14, { assignee: MIKA }),
  t('F23', 'spec', 'spec', 'Spec: invoice export to CSV', 'Plan first: columns, limits and tests.', 55, { assignee: KAI }),
  t('F24', 'ready', 'work', 'Export button on the invoice page', 'Ready for a ferret to pick up.', 120),
  t('F25', 'doing', 'work', 'Build the CSV export', 'Streams rows so big exports stay small.', 3, { assignee: MIKA }),
  t('F26', 'doing', 'work', 'Move billing to the new database', 'Step 3 of 5: copy old invoices.', 9, { assignee: NOVA, badges: ['needs-you'] }),
  t('F27', 'built', 'built', 'Export handles 10,000 rows', 'Built; waiting for a check.', 70, { assignee: NOVA }),
  t('F28', 'proving', 'built', 'Check the export on sample data', 'Nova is running the 40 sample invoices.', 20, { assignee: NOVA }),
  t('F29', 'done', 'done', 'Invoice list loads in 1 second', '', 300),
  t('F30', 'done', 'done', 'Fix the rounding on totals', '', 520),
];
const projects = [{ id: PROJECT, name: 'invoices', path: '/work/invoices' }] as never;
const store = new DaemonBoardStore(
  fakePort({
    ...servedBoard(async () => boardAnswer(tasks, { projectId: PROJECT })),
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
    search={params.get('lane') === null ? '' : `at=${params.get('lane')}`}
    store={store}
  />,
);
