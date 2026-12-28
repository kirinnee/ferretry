import { describe, expect, test } from 'bun:test';
import type { Task, TaskCreateRequest, WorkMoveResponse, WorkTriageRequest } from '../../../contract/index.ts';
import type { Sent } from '../../../daemon/lib/ask-first/owner-messages.ts';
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
  const tasks = new NewTriagedTask({
    create: async (request, _caller, requestId) => {
      created.push([request, requestId]);
      return { card: boardTask({ id: 'F7', ask: request.ask, title: request.title }) } as never;
    },
    triage: async (id, request, _caller, requestId) => {
      triaged.push([id, request, requestId]);
      return { card: { id } } as unknown as WorkMoveResponse;
    },
    open: async () => [],
    sent: async () => said,
    written: async () => said.filter(each => each.byOwner).map(each => each.text),
    ...over,
  });
  return { tasks, created, triaged };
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
