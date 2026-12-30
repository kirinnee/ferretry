import { describe, expect, test } from 'bun:test';
import type { Task, TaskCreateRequest, WorkMoveResponse, WorkTriageRequest } from '../../../contract/index.ts';
import type { Sent } from '../../../daemon/lib/ask-first/owner-messages.ts';
import { alikeTasks, alikeTasksRefusal, type OpenTask } from '../../../daemon/lib/ask-first/alike-tasks.ts';
import { type NewTaskPorts, NewTriagedTask } from '../../../daemon/lib/ask-first/new-task.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask } from '../board/support.ts';
import { triage } from '../work/fixtures.ts';

const at = (minute: number): string => `2026-12-28T10:${String(minute).padStart(2, '0')}:00.000Z`;
const WISH = 'Please add a search box to the list of birds.';
const F1 = { kind: 'ferret', ferret: 'f1' } as const;
const ASKED = { triage: triage(), title: 'Bird Search' } as const;

const world = (
  over: Partial<NewTaskPorts> = {},
  said: readonly Sent[] = [{ text: WISH, at: at(1), byOwner: true }],
) => {
  const created: Array<readonly [TaskCreateRequest, string | undefined]> = [];
  const triaged: Array<readonly [string, WorkTriageRequest, string | undefined]> = [];
  const noted: Array<readonly [string, string, string | undefined]> = [];
  const tasks = new NewTriagedTask({
    create: async (request, _caller, requestId, first) => {
      await first?.();
      created.push([request, requestId]);
      return { card: boardTask({ id: 'F7', ask: request.ask, title: request.title }) } as never;
    },
    triage: async (id, request, _caller, requestId) => {
      triaged.push([id, request, requestId]);
      return { card: { id } } as unknown as WorkMoveResponse;
    },
    open: async () => [],
    near: async () => [],
    note: async (id, text, _caller, requestId) => void noted.push([id, text, requestId]),
    sent: async () => said,
    written: async () => said.filter(each => each.byOwner).map(each => each.text),
    ...over,
  });
  return { tasks, created, triaged, noted };
};

describe('a wish becomes a task and is triaged in one step', () => {
  test('the task holds the owner’s own words, named as the owner’s, and the triage carries the rest', async () => {
    const { tasks, created, triaged } = world();
    await tasks.make({ ...ASKED, topic: 'T3' as never }, F1, 'r1');
    expect(created).toHaveLength(1);
    expect(created[0]?.[0]).toMatchObject({
      title: 'Bird Search',
      ask: { text: WISH, source: 'owner (message)' },
      parent: null,
    });
    expect(triaged).toEqual([['F7', { triage: triage(), title: 'Bird Search', topic: 'T3' as never }, 'r1:triage']]);
    expect(created[0]?.[1]).toBe('r1:new');
  });

  test('a yes that came after the wish is not the wish; a task with no title is named from the words', async () => {
    const { tasks, created } = world({}, [
      { text: WISH, at: at(1), byOwner: true },
      { text: 'yes, go on', at: at(2), byOwner: true },
      { text: 'build a rocket', at: at(3), byOwner: false },
    ]);
    await tasks.make({ triage: triage() }, F1);
    expect(created[0]?.[0].ask.text).toBe(WISH);
    expect(created[0]?.[0].title).not.toBe('');
  });

  test('the ferret may name another wish of the owner’s, and never words of its own', async () => {
    const { tasks, created } = world({
      written: async () => ['Fix the door. And paint the fence green, please.', WISH],
    });
    await tasks.make({ ...ASKED, ask: 'paint the fence green' }, F1);
    expect(created[0]?.[0].ask).toEqual({ text: 'paint the fence green', source: 'owner (message)' });
    await expect(tasks.make({ ...ASKED, ask: 'rewrite the whole program' }, F1)).rejects.toThrow(
      'no message the owner wrote',
    );
    expect(created).toHaveLength(1);
  });

  test('with nothing but "commit it" ever said, that is the ask, and it is the owner’s', async () => {
    const { tasks, created } = world({}, [{ text: 'commit it', at: at(1), byOwner: true }]);
    await tasks.make(ASKED, F1);
    expect(created[0]?.[0].ask).toEqual({ text: 'commit it', source: 'owner (message)' });
  });

  test('a ferret nobody wrote to makes a task that says its words are its own; with no words at all it is asked for them', async () => {
    const { tasks, created } = world({}, []);
    await tasks.make({ ...ASKED, ask: 'look at the nightly numbers' }, F1);
    await tasks.make(ASKED, F1);
    expect(created.map(([request]) => request.ask)).toEqual([
      { text: 'look at the nightly numbers', source: 'session:f1' },
      { text: 'Bird Search', source: 'session:f1' },
    ]);
    await expect(tasks.make({ triage: triage() }, F1)).rejects.toThrow('--ask');
  });

  test('a task that waits with the same words is triaged and no second one is made; another ferret’s, a triaged one and other words do not count', async () => {
    const waiting = boardTask({ id: 'F4', owner: 'f1', ask: { text: WISH, source: 'owner (first message)' } });
    const again = world({ open: async () => [waiting] });
    await again.tasks.make(ASKED, F1);
    expect([again.created.length, again.triaged[0]?.[0]]).toEqual([0, 'F4']);
    const others: Task[] = [
      { ...waiting, owner: 'f2' },
      { ...waiting, work: { kind: 'make', stage: 'work', triage: triage() } },
      { ...waiting, ask: { text: 'something else entirely', source: 'owner' } },
    ];
    const fresh = world({ open: async () => others });
    await fresh.tasks.make(ASKED, F1);
    expect(fresh.created).toHaveLength(1);
  });

  test('a triage that is refused says that the task is made and how to go on; any other failure is passed on as it is', async () => {
    const refused = world({
      triage: async () => {
        throw new BoardError('invalid', 'a tiny task has a clear goal');
      },
    });
    await expect(refused.tasks.make(ASKED, F1)).rejects.toThrow(
      '&F7 is made, but not triaged yet: a tiny task has a clear goal (go on with `fy task triage F7 …`)',
    );
    const broken = world({
      triage: async () => {
        throw new TypeError('no');
      },
    });
    await expect(broken.tasks.make(ASKED, F1)).rejects.toThrow(TypeError);
  });

  test('is a ferret’s: a person has no message to take the words from', async () => {
    await expect(world().tasks.make(ASKED, { kind: 'owner' })).rejects.toThrow('name the ferret with --session');
  });
});

describe('a wish that looks like an open task', () => {
  const near = (id: string, over: Partial<OpenTask> = {}): OpenTask => ({
    id,
    title: 'Search For Birds',
    ask: 'A box to search the birds.',
    owner: 'f2',
    assignee: null,
    ...over,
  });

  test('nothing is made; the task is named with its first line and the one way on, and with the reason the same command goes through', async () => {
    const asked: unknown[] = [];
    const { tasks, created, triaged, noted } = world({
      near: async (ferret, made) => {
        asked.push([ferret, made]);
        return [near('F3')];
      },
    });
    await expect(tasks.make(ASKED, F1, 'r1')).rejects.toThrow(
      [
        'Nothing was made yet: this looks like a task that is there already.',
        "1. &F3 «Search For Birds» (f2's, open): A box to search the birds.",
        '   it is theirs, tell them: fy send f2 "…"',
        'If yours is another thing: the same command again with --another "<why it is another>".',
      ].join('\n'),
    );
    expect(asked).toEqual([['f1', { title: 'Bird Search', ask: WISH }]]);
    expect([created.length, triaged.length, noted.length]).toEqual([0, 0, 0]);

    await tasks.make({ ...ASKED, another: 'that one is for the birds of the app' }, F1, 'r2');
    expect(asked).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(noted).toEqual([['F7', 'Why this is a new task: that one is for the birds of the app', 'r2:another']]);
    // The reason is the story's, never the triage's.
    expect(triaged[0]?.[1]).toEqual({ triage: triage(), title: 'Bird Search' });
  });

  test('its own open task is one too, though the search does not know it yet: it is named first, with the command that adds to it', async () => {
    const mine = boardTask({
      id: 'F4',
      owner: 'f1',
      title: 'Search Box Birds',
      ask: { text: 'a search box for the birds', source: 'owner (message)' },
      work: { kind: 'make', stage: 'work', triage: triage() },
    });
    const { tasks } = world({
      open: async () => [mine],
      near: async () => [near('F3'), near('F9', { title: 'Owls' })],
    });
    const said = await tasks.make(ASKED, F1).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(said).toContain('1. &F4 «Search Box Birds» (yours, open): a search box for the birds');
    expect(said).toContain('put it there: fy task clarify F4 "<the new words>" --source "the owner\'s message"');
    expect(said).toContain('2. &F3');
    expect(said).not.toContain('F9');
  });

  test('a part of another task, and one about something else, hold nothing back', async () => {
    const part = boardTask({
      id: 'F5',
      owner: 'f1',
      title: 'Bird Search',
      parent: { machineId: 'm', id: 'F2' } as never,
      work: { kind: 'make', stage: 'work', triage: triage() },
    });
    const { tasks, created } = world({ open: async () => [part], near: async () => [near('F9', { title: 'Owls' })] });
    await tasks.make(ASKED, F1);
    expect(created).toHaveLength(1);
  });

  test('a task that waits with the same words is triaged with a reason too, and gets no line of it', async () => {
    const waiting = boardTask({ id: 'F4', owner: 'f1', ask: { text: WISH, source: 'owner (first message)' } });
    const { tasks, triaged, noted } = world({ open: async () => [waiting] });
    await tasks.make({ ...ASKED, another: 'new' }, F1);
    expect([triaged[0]?.[0], noted.length]).toEqual(['F4', 0]);
  });

  test('three are named at most, the best three, and long words are cut', () => {
    const many = ['F1', 'F2', 'F3', 'F4'].map(id => near(id, { ask: 'birds '.repeat(40) }));
    const best = near('F5', { title: 'Bird Search', assignee: 'f1' });
    const found = alikeTasks({ title: 'Bird Search', ask: WISH }, [...many, best, best], 'f1');
    expect(found.map(task => task.id)).toEqual(['F5', 'F1', 'F2']);
    expect(alikeTasksRefusal(found, 'f1').split('\n')[3]?.endsWith('…')).toBe(true);
    expect(alikeTasksRefusal([near('F1', { ask: 'Search For Birds', assignee: 'f3' })], 'f1')).toContain(
      "1. &F1 «Search For Birds» (f3's, open)\n   it is theirs, tell them: fy send f3",
    );
  });
});
