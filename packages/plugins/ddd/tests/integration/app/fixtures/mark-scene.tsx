/**
 * The browser entry for the context section: the REAL panel and the shell's own `PanelSlot` under the app's stylesheets (the scene builder
 * loads every plugin's, then the design system), over a scripted machine. The page around the slot is a stand-in of each page's head: its
 * title, its facts, the slot, then the parts below; the pages themselves belong to other plugins, whose own tests hold where the slot stands.
 *
 *   ?page=task|topic|item                     which page's head is drawn (the slot it fills: card.detail, topics.notes, agenda.item-notes)
 *   ?answer=orders|crossings|long|many|empty|missing|failed|older
 *   ?theme=studio-light|studio-dark|watercolour-light|watercolour-dark (with ?style=paint for the Paint theme)
 */
import { PanelSlot } from '@ferretry/app';
import { ShellContext } from '@ferretry/app/testing/shell';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { createMarkPanel } from '../../../../app/views/mark-panel.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
const style = params.get('style');
if (style !== null) {
  document.documentElement.dataset.style = style;
  document.documentElement.dataset.palette = theme.slice(0, theme.lastIndexOf('-'));
}

const page = params.get('page') ?? 'task';
const answer = params.get('answer') ?? 'orders';

const SLOTS = { task: 'card.detail', topic: 'topics.notes', item: 'agenda.item-notes' } as const;
const IDS = { task: 'mark-task', topic: 'mark-topic', item: 'mark-item' } as const;
const SUBJECTS = { task: 'F12', topic: 'A3', item: 'A7' } as const;
const slot = SLOTS[page as keyof typeof SLOTS] ?? SLOTS.task;

const ORDERS = {
  tag: { text: 'Orders', means: 'Stands in the bounded context Orders' },
  lines: [
    'Orders: What a customer asked for, from the basket to the delivery day.',
    'What belongs to it: services/orders, web/checkout',
    'What it may use: Stock (for the free amount of a thing, through services/stock/api)',
  ],
  crosses: false,
};
const LONG = 'a-very-long-name-with-no-spaces-at-all-'.repeat(8);
const ANSWERS: Record<string, unknown> = {
  orders: ORDERS,
  crossings: {
    ...ORDERS,
    lines: [
      ...ORDERS.lines,
      'Crosses into Stock: needs the free amount',
      'Crosses into Payments: needs to know a payment went through',
    ],
    crosses: true,
  },
  long: {
    tag: { text: LONG.slice(0, 40), means: `Stands in the bounded context ${LONG}` },
    lines: [`${LONG}: ${LONG}`, `What belongs to it: ${LONG}/${LONG}, ${LONG}`, `Crosses into ${LONG}: ${LONG}`],
    crosses: true,
  },
  many: {
    ...ORDERS,
    lines: Array.from(
      { length: 12 },
      (_, n) => `Line ${String(n + 1)}: ${'a long line about a part of the shop, '.repeat(4)}${LONG}`,
    ),
    crosses: false,
  },
  empty: { lines: [], crosses: false },
};

const client = {
  call: async () => {
    if (answer === 'missing') throw Object.assign(new Error('not found'), { status: 404 });
    if (answer === 'older') throw Object.assign(new Error('no route'), { status: 405 });
    if (answer === 'failed') throw new Error('the machine did not answer');
    return ANSWERS[answer] ?? ORDERS;
  },
  subscribe: () => () => undefined,
} as unknown as PluginClient;

const MarkPanel = createMarkPanel(client);
const view = (props: Record<string, unknown>) => <MarkPanel {...(props as PanelProps)} />;

const shell = {
  runtime: {
    surfaces: [{ id: 'ddd' }],
    listedSurfaces: () => [{ id: 'ddd' }],
    standing: () => ({ state: 'allowed' }),
    appHook: (): unknown => undefined,
    deviceSync: (): undefined => undefined,
    subscribe: () => () => undefined,
    version: () => 0,
    titleOf: (plugin: string) => plugin,
    blockedLine: () => undefined,
    pluginOff: () => false,
    waiting: () => false,
    connection: () => ({ kind: 'connected' }),
    reach: () => ({}),
    place: () => null,
    half: () => ({ kind: 'ready', panels: { [IDS[page as keyof typeof IDS] ?? IDS.task]: view } }),
  },
  views: { screens: { get: (key: string) => ({ key }) } },
  routes: { href: () => undefined },
  plan: {
    named: () => undefined,
    panels: (name: string) =>
      name === slot ? [{ plugin: 'ddd', id: IDS[page as keyof typeof IDS] ?? IDS.task, slot: name, order: 0 }] : [],
  },
} as never;

const TITLES = {
  task: 'Let a customer change the delivery day',
  topic: 'Orders for the autumn sale',
  item: 'Which day may a delivery move to?',
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <ShellContext.Provider value={shell}>
    <main
      className="mx-auto max-w-prose p-4"
      data-frame={page}
      style={{ display: 'flex', flexDirection: 'column', gap: 12, ['--ask-inset' as string]: '16px' }}
    >
      <h1 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>{TITLES[page as keyof typeof TITLES] ?? TITLES.task}</h1>
      <p data-fact="" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
        Updated 3 h ago · Open
      </p>
      <PanelSlot
        daemon="scene"
        props={{ stamp: '1' }}
        quietWhenOff
        slot={slot}
        subject={SUBJECTS[page as keyof typeof SUBJECTS] ?? SUBJECTS.task}
      />
      <p data-below="" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>
        The parts of the page begin here.
      </p>
    </main>
  </ShellContext.Provider>,
);
