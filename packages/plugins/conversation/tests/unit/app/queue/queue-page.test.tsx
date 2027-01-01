import { pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { aboutItemText } from '@ferretry/core-asks/contract/v2';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { clockOfInstant } from '@ferretry/app';
import { ensureDom, render, run, runAsync } from '@ferretry/app/testing';
import { QueuePageView, type QueueRowHandlers } from '../../../../app/queue/queue-page.tsx';
import { outboxRowOf, type QueueGroup, queueRowOf } from '../../../../app/queue/queue-view.ts';
import { QueueActionError } from '../../../../app/queue/send-queue.ts';

// A message body is read by `HypermediaProse`, which reads the document's look when it mounts (r12 H7 fix).
ensureDom();

let mounted: ReactTestRenderer | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
});

const queued = (id: string, state: string, extra: object = {}) =>
  queueRowOf('d1', 's1', 'Casen', {
    id,
    sender: 'human',
    text: `text ${id}`,
    state,
    enqueuedAt: `2026-10-30T10:00:0${id.length}.000Z`,
    revision: 1,
    ...extra,
  } as never);

const saved = outboxRowOf('Casen', {
  id: 'o1',
  format: 1,
  daemonId: 'd1',
  ferretId: 's1',
  message: 'thank you',
  attachmentIds: [],
  files: [],
  now: false,
  createdAt: '2026-10-30T10:00:05.000Z',
  seq: 1,
});

const group = (rows: QueueGroup['rows'], key = 'd1/s1'): QueueGroup => ({
  key,
  daemonId: 'd1',
  machine: 'Laptop',
  ferretId: 's1',
  ferret: 'Casen',
  rows,
});

const handlers = (log: string[], fail?: Error): QueueRowHandlers => ({
  edit: async (row, text) => {
    if (fail) throw fail;
    log.push(`edit ${row.id} ${text}`);
  },
  cancel: async row => {
    if (fail) throw fail;
    log.push(`cancel ${row.id}`);
  },
});

const view = (props: Partial<Parameters<typeof QueuePageView>[0]> = {}) =>
  render(
    <QueuePageView
      groups={[
        group([
          saved,
          queued('q1', 'queued'),
          queued('q22', 'read'),
          queued('q333', 'queued', { sender: 'agent', by: { kind: 'ferret', name: 'Mira' } }),
        ]),
      ]}
      handlers={handlers([])}
      loading={false}
      onOpenFerret={() => undefined}
      showMachine={false}
      title="Queue — Casen"
      {...props}
    />,
  );

const text = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : text(child))).join('');
const buttons = (root: ReactTestInstance, label: string) => root.findAll(n => n.type === 'button' && text(n) === label);

const clock = pageClock();

describe('QueuePageView', () => {
  test('lists each message with its tick count and reason, and counts what waits', () => {
    mounted = view();
    const root = mounted.root;
    expect(text(root.findByType('h1'))).toBe('Queue — Casen');
    expect(root.findAll(n => n.props['data-queue-row'] !== undefined)).toHaveLength(4);
    expect(root.findByProps({ 'data-queue-row': 'o1' }).findByProps({ 'data-queue-ticks': 1 })).toBeDefined();
    expect(root.findByProps({ 'data-queue-row': 'q22' }).findByProps({ 'data-queue-ticks': 4 })).toBeDefined();
    expect(text(root.findByProps({ 'data-queue-row': 'q333' }).findByProps({ 'data-queue-meta': 'from' }))).toBe(
      'Mira',
    );
    expect(JSON.stringify(mounted.toJSON())).toContain('waiting for connection');
    expect(JSON.stringify(mounted.toJSON())).toContain('3 messages are waiting');
  });

  test('a row is one plain line: no chips, no ferret name, no sender for your own, no kind for an action', () => {
    mounted = view({ now: Date.parse('2026-10-30T10:15:00.000Z') });
    const row = (id: string) => mounted!.root.findByProps({ 'data-queue-row': id });
    const parts = (id: string) =>
      row(id)
        .findAll(n => n.props['data-queue-meta'] !== undefined)
        .map(n => n.props['data-queue-meta']);
    expect(
      mounted.root.findAll(n => typeof n.props.className === 'string' && n.props.className.includes('kt-badge')),
    ).toHaveLength(0);
    expect(parts('o1')).toEqual(['status']);
    expect(parts('q333')).toEqual(['from', 'status']);
    expect(text(row('o1'))).not.toContain('Casen');
    expect(text(row('o1').findByProps({ 'data-queue-meta': 'status' }))).toBe(
      'On this device · waiting for connection',
    );
    expect(text(row('q1').findByProps({ 'data-queue-meta': 'status' }))).toBe('waiting for its turn');
    const time = row('o1').findByType('time');
    expect(text(time)).toBe('15m ago');
    expect(time.props.dateTime).toBe('2026-10-30T10:00:05.000Z');
  });

  test("a ferret's label shows as the kind, and a blocker marks its row", () => {
    mounted = view({
      groups: [group([queued('q1', 'queued', { label: 'blocker' }), queued('q22', 'queued', { label: 'fyi' })])],
    });
    const row = (id: string) => mounted!.root.findByProps({ 'data-queue-row': id });
    expect(text(row('q1').findByProps({ 'data-queue-meta': 'kind' }))).toBe('blocker');
    expect(row('q1').props['data-queue-kind']).toBe('blocker');
    expect(text(row('q22').findByProps({ 'data-queue-meta': 'kind' }))).toBe('fyi');
  });

  test('marks the one message that is delivered next per ferret, in delivery order, not screen order', () => {
    const mira = { sender: 'agent', by: { kind: 'ferret', name: 'Mira' } };
    mounted = view({
      groups: [
        group([
          queued('q1', 'queued', { ...mira, label: 'fyi', enqueuedAt: '2026-10-30T10:00:09.000Z' }),
          queued('q22', 'queued'),
        ]),
        group([queued('q333', 'read'), queued('q4444', 'queued')], 'd1/s2'),
      ],
    });
    const rows = mounted.root.findAll(n => n.type === 'li' && n.props['data-queue-row'] !== undefined);
    expect(rows.map(n => n.props['data-queue-row'])).toEqual(['q1', 'q22', 'q333', 'q4444']);
    expect(mounted.root.findAll(n => n.props['data-queue-next'] === '').map(n => n.props['data-queue-row'])).toEqual([
      'q22',
      'q4444',
    ]);
    expect(text(mounted.root.findByProps({ 'data-queue-row': 'q22' }).findByProps({ 'data-queue-meta': 'next' }))).toBe(
      'Next up',
    );
  });

  test('a long message is clamped behind Show more; a short one has no control', () => {
    const long = 'a long line of words. '.repeat(30);
    mounted = view({ groups: [group([queued('q1', 'queued', { text: long }), queued('q22', 'queued')])] });
    const row = (id: string) => mounted!.root.findByProps({ 'data-queue-row': id });
    expect(row('q1').findByProps({ 'data-queue-body': '' }).props['data-queue-clamped']).toBe('');
    expect(buttons(row('q1'), 'Show more')).toHaveLength(1);
    expect(buttons(row('q22'), 'Show more')).toHaveLength(0);
    run(() => buttons(row('q1'), 'Show more')[0]?.props.onClick());
    expect(row('q1').findByProps({ 'data-queue-body': '' }).props['data-queue-clamped']).toBeUndefined();
    expect(buttons(row('q1'), 'Show less')[0]?.props['aria-expanded']).toBe(true);
    run(() => buttons(row('q1'), 'Show less')[0]?.props.onClick());
    expect(buttons(row('q1'), 'Show more')).toHaveLength(1);
  });

  test('a ferret with nothing queued shows the empty card, not an empty heading', () => {
    mounted = view({ groups: [group([])] });
    expect(mounted.root.findAll(n => n.props['data-queue-group'] !== undefined)).toHaveLength(0);
    expect(mounted.root.findByProps({ 'data-queue-empty': '' })).toBeDefined();
  });

  test('the empty card offers the way back to every queue', () => {
    let all = 0;
    mounted = view({ groups: [], onShowAll: () => all++ });
    run(() => buttons(mounted!.root.findByProps({ 'data-queue-empty': '' }), 'See all queues')[0]?.props.onClick());
    expect(all).toBe(1);
    mounted.unmount();
    mounted = view({ groups: [] });
    expect(buttons(mounted.root.findByProps({ 'data-queue-empty': '' }), 'See all queues')).toHaveLength(0);
  });

  test('says when nothing waits, and when it is still reading', () => {
    mounted = view({ groups: [] });
    expect(text(mounted.root.findByProps({ 'data-queue-empty': '' }))).toContain('Nothing is waiting');
    mounted.unmount();
    mounted = view({ groups: [], loading: true });
    expect(JSON.stringify(mounted.toJSON())).toContain('Reading the queues');
    expect(JSON.stringify(mounted.toJSON())).not.toContain('Nothing is waiting');
  });

  test('names the machine only when several show, opens the ferret, and offers All queues when asked', () => {
    const opened: string[] = [];
    let all = 0;
    mounted = view({ showMachine: true, onOpenFerret: g => opened.push(g.key), onShowAll: () => all++ });
    expect(JSON.stringify(mounted.toJSON())).toContain('Laptop');
    run(() => buttons(mounted!.root, 'Casen')[0]?.props.onClick());
    run(() => buttons(mounted!.root, 'All queues')[0]?.props.onClick());
    expect(opened).toEqual(['d1/s1']);
    expect(all).toBe(1);
  });

  test('only a message that can still change offers Edit and Cancel', () => {
    mounted = view();
    expect(buttons(mounted.root.findByProps({ 'data-queue-row': 'o1' }), 'Edit')).toHaveLength(1);
    expect(buttons(mounted.root.findByProps({ 'data-queue-row': 'q22' }), 'Edit')).toHaveLength(0);
  });

  test('Edit of a reply holds the person’s words alone; several messages in one have none, and Cancel stays', async () => {
    const item = { id: 'A5', title: 'Which bed first', questions: [] };
    const reply = aboutItemText(item, 'the roses');
    const log: string[] = [];
    mounted = view({
      handlers: handlers(log),
      groups: [
        group([queued('q1', 'queued', { text: reply }), queued('q22', 'queued', { text: `${reply}\n\nand buy milk` })]),
      ],
    });
    const row = (id: string) => mounted!.root.findByProps({ 'data-queue-row': id });
    expect([buttons(row('q22'), 'Edit').length, buttons(row('q22'), 'Cancel message').length]).toEqual([0, 1]);
    run(() => buttons(row('q1'), 'Edit')[0]?.props.onClick());
    expect(row('q1').findByType('textarea').props.value).toBe('the roses');
    run(() =>
      row('q1')
        .findByType('textarea')
        .props.onChange({ target: { value: 'the ferns' } }),
    );
    await runAsync(async () => buttons(row('q1'), 'Save')[0]?.props.onClick());
    expect(log).toEqual([`edit q1 ${aboutItemText(item, 'the ferns')}`]);
  });

  test("a reply waiting in the queue shows as one short line, never the item's question and choices", () => {
    const item = {
      id: 'A5',
      title: 'Which bed first',
      questions: [{ question: 'Which bed gets planted first?', choices: [{ id: 'ferns', label: 'Ferns' }] }],
    };
    mounted = view({ groups: [group([queued('q1', 'queued', { text: aboutItemText(item, 'the roses') })])] });
    const body = text(mounted.root.findByProps({ 'data-queue-row': 'q1' }).findByProps({ 'data-queue-body': '' }));
    expect(body).toBe('the roses');
    expect(body).not.toContain('What you asked');
  });

  test('edit saves the trimmed words, can be dismissed, and cannot save an empty box', async () => {
    const log: string[] = [];
    mounted = view({ handlers: handlers(log) });
    const row = () => mounted!.root.findByProps({ 'data-queue-row': 'o1' });
    run(() => buttons(row(), 'Edit')[0]?.props.onClick());
    const box = () => row().findByType('textarea');
    run(() => box().props.onChange({ target: { value: '  thanks!  ' } }));
    await runAsync(async () => buttons(row(), 'Save')[0]?.props.onClick());
    expect(log).toEqual(['edit o1 thanks!']);
    expect(row().findAllByType('textarea')).toHaveLength(0);

    run(() => buttons(row(), 'Edit')[0]?.props.onClick());
    run(() => box().props.onChange({ target: { value: '   ' } }));
    expect(buttons(row(), 'Save')[0]?.props.disabled).toBe(true);
    run(() => buttons(row(), 'Keep as is')[0]?.props.onClick());
    expect(row().findAllByType('textarea')).toHaveLength(0);
    expect(text(row().findByProps({ 'data-queue-body': '' }))).toBe('thank you');
  });

  test('cancel goes through the handler; a refusal is said in plain words and the editor stays open', async () => {
    const log: string[] = [];
    mounted = view({ handlers: handlers(log) });
    await runAsync(async () =>
      buttons(mounted!.root.findByProps({ 'data-queue-row': 'o1' }), 'Cancel message')[0]?.props.onClick(),
    );
    expect(log).toEqual(['cancel o1']);

    mounted.unmount();
    mounted = view({ handlers: handlers([], new QueueActionError('It was already typed.', 'typed')) });
    const row = () => mounted!.root.findByProps({ 'data-queue-row': 'o1' });
    run(() => buttons(row(), 'Edit')[0]?.props.onClick());
    await runAsync(async () => buttons(row(), 'Save')[0]?.props.onClick());
    expect(text(row().findByProps({ role: 'status' }))).toBe('It was already typed.');
    expect(row().findAllByType('textarea')).toHaveLength(1);
  });

  test('a message nothing proves arrived says so in the chat’s words and offers Send again behind its warning', async () => {
    const log: string[] = [];
    const row = () => mounted!.root.findByProps({ 'data-queue-row': 'u1' });
    const groups = [
      group([
        queued('u1', 'unconfirmed'),
        queued('lead', 'unconfirmed', { deliveredAs: 'lead' }),
        queued('member', 'unconfirmed', { deliveredAs: 'lead' }),
        queued('q1', 'queued'),
      ]),
    ];
    mounted = view({
      groups,
      handlers: { ...handlers(log), sendAgain: async again => void log.push(`again ${again.id}`) },
    });
    expect(text(row().findByProps({ 'data-queue-meta': 'status' }))).toBe(
      'Not sure it arrived · the agent has not shown it',
    );
    expect(text(row())).not.toContain('yped');
    // Repeating one member of a combined turn, the first included, would repeat them all; a waiting message needs none.
    for (const other of ['lead', 'member', 'q1'])
      expect(buttons(mounted.root.findByProps({ 'data-queue-row': other }), 'Send again')).toHaveLength(0);

    run(() => buttons(row(), 'Send again')[0]?.props.onClick());
    expect(text(row())).toContain('Sending again could make it read this twice');
    run(() => buttons(row(), 'Not now')[0]?.props.onClick());
    expect(buttons(row(), 'Send again anyway')).toHaveLength(0);
    expect(log).toEqual([]);

    run(() => buttons(row(), 'Send again')[0]?.props.onClick());
    await runAsync(async () => buttons(row(), 'Send again anyway')[0]?.props.onClick());
    expect(log).toEqual(['again u1']);
    expect(buttons(row(), 'Send again')).toHaveLength(0);

    // A refusal is said, and the choice stays; a page that cannot send again offers nothing.
    mounted.unmount();
    mounted = view({
      groups,
      handlers: {
        ...handlers([]),
        sendAgain: async () => {
          throw new Error('It is still in the agent’s box.');
        },
      },
    });
    run(() => buttons(row(), 'Send again')[0]?.props.onClick());
    await runAsync(async () => buttons(row(), 'Send again anyway')[0]?.props.onClick());
    expect(text(row().findByProps({ role: 'status' }))).toBe('It is still in the agent’s box.');
    expect(buttons(row(), 'Send again anyway')).toHaveLength(1);
    mounted.unmount();
    mounted = view({ groups });
    expect(buttons(row(), 'Send again')).toHaveLength(0);
  });

  test('a failure that is not an Error still says something', async () => {
    mounted = view({
      handlers: {
        edit: async () => undefined,
        cancel: async () => {
          throw 'nope';
        },
      },
    });
    await runAsync(async () =>
      buttons(mounted!.root.findByProps({ 'data-queue-row': 'o1' }), 'Cancel message')[0]?.props.onClick(),
    );
    expect(JSON.stringify(mounted.toJSON())).toContain('That did not work.');
  });
});

describe('QueuePageView send times', () => {
  const NOW = Date.parse('2026-11-04T11:00:00.000Z');
  const clock = (instant: string): string => clockOfInstant(instant)?.short ?? '';

  test('each held row says when it sends and the ferret shows the earliest', () => {
    mounted = view({
      now: NOW,
      groups: [
        group([
          queued('q1', 'queued', { holdUntil: '2026-11-04T11:30:00.000Z' }),
          queued('q22', 'queued', { holdUntil: '2026-11-04T11:20:00.000Z' }),
        ]),
      ],
    });
    const { root } = mounted;
    expect(
      text(root.findByProps({ 'data-queue-row': 'q1' }).findByProps({ 'data-queue-send': '2026-11-04T11:30:00.000Z' })),
    ).toBe(`sends by ${clock('2026-11-04T11:30:00.000Z')}`);
    expect(text(root.findByProps({ 'data-queue-group-send': '2026-11-04T11:20:00.000Z' }))).toBe(
      `next send ${clock('2026-11-04T11:20:00.000Z')}`,
    );
  });

  test('a hold that is up says due now, on the row and on the ferret, whatever a later hold says', () => {
    mounted = view({
      now: NOW,
      groups: [
        group([
          queued('q1', 'queued', { holdUntil: '2026-11-04T11:20:00.000Z' }),
          queued('q22', 'queued', { holdUntil: '2026-11-04T10:59:00.000Z' }),
          queued('q3', 'queued', { holdUntil: '2026-11-04T11:00:00.000Z' }),
        ]),
      ],
    });
    const { root } = mounted;
    for (const id of ['q22', 'q3']) {
      expect(text(root.findByProps({ 'data-queue-row': id }).findByProps({ 'data-queue-send': 'due' }))).toBe(
        'due now',
      );
    }
    expect(text(root.findByProps({ 'data-queue-group-send': 'due' }))).toBe('due now');
  });

  test('a row waiting on a busy ferret with no hold says when its turn ends; one on this device says nothing', () => {
    mounted = view({ now: NOW, groups: [group([saved, queued('q1', 'queued', { waitReason: 'busy' })])] });
    const { root } = mounted;
    expect(text(root.findByProps({ 'data-queue-row': 'q1' }).findByProps({ 'data-queue-send': 'turn' }))).toBe(
      'when its turn ends',
    );
    expect(text(root.findByProps({ 'data-queue-group-send': 'turn' }))).toBe('when its turn ends');
    expect(
      root.findByProps({ 'data-queue-row': 'o1' }).findAll(n => n.props['data-queue-send'] !== undefined),
    ).toHaveLength(0);
  });
});

describe('older messages on the queue page', () => {
  const older = (props: Partial<Parameters<typeof QueuePageView>[0]> = {}) =>
    view({
      groups: [group([queued('q1', 'read')])],
      olderKeys: new Set(['d1/s1']),
      onLoadOlder: () => undefined,
      ...props,
    });

  test('offers to read older messages only for a ferret the machine has more for, and only when the page can ask', () => {
    mounted = older();
    expect(text(mounted.root.findByProps({ 'data-queue-older': '' }))).toBe('Show older messages');
    mounted.unmount();
    mounted = older({ olderKeys: new Set() });
    expect(mounted.root.findAllByProps({ 'data-queue-older': '' })).toHaveLength(0);
    mounted.unmount();
    mounted = older({ onLoadOlder: undefined });
    expect(mounted.root.findAllByProps({ 'data-queue-older': '' })).toHaveLength(0);
  });

  test('asks for the ferret’s older page when pressed, and says so while reading', () => {
    const asked: string[] = [];
    mounted = older({ onLoadOlder: each => asked.push(each.key) });
    run(() => mounted?.root.findByProps({ 'data-queue-older': '' }).props.onClick());
    expect(asked).toEqual(['d1/s1']);
    mounted.unmount();

    mounted = older({ loadingOlder: 'd1/s1' });
    const button = mounted.root.findByProps({ 'data-queue-older': '' });
    expect(text(button)).toBe('Reading older messages…');
    expect(button.props.disabled).toBe(true);
  });

  test('says a failed read of older messages could not be read, beside the button to try again', () => {
    mounted = older({ olderFailed: 'd1/s1' });
    expect(JSON.stringify(mounted.toJSON())).toContain('Older messages could not be read. Try again.');
    expect(text(mounted.root.findByProps({ 'data-queue-older': '' }))).toBe('Show older messages');
  });
});

describe('QueuePageView search (G6 · W-05)', () => {
  const box = () => mounted!.root.findByProps({ 'data-queue-search': '' });
  const type = (value: string) => run(() => box().props.onChange({ target: { value } }));
  const shown = () =>
    mounted!.root.findAll(n => n.props['data-queue-row'] !== undefined).map(n => n.props['data-queue-row']);

  test('a labelled search box sits above the messages, native so the keyboard reaches it', () => {
    mounted = view();
    expect(box().type).toBe('input');
    expect(box().props.type).toBe('search');
    expect(box().props['aria-label']).toBe('Search messages');
    expect(shown()).toEqual(['o1', 'q1', 'q22', 'q333']);
  });

  test('filters the waiting rows and the finished ones by their words, case-insensitively', () => {
    mounted = view();
    type('THANK');
    expect(shown()).toEqual(['o1']);
    type('text q22');
    expect(shown()).toEqual(['q22']);
  });

  test('also finds a message by who sent it', () => {
    mounted = view();
    type('mira');
    expect(shown()).toEqual(['q333']);
  });

  test('the next-up mark and the waiting count do not move with the filter', () => {
    mounted = view({ now: Date.parse('2026-10-30T10:15:00.000Z') });
    const before = JSON.stringify(mounted.toJSON());
    expect(before).toContain('3 messages are waiting');
    type('text q1');
    expect(shown()).toEqual(['q1']);
    expect(JSON.stringify(mounted.toJSON())).toContain('3 messages are waiting');
  });

  test('says what matched nothing, and the Clear button brings every message back', () => {
    mounted = view();
    type('zebra');
    expect(shown()).toEqual([]);
    const empty = mounted.root.findByProps({ 'data-queue-no-match': '' });
    expect(text(empty)).toContain('No message matched “zebra”');
    run(() => buttons(empty, 'Clear search')[0]?.props.onClick());
    expect(shown()).toEqual(['o1', 'q1', 'q22', 'q333']);
    expect(box().props.value).toBe('');
  });

  test('Escape in the box clears it', () => {
    mounted = view();
    type('mira');
    run(() => box().props.onKeyDown({ key: 'Escape', preventDefault: () => undefined }));
    expect(box().props.value).toBe('');
    expect(shown()).toHaveLength(4);
  });

  test('a ferret with no match loses its card while it filters, and the empty state is not "Nothing is waiting"', () => {
    mounted = view({
      groups: [
        group([queued('a1', 'queued')]),
        { ...group([queued('b1', 'queued')], 'd1/s2'), ferret: 'Mira', ferretId: 's2' },
      ],
    });
    type('text b1');
    expect(
      mounted.root.findAll(n => n.props['data-queue-group'] !== undefined).map(n => n.props['data-queue-group']),
    ).toEqual(['d1/s2']);
    type('nope');
    expect(JSON.stringify(mounted.toJSON())).not.toContain('Nothing is waiting');
  });

  test('no box while nothing is waiting or reading, and "Show older" stays reachable while filtering', () => {
    mounted = view({ groups: [] });
    expect(mounted.root.findAllByProps({ 'data-queue-search': '' })).toHaveLength(0);
    mounted.unmount();
    mounted = view({ olderKeys: new Set(['d1/s1']), onLoadOlder: () => undefined });
    type('zebra');
    expect(mounted.root.findAllByProps({ 'data-queue-older': '' }).length).toBeGreaterThan(0);
    expect(text(mounted.root.findByProps({ 'data-queue-no-match': '' }))).toContain('older messages');
  });
});

describe('QueuePageView search announcement (G6 · ARIA22)', () => {
  const box = () => mounted!.root.findByProps({ 'data-queue-search': '' });
  const type = (value: string) => run(() => box().props.onChange({ target: { value } }));
  const region = () => mounted!.root.findAllByProps({ 'data-queue-search-status': '' });

  test('the status region is mounted, and empty, before any search says anything', () => {
    mounted = view();
    expect(region()).toHaveLength(1);
    expect(region()[0]?.props.role).toBe('status');
    expect(text(region()[0]!)).toBe('');
  });

  test('a first search with no match fills the region that was already there', () => {
    mounted = view();
    const before = region()[0]!;
    type('zebra');
    expect(region()).toHaveLength(1);
    expect(region()[0]).toBe(before);
    expect(text(region()[0]!)).toContain('No message matched “zebra”');
    type('');
    expect(region()).toHaveLength(1);
    expect(text(region()[0]!)).toBe('');
  });

  test('no region without a search box', () => {
    mounted = view({ groups: [] });
    expect(region()).toHaveLength(0);
  });
});

for (const fail of [false, true]) {
  test(`cancel shows a spinner, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    let calls = 0;
    mounted = view({
      handlers: {
        edit: async () => {},
        cancel: async () => {
          calls += 1;
          await new Promise<void>(resolve => {
            release = resolve;
          });
          if (fail) throw new Error('Cancel refused');
        },
      },
    });
    const row = () => mounted!.root.findByProps({ 'data-queue-row': 'o1' });
    const cancel = buttons(row(), 'Cancel message')[0]!;
    await runAsync(async () => {
      cancel.props.onClick();
      cancel.props.onClick();
    });
    await runAsync(async () => {
      await clock.wait(170);
    });
    expect(calls).toBe(1);
    const busy = buttons(row(), 'Cancelling…')[0]!;
    expect(busy.props.disabled).toBe(true);
    expect(busy.findAllByProps({ 'data-spinner': '' })).toHaveLength(1);
    await runAsync(async () => release());
    expect(buttons(row(), 'Cancel message')[0]?.props.disabled).toBe(false);
    expect(row().findAllByProps({ 'data-spinner': '' })).toHaveLength(0);
    if (fail) expect(text(row())).toContain('Cancel refused');
  });
}

test('a waiting message names the ferret that wrote it by its id; a person’s and the program’s name none', () => {
  expect(queued('q1', 'queued', { sender: 'agent', from: 'f-torrey', fromName: 'torrey' }).senderId).toBe('f-torrey');
  expect(queued('q2', 'queued').senderId).toBeUndefined();
  expect(queued('q3', 'queued', { sender: 'daemon', from: 'f-torrey' }).senderId).toBeUndefined();
});
