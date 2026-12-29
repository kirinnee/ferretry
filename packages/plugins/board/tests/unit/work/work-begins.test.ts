/** WORK BEGINS WHEN IT IS SEEN: the first change or commit of the ferret that owns a task puts it on it; nothing else does, and nothing twice. */
import { describe, expect, it } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import type { TranscriptEvent } from '../../../daemon/lib/board/transcript-events.ts';
import { mayBegin, settledAt, WorkBegins, type WorkBeginsPorts } from '../../../daemon/lib/work/work-begins.ts';

const YES = '2026-11-06T09:00:00.000Z';
const at = (minute: number): string => `2026-11-06T09:${String(minute).padStart(2, '0')}:00.000Z`;
const ready = (over: Record<string, unknown> = {}): Task =>
  ({
    id: 'F1',
    owner: 'nova',
    assignee: null,
    dropped: null,
    createdAt: '2026-11-06T08:00:00.000Z',
    work: { kind: 'make', stage: 'work' },
    history: [{ seq: 1, at: YES, type: 'staged', from: 'spec', to: 'work' }],
    ...over,
  }) as unknown as Task;

const opener = (minute: number): TranscriptEvent =>
  ({ kind: 'message', role: 'user', text: 'go on', timestamp: at(minute) }) as TranscriptEvent;
const call = (name: string, input: Record<string, unknown>, minute?: number): TranscriptEvent =>
  ({
    kind: 'tool-call',
    role: 'assistant',
    call: { id: `${name}-${String(minute)}`, name, input },
    ...(minute === undefined ? {} : { timestamp: at(minute) }),
  }) as TranscriptEvent;
const edit = (minute?: number): TranscriptEvent => call('Edit', { file_path: '/work/src/gate.ts' }, minute);
const shell = (command: string, minute?: number): TranscriptEvent => call('Bash', { command }, minute);

const world = (events: readonly TranscriptEvent[], over: Partial<WorkBeginsPorts> & { readonly task?: Task } = {}) => {
  const state = { task: over.task ?? ready() };
  const asked: string[] = [];
  const said: string[] = [];
  const { task: _task, ...ports } = over;
  const begins = new WorkBegins({
    folder: async () => '/work',
    onIt: async () => state.task,
    tail: async ferret => {
      asked.push(ferret);
      return events;
    },
    changedSince: async () => ['src/gate.ts'],
    waits: async () => false,
    begin: async (_id, ferret, still) => {
      if (!still(state.task)) return;
      state.task = {
        ...state.task,
        assignee: ferret,
        history: [...state.task.history, { seq: 9, at: at(30), type: 'assigned', from: null, to: ferret }],
      } as unknown as Task;
    },
    tasks: async () => [state.task],
    working: async () => new Set(['nova']),
    warn: message => void said.push(message),
    ...ports,
  });
  return { begins, state, asked, said, on: () => state.task.assignee };
};

describe('the ferret that owns a task is on it', () => {
  it.each([
    ['its first changed file', [edit(6)]],
    ['a command that changes a file', [shell("sed -i 's/a/b/' src/gate.ts", 6)]],
    ['its commit', [shell('git commit -m "the gate"', 6)]],
    ['a change with no time of its own, in a turn that began after the yes', [edit()]],
  ])('with %s', async (_name, events) => {
    const w = world([opener(5), ...events]);
    await w.begins.look('nova');
    expect(w.on()).toBe('nova');
  });

  it('in the middle of a long turn, on the Board’s clock', async () => {
    const w = world([opener(5), edit(6)]);
    await w.begins.tick();
    expect(w.on()).toBe('nova');
    const idle = world([opener(5), edit(6)], { working: async () => new Set() });
    await idle.begins.tick();
    expect(idle.asked).toEqual([]);
  });

  it('with a change made after the yes, in a turn that began before it', async () => {
    const at0 = { ...opener(5), timestamp: '2026-11-06T08:30:00.000Z' } as TranscriptEvent;
    const before = { ...edit(), timestamp: '2026-11-06T08:40:00.000Z' } as TranscriptEvent;
    const early = world([at0, before]);
    await early.begins.look('nova');
    expect(early.on()).toBeNull();
    const late = world([at0, before, edit(6)]);
    await late.begins.look('nova');
    expect(late.on()).toBe('nova');
  });
});

describe('nothing begins', () => {
  it.each([
    [
      'by reading, also when another ferret in the same folder changed the very file',
      [call('Read', { file_path: '/work/src/gate.ts' }, 6), shell('rg gate src', 6)],
    ],
    ['by words', [{ kind: 'message', role: 'assistant', text: 'I start now', timestamp: at(6) } as TranscriptEvent]],
    ['by a file outside its folder', [call('Edit', { file_path: '/elsewhere/a.ts' }, 6)]],
    ['by handing work on', [shell('fy new --task F1 "do it"', 6)]],
  ])('%s', async (_name, events) => {
    const w = world([opener(5), ...events]);
    await w.begins.look('nova');
    expect(w.on()).toBeNull();
  });

  it.each([
    ['another ferret’s task', ready({ owner: 'wren' })],
    ['a task somebody is on', ready({ assignee: 'wren' })],
    ['a task with no yes', ready({ work: { kind: 'make', stage: 'spec' } })],
    ['a dropped task', ready({ dropped: { reason: 'no' } })],
    ['a task held for the owner', ready({ work: { kind: 'make', stage: 'work', ownerHold: { by: 'rounds' } } })],
  ])('on %s', async (_name, task) => {
    const w = world([opener(5), edit(6)], { task });
    await w.begins.look('nova');
    expect(w.asked).toEqual([]);
    expect(w.on()).toBe(task.assignee);
  });

  it('by a commit that was refused, or that left nothing in its own folder', async () => {
    const commit = shell('git commit -m "the gate"', 6);
    const no = {
      kind: 'tool-result',
      role: 'user',
      result: { callId: 'Bash-6', isError: true, content: 'no task' },
      timestamp: at(6),
    } as unknown as TranscriptEvent;
    const refused = world([opener(5), commit, no]);
    await refused.begins.look('nova');
    expect(refused.on()).toBeNull();
    const elsewhere = world([opener(5), shell('git -C /elsewhere commit -m x', 6)], { changedSince: async () => [] });
    await elsewhere.begins.look('nova');
    expect(elsewhere.on()).toBeNull();
  });

  it('after a person took the ferret off, however new the change; after a ferret or the Board did, it may', async () => {
    const off = (actor: Record<string, unknown>): Task =>
      ready({ history: [{ seq: 1, at: YES, type: 'assigned', from: 'nova', to: null, actor }] });
    const byHand = world([opener(5), edit(6)], { task: off({ kind: 'owner' }) });
    await byHand.begins.look('nova');
    expect(byHand.on()).toBeNull();
    const byBoard = world([opener(5), edit(6)], { task: off({ kind: 'daemon' }) });
    await byBoard.begins.look('nova');
    expect(byBoard.on()).toBe('nova');
  });

  it('while it waits on another task, and with no folder to read', async () => {
    const waits = world([opener(5), edit(6)], { waits: async () => true });
    await waits.begins.look('nova');
    expect(waits.on()).toBeNull();
    const nowhere = world([opener(5), edit(6)], { folder: async () => undefined });
    await nowhere.begins.look('nova');
    expect(nowhere.on()).toBeNull();
  });

  it('a second time, and never against a hand that was there later', async () => {
    const w = world([opener(5), edit(6)]);
    await w.begins.look('nova');
    // It is taken off again: the change of before that moment does not put it back.
    w.state.task = ready({
      history: [
        ...w.state.task.history,
        { seq: 10, at: at(40), type: 'assigned', from: 'nova', to: null, actor: { kind: 'daemon' } },
      ],
    });
    await w.begins.look('nova');
    await w.begins.tick();
    expect(w.on()).toBeNull();
  });

  it('when a hand was faster than the write', async () => {
    const w = world([opener(5), edit(6)], {
      waits: async () => {
        w.state.task = ready({ assignee: 'wren' });
        return false;
      },
    });
    await w.begins.look('nova');
    expect(w.on()).toBe('wren');
  });

  it('when something cannot be read: it says so, and nothing breaks', async () => {
    const broken = async (): Promise<never> => {
      throw new Error('the log is away');
    };
    const w = world([], { onIt: broken, tasks: broken });
    await w.begins.look('nova');
    await w.begins.tick();
    expect(w.said).toHaveLength(2);
    expect(w.said.every(line => line.includes('the log is away'))).toBe(true);
  });
});

it('knows when a task last moved, and which one may begin', () => {
  expect(settledAt(ready())).toBe(YES);
  expect(settledAt(ready({ history: [] }))).toBe('2026-11-06T08:00:00.000Z');
  expect(mayBegin(ready(), 'nova')).toBe(true);
  expect(mayBegin(ready(), 'wren')).toBe(false);
});
