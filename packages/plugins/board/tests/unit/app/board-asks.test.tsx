import { afterEach, describe, expect, it } from 'bun:test';
import type { AskListSnapshot } from '@ferretry/core-asks/contract/v2';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { clientBoardPort } from '../../../app/lib/board-client.ts';
import { askHeading, askSessions, collectAsks, type SessionAgenda } from '../../../app/lib/board-asks.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { AsksList } from '../../../app/views/detail/board-detail-sections.tsx';
import { boardTask, CHILD, fakeEnvironment, fakePort, flush, laptop, PROJECT, workstation } from './board-support.ts';
import { openTab } from './work-detail-support.ts';

const LEAD = 'mvuc7tsf-0c3d50df';
const names = (ferret: string): string => (ferret === LEAD ? 'Denisha' : ferret.slice(0, 6));

const open = (id: string, extra: Record<string, unknown> = {}) => ({ id, subject: `Ask ${id}`, ...extra });
const resolved = (id: string, taskId: string, extra: Record<string, unknown> = {}) => ({
  id,
  subject: `Done ${id}`,
  task: { id: taskId },
  resolvedAt: '2026-08-01T10:00:00.000Z',
  disposition: 'done',
  resolutionNote: null,
  ...extra,
});
const snapshot = (parts: { items?: unknown[]; resolved?: unknown[] }): AskListSnapshot =>
  ({ items: parts.items ?? [], resolved: parts.resolved ?? [] }) as unknown as AskListSnapshot;

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('board-app: the card’s Agenda asks (v4 parity)', () => {
  it('askHeading is the title when it has one, else the subject', () => {
    expect(askHeading({ subject: ' Plan ', title: '  ' })).toBe('Plan');
    expect(askHeading({ subject: 'Plan', title: 'OK to build?' })).toBe('OK to build?');
  });

  it('askSessions lists the ferrets that raised an open ask, the owner and the assignee, once each', () => {
    expect(askSessions({ openAsks: [{ ferret: CHILD, id: 'A1' }], owner: LEAD, assignee: CHILD } as never)).toEqual([
      CHILD,
      LEAD,
    ]);
  });

  it('collectAsks keeps the card’s own open asks, blocking first, and only this card’s answered ones, newest first', () => {
    const task = boardTask('F3', {
      openAsks: [
        { ferret: LEAD, id: 'A1' },
        { ferret: LEAD, id: 'A2' },
      ],
    });
    const agendas: SessionAgenda[] = [
      {
        sessionId: LEAD,
        snapshot: snapshot({
          items: [open('A1'), open('A2', { blockingNow: true })],
          resolved: [
            resolved('A3', 'F3'),
            resolved('A4', 'F9'),
            resolved('A5', 'F3', { resolvedAt: '2026-08-01T11:00:00.000Z' }),
          ],
        }),
      },
    ];
    const asks = collectAsks(task, agendas);
    expect(asks.open.map(row => [row.id, row.blocking])).toEqual([
      ['A2', true],
      ['A1', false],
    ]);
    expect(asks.resolved.map(row => row.item.id)).toEqual(['A5', 'A3']);
    expect(asks.reading).toBe(false);
  });

  it('collectAsks says it is still reading while an agenda has not answered, and names the ask without its item', () => {
    const task = boardTask('F3', { openAsks: [{ ferret: LEAD, id: 'A1' }] });
    const asks = collectAsks(task, [{ sessionId: LEAD, snapshot: null }]);
    expect(asks.reading).toBe(true);
    expect(asks.open).toEqual([{ ferret: LEAD, id: 'A1', item: null, blocking: false }]);
  });

  it('AsksList draws blocking, open and answered rows, and a row opens its ask in the Agenda', async () => {
    const task = boardTask('F3', {
      openAsks: [
        { ferret: LEAD, id: 'A1' },
        { ferret: LEAD, id: 'A2' },
      ],
    });
    const asks = collectAsks(task, [
      {
        sessionId: LEAD,
        snapshot: snapshot({
          items: [open('A1'), open('A2', { blockingNow: true })],
          resolved: [
            resolved('A3', 'F3', { resolutionNote: 'ship it' }),
            resolved('A6', 'F3', { disposition: 'dismissed' }),
          ],
        }),
      },
    ]);
    const opened: string[] = [];
    view = await mount(
      <AsksList asks={asks} names={names} onOpen={(ferret, id) => void opened.push(`${ferret}/${id}`)} />,
    );
    const rows = [...view.container.querySelectorAll('li')].map(row => row.textContent);
    expect(rows).toEqual(['Blocking · Ask A2', 'Open · Ask A1', 'Answered · Done A3 · ship it', 'Dismissed · Done A6']);
    await interact(() =>
      (must(view?.container.querySelector('[data-ask-open="A2"]'), 'the A2 row') as HTMLElement).click(),
    );
    expect(opened).toEqual([`${LEAD}/A2`]);
  });

  it('AsksList draws plain words, with nothing to open, where the Agenda is not offered', async () => {
    view = await mount(
      <AsksList
        asks={{
          open: [{ ferret: LEAD, id: 'A1', blocking: false, item: null }],
          resolved: [],
          reading: false,
        }}
        names={names}
      />,
    );
    expect(view.container.querySelector('button')).toBeNull();
    expect(view.container.querySelector('[data-ask-open]')).toBeNull();
    expect(view.container.querySelector('li')?.textContent).toContain('Open · A1 from');
  });

  it('AsksList says when none was raised or when it is still reading', async () => {
    view = await mount(
      <AsksList asks={{ open: [], resolved: [], reading: false }} names={names} onOpen={() => undefined} />,
    );
    expect(view.container.textContent).toBe('No questions yet.');
    await view.unmount();
    view = await mount(
      <AsksList asks={{ open: [], resolved: [], reading: true }} names={names} onOpen={() => undefined} />,
    );
    expect(view.container.textContent).toBe('Reading the questions…');
  });

  it('the task page shows a question that waits at its top and the answered ones under Related, live, and none for a task with no asks', async () => {
    const asked = boardTask('F3', { openAsks: [{ ferret: LEAD, id: 'A1' }], owner: LEAD, assignee: null });
    const quiet = boardTask('F4', { owner: LEAD, assignee: null });
    const reads: string[] = [];
    let current = snapshot({ items: [open('A1', { blockingNow: true })], resolved: [resolved('A7', 'F3')] });
    const port = fakePort({
      card: async (_daemon, id) => ({ card: id === 'F3' ? asked : quiet }),
      agenda: async (_daemon, ferret) => {
        reads.push(ferret);
        return current;
      },
    });
    const store = new DaemonBoardStore(port, fakeEnvironment());
    const props = {
      machine: { connection: laptop, name: 'Laptop' },
      names,
      now: Date.parse('2026-08-01T12:00:00.000Z'),
      onClose: () => undefined,
      onNavigate: () => undefined,
      projectName: (id: string) => id,
      store,
    };
    view = await mount(<BoardDetail {...props} taskId="F3" />);
    await flush();
    const rows = (section: string): (string | null)[] =>
      [...(view?.container.querySelectorAll(`[data-section="${section}"] li`) ?? [])].map(row => row.textContent);
    expect(view.container.querySelector('[data-section="asks"] h3')?.textContent).toBe('Waits for your answer');
    expect(rows('asks')).toEqual(['Blocking · Ask A1']);
    await openTab(view.container, 'related');
    expect(rows('answered')).toEqual(['Answered · Done A7']);
    expect(reads).toEqual([LEAD]);

    // LIVE: a later agenda snapshot for the SAME, unchanged, mounted task updates its rows (no board refresh, no remount).
    current = snapshot({
      items: [open('A1', { title: 'Retitled: OK to build?' })],
      resolved: [resolved('A8', 'F3', { resolvedAt: '2026-08-01T11:30:00.000Z' }), resolved('A7', 'F3')],
    });
    // Another machine's asks change nothing here and read nothing.
    store.noteAsksChanged(workstation.daemonId);
    await flush();
    expect(reads).toEqual([LEAD]);
    await interact(async () => {
      store.noteAsksChanged(laptop.daemonId);
      await flush();
    });
    expect(reads).toEqual([LEAD, LEAD]);
    expect(rows('asks')).toEqual(['Open · Retitled: OK to build?']);
    expect(rows('answered')).toEqual(['Answered · Done A8', 'Answered · Done A7']);
    // Unmounting lets go of the watch: a later change reads nothing.
    await view.unmount();
    store.noteAsksChanged(laptop.daemonId);
    await flush();
    expect(reads).toEqual([LEAD, LEAD]);

    view = await mount(<BoardDetail {...props} taskId="F4" />);
    await flush();
    expect(view.container.querySelector('[data-section="asks"]')).toBeNull();
  });

  it('a question of the task that changed is asked of the task again at once: one that waits no more is gone from its page', async () => {
    let open = [{ ferret: LEAD, id: 'A1' }];
    const cards: string[] = [];
    const store = new DaemonBoardStore(
      fakePort({
        card: async (_daemon, id) => {
          cards.push(id);
          return { card: boardTask('F3', { openAsks: open, owner: LEAD, assignee: null }) };
        },
        agenda: async () => snapshot({}),
      }),
      fakeEnvironment(),
    );
    view = await mount(
      <BoardDetail
        machine={{ connection: laptop, name: 'Laptop' }}
        names={names}
        now={Date.parse('2026-08-01T12:00:00.000Z')}
        onClose={() => undefined}
        onNavigate={() => undefined}
        projectName={id => id}
        store={store}
        taskId="F3"
      />,
    );
    await flush();
    const waits = () => view?.container.querySelector('[data-section="asks"]') ?? null;
    expect(waits()).not.toBeNull();
    open = [];
    // Another question, the same number on another machine, and a change that names none: the task is not read.
    await interact(async () => {
      store.noteAsksChanged(laptop.daemonId, 'A2');
      store.noteAsksChanged(workstation.daemonId, 'A1');
      store.noteAsksChanged(laptop.daemonId);
      await flush();
    });
    expect(cards).toEqual(['F3']);
    await interact(async () => {
      store.noteAsksChanged(laptop.daemonId, 'A1');
      await flush();
    });
    expect(cards).toEqual(['F3', 'F3']);
    expect(waits()).toBeNull();
  });

  it('a yes written while the task is being read is on its page as soon as the machine says so, not at the next beat', async () => {
    const waiting: ((title: string) => void)[] = [];
    const openAsks = [{ ferret: LEAD, id: 'A1' }];
    const store = new DaemonBoardStore(
      fakePort({
        card: (_daemon, id) =>
          new Promise(resolve => waiting.push(title => resolve({ card: boardTask(id, { title, openAsks }) }))),
      }),
      fakeEnvironment(),
    );
    const release = store.watchTask(laptop, 'F3');
    const title = () => store.taskState(laptop.daemonId, 'F3').task?.title;
    waiting[0]?.('as it was');
    await flush();
    store.noteAsksChanged(laptop.daemonId, 'A1');
    store.noteEvent(laptop.daemonId, { projectId: PROJECT, taskIds: ['F3'] });
    store.noteAsksChanged(laptop.daemonId, 'A1');
    await flush();
    expect(waiting).toHaveLength(2);
    waiting[1]?.('before the yes');
    await flush();
    expect([waiting.length, title()]).toEqual([3, 'before the yes']);
    waiting[2]?.('approved');
    await flush();
    expect([waiting.length, title()]).toEqual([3, 'approved']);
    release();
  });

  it('a machine whose asks change all the time still shows each agenda it read', async () => {
    const waiting: ((snapshot: AskListSnapshot) => void)[] = [];
    const store = new DaemonBoardStore(
      fakePort({ agenda: () => new Promise(resolve => waiting.push(resolve)) }),
      fakeEnvironment(),
    );
    const release = store.watchAgenda(laptop, LEAD);
    for (const title of ['one', 'two', 'three']) {
      store.noteAsksChanged(laptop.daemonId);
      waiting.at(-1)?.(snapshot({ items: [open('A1', { title })] }));
      await flush();
      expect(store.agendaSnapshot(laptop.daemonId, LEAD)?.items[0]?.title).toBe(title);
    }
    release();
  });

  it('the runtime hears asks.v2.changed (machine-wide) and re-reads the agendas a card is watching', async () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    const reads: string[] = [];
    const runtime = boardRuntimeOf({
      call: (async (route: string, init: { readonly params?: { readonly ferretId?: string } }) => {
        if (route === 'GET /v1/ferrets/:ferretId/agenda') reads.push(init.params?.ferretId ?? '');
        return null;
      }) as never,
      subscribe: ((event: { readonly name: string }, handler: (payload: unknown) => void) => {
        handlers.set(event.name, handler);
        return () => undefined;
      }) as never,
    } as never);
    expect([...handlers.keys()].sort()).toEqual(['asks.v2.changed', 'board.changed']);
    const release = runtime.store.watchAgenda(THIS_MACHINE, LEAD);
    await flush();
    expect(reads).toEqual([LEAD]);
    handlers.get('asks.v2.changed')?.({ ask: 'A1' });
    await flush();
    expect(reads).toEqual([LEAD, LEAD]);
    release();
    handlers.get('asks.v2.changed')?.({});
    await flush();
    expect(reads).toEqual([LEAD, LEAD]);
  });

  it('the client reads a ferret’s agenda and answers null for what it cannot read', async () => {
    const calls: unknown[] = [];
    const client = (answer: () => unknown) => ({
      call: (async (route: string, init: unknown) => {
        calls.push([route, init]);
        return answer();
      }) as never,
    });
    expect(await clientBoardPort(client(() => 'nonsense')).agenda(laptop, LEAD)).toBeNull();
    expect(
      await clientBoardPort(
        client(() => {
          throw new Error('refused');
        }),
      ).agenda(laptop, LEAD),
    ).toBeNull();
    expect(calls[0]).toEqual(['GET /v1/ferrets/:ferretId/agenda', { params: { ferretId: LEAD } }]);
  });

  it('a ferret with more than twenty open notices: the client reads them all, so a task still shows its own', async () => {
    const many = Array.from({ length: 23 }, (_, at) => ({
      id: `A${at + 1}`,
      source: 'agent-raised',
      sourceRef: null,
      subject: `Boat ${at + 1} is in`,
      why: 'It came in today.',
      howToResolve: 'Read it.',
      waitingSince: '2026-12-08T12:00:00.000Z',
      raisedBy: 'agent',
      raisedBySession: LEAD,
      raisedByName: 'pier',
    }));
    const list = { ...snapshot({ items: many }), v: 1, sessionId: LEAD, count: many.length, parseErrors: 0 };
    const client = { call: (async () => ({ ...list, updatedAt: '2026-12-08T13:00:00.000Z' })) as never };
    expect((await clientBoardPort(client).agenda(laptop, LEAD))?.items).toHaveLength(23);
  });
});
