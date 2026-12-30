/** THE TABLE on the board page: one line for each task that goes on, its name, its type and its status; three choices, kept on this device. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { BoardViewMemory } from '../../../app/lib/board-view-memory.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { keepTableChoices, readTableChoices, TABLE_CHOICES_KEY, TABLE_STATUSES } from '../../../app/lib/task-table.ts';
import { BoardPage } from '../../../app/views/board-page.tsx';
import type { TaskView } from '../../../contract/index.ts';
import { boardAnswer, boardTask, fakeEnvironment, fakePort, PROJECT, servedBoard } from './board-support.ts';

let view: Mounted | null = null;
beforeEach(() => localStorage.removeItem(TABLE_CHOICES_KEY));
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const task = (id: string, title: string, lane: string, over: Record<string, unknown> = {}): TaskView =>
  boardTask(id, {
    title,
    lane,
    laneId: lane,
    askedBy: 'person',
    origin: 'human',
    visibility: 'public',
    work: { kind: 'make', stage: 'work' },
    ...over,
  });
const LISTED = [{ id: PROJECT, name: 'Garden', path: '/work/garden' }] as never;
const step = { askedBy: 'agent', origin: 'agent', visibility: 'private', parent: { id: 'F1' } };
const OPEN = [
  task('F1', 'Water the beds early', 'doing', { lastTouchedAt: '2026-08-01T10:00:00.000Z' }),
  task('F2', 'Paint for the gate', 'discovery', {
    work: { kind: 'find-out', stage: 'discovery' },
    lastTouchedAt: '2026-08-01T11:00:00.000Z',
  }),
  task('F3', 'Print the labels', 'new', { work: { kind: 'make', stage: 'triage' } }),
  task('F4', 'Send the harvest list', 'ready', { work: { kind: 'act', stage: 'work' }, badges: ['needs-you'] }),
  task('F5', 'Mend the clock', 'doing', step),
  task('F6', 'Try the clock', 'proving', { ...step, work: { kind: 'make', stage: 'built' } }),
];
const CLOSED = [
  task('F7', 'Why are the beds dry?', 'done', {
    work: { kind: 'find-out', stage: 'done', next: ['F1'] },
    goesOn: { open: 1, total: 1 },
  }),
  task('F8', 'A bench', 'done', { work: { kind: 'make', stage: 'done' } }),
  task('F9', 'A pond', 'done', { work: { kind: 'make', stage: 'failed' }, badges: ['failed'] }),
];

const draw = async (options: { phone?: boolean; open?: readonly TaskView[]; closed?: () => Promise<never> } = {}) => {
  const asked: { state: string; agents: boolean }[] = [];
  const went: string[] = [];
  const store = new DaemonBoardStore(
    fakePort({
      ...servedBoard(async (_daemon, query) => {
        asked.push({ state: query.state, agents: query.agents });
        if (query.state === 'closed' && options.closed !== undefined) return await options.closed();
        return boardAnswer([...(query.state === 'closed' ? CLOSED : (options.open ?? OPEN))], { projectId: PROJECT });
      }),
      projects: async () => LISTED,
    }),
    fakeEnvironment(),
  );
  view = await mount(
    <BoardPage
      callsigns={new Map()}
      machines={[{ connection: THIS_MACHINE, name: 'This machine' }]}
      now={Date.parse('2026-08-01T12:00:00.000Z')}
      onNavigate={to => void went.push(to)}
      onSearch={() => undefined}
      phone={options.phone ?? false}
      search="view=table"
      store={store}
      viewMemory={new BoardViewMemory({ getItem: () => null, setItem: () => undefined })}
    />,
  );
  const { container } = view;
  await settleUntil(() => container.querySelector('[data-board-table]') !== null, 'the Table', interact);
  return { root: container, asked, went };
};
const said = (root: HTMLElement) =>
  [...root.querySelectorAll('.fy-table__line')].map(line => (line.textContent ?? '').replace(/\s+/gu, ' ').trim());
const press = async (root: HTMLElement, selector: string) =>
  await interact(() => must(root.querySelector<HTMLElement>(selector), selector).click());

const MINE = [
  'Send the harvest list Act · Needs you',
  'Paint for the gate Discovery · Doing',
  'Water the beds early Make · Doing',
  'Print the labels Make · Triage',
];

describe('the Table', () => {
  it('has one line for each task that goes on, what needs the owner first, and no step a ferret made for itself', async () => {
    const { root, asked } = await draw();
    expect(said(root)).toEqual(MINE);
    expect(root.querySelector('.fy-table__line')?.getAttribute('title')).toBe('Send the harvest list');
    expect(root.querySelector('[data-count]')).toBeNull();
    expect(asked.every(query => query.state === 'open' && query.agents)).toBe(true);
  });

  it('"All" adds the ferrets’ own steps, and the choice is kept on this device', async () => {
    const { root } = await draw();
    await press(root, '[data-table-mine="false"]');
    expect(said(root)).toEqual([
      ...MINE.slice(0, 3),
      'Mend the clock Make · Doing',
      'Print the labels Make · Triage',
      'Try the clock Make · Proving',
    ]);
    expect(readTableChoices()).toEqual({ mine: false, kind: null, status: null });
  });

  it('never hides a question to the owner, also when a ferret’s own step asks it', async () => {
    const { root } = await draw({ open: [task('F5', 'Mend the clock', 'doing', { ...step, badges: ['needs-you'] })] });
    expect(said(root)).toEqual(['Mend the clock Make · Needs you']);
  });

  it('says Proving, not "Needs you", of a task whose proof runs by itself, unless a question on it is open', async () => {
    const proving = { work: { kind: 'make', stage: 'built' }, lastTouchedAt: '2026-08-01T10:00:00.000Z' };
    const { root } = await draw({
      open: [
        task('F1', 'Water the beds early', 'proving', proving),
        task('F2', 'Paint the gate', 'proving', { ...proving, badges: ['needs-you'] }),
      ],
    });
    expect(said(root)).toEqual(['Paint the gate Make · Needs you', 'Water the beds early Make · Proving']);
  });

  it('a press on a line opens the task', async () => {
    const { root, went } = await draw({ phone: true });
    await press(root, '[data-task="F1"] .fy-table__line');
    expect(went.map(to => to.replace(/^\/d\/[^/]+/u, ''))).toEqual(['/task/F1']);
  });

  it('is narrowed by type and by status', async () => {
    keepTableChoices({ mine: true, kind: 'find-out', status: null });
    expect(said((await draw()).root)).toEqual([MINE[1] as string]);
    await view?.unmount();
    keepTableChoices({ mine: true, kind: 'make', status: 'Doing' });
    expect(said((await draw()).root)).toEqual([MINE[2] as string]);
    await view?.unmount();
    keepTableChoices({ mine: true, kind: null, status: 'Parked' });
    expect((await draw()).root.textContent).toContain('No task fits.');
  });

  it('says how many that need the owner a kept choice leaves out, and one press shows them', async () => {
    keepTableChoices({ mine: true, kind: null, status: 'Doing' });
    const { root } = await draw();
    expect(root.querySelector('.fy-table__left-out')?.textContent).toBe('1 more needs you');
    await press(root, '.fy-table__left-out');
    expect(said(root)).toEqual(MINE);
    expect(root.querySelector('.fy-table__left-out')).toBeNull();
    expect(readTableChoices()).toEqual({ mine: true, kind: null, status: null });
  });

  it('reads the finished ones only for Done, and says where an ended Discovery goes on', async () => {
    keepTableChoices({ mine: true, kind: null, status: 'Done' });
    const { root, asked } = await draw();
    await settleUntil(() => said(root).length === 3, 'the finished ones', interact);
    expect(said(root).toSorted()).toEqual([
      'A bench Make · Done',
      'A pond Make · Failed',
      'Why are the beds dry? Discovery · Goes on in &F1',
    ]);
    expect(asked.some(query => query.state === 'closed')).toBe(true);
  });

  it('puts a finished one whose design still waits for the yes first, and says so', async () => {
    keepTableChoices({ mine: true, kind: null, status: 'Done' });
    const ended = task('F10', 'A new shed', 'done', {
      work: { kind: 'find-out', stage: 'done', next: ['F1'] },
      goesOn: { open: 1, total: 1 },
      badges: ['needs-you'],
      worldBlocks: [
        { kind: 'decision', on: null, freedBy: 'design-approval', since: '2026-08-01T09:00:00.000Z', note: 'x' },
      ],
    });
    const { root } = await draw({
      closed: async () => boardAnswer([...CLOSED, ended], { projectId: PROJECT }) as never,
    });
    await settleUntil(() => said(root).length === 4, 'the finished ones', interact);
    expect(said(root)[0]).toBe('A new shed Discovery · Done, its design still waits for your yes');
  });

  it('says that the finished ones could not be read', async () => {
    keepTableChoices({ mine: true, kind: null, status: 'Done' });
    const { root } = await draw({ closed: async () => await Promise.reject(new Error('no answer')) });
    await settleUntil(() => root.querySelector('.fy-table__note') !== null, 'the failure', interact);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The finished tasks could not be read.');
  });

  it('says so when nothing goes on', async () => {
    const own = [task('F5', 'Mend the clock', 'doing', step)];
    const { root } = await draw({ open: own });
    expect(root.textContent).toContain('Nothing you asked for goes on right now.');
    await press(root, '[data-table-mine="false"]');
    expect(said(root)).toHaveLength(1);
  });

  it('works where the storage is denied: nothing is chosen, and a choice is no fault', () => {
    const denied = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(readTableChoices(denied)).toEqual({ mine: true, kind: null, status: null });
    expect(() => keepTableChoices({ mine: false, kind: null, status: null }, denied)).not.toThrow();
  });

  it('takes a stored choice it does not know as none', () => {
    localStorage.setItem(TABLE_CHOICES_KEY, '{"mine":');
    expect(readTableChoices()).toEqual({ mine: true, kind: null, status: null });
    localStorage.setItem(TABLE_CHOICES_KEY, '{"mine":false,"kind":"bug","status":"Lost"}');
    expect(readTableChoices()).toEqual({ mine: false, kind: null, status: null });
    expect(new Set(TABLE_STATUSES).size).toBe(TABLE_STATUSES.length);
  });
});
