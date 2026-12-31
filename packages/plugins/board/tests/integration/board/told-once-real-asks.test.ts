/**
 * THE RESULT OF A JOB IS TOLD ONCE, over the real Asks (a real `asks.sqlite`, the real topics). Asks files an item under the ferret that raised it and never under
 * the tasks it names, so only the real one can say whether the Board finds the item the owner reads the result on.
 *
 * An item TELLS the result when its links name the task, it is of the ferret of the task or of one above it, it was written late
 * enough (one of its own ferret: since the work began; one above: since its first pull request, else since the last done of the ferret that did it, else since the finish), and he can read it
 * there: it is open, or it was a Got it. A task that is only mentioned in the words, or an item of any other ferret, tells nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import type { Task, TaskId } from '../../../contract/index.ts';
import { type ResultNeeds, resultWiring } from '../../../daemon/job-result-wiring.ts';
import { roadRig } from '../../support/road.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const GOT_IT = { type: 'got-it' };
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'keep', label: 'Keep it' },
    { id: 'drop', label: 'Take it out' },
  ],
  recommended: 'keep',
  why: 'it reads better',
};

let rig: AsksRig;
let topics: TopicsService;
let now = T(0);
beforeAll(async () => {
  rig = await asksRig({ now: () => now });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => now },
    publish: { changed: () => {} },
    activity: () => 'unavailable',
  });
});
afterAll(async () => await rig.dispose());

const near = { near: false };
/** An item `by` raises at minute `at`, with these tasks in its links. */
const raised = async (
  by: string,
  at: number,
  tasks: readonly string[],
  over: { action?: unknown; premise?: string } = {},
): Promise<string> => {
  now = T(at);
  const meta = () => ({ requestId: crypto.randomUUID(), by });
  const title = `The garden list of ${by}`;
  const topic = await topics.createTopic(
    'asks',
    { topic: { title, premise: title, tabs: [] } } as never,
    meta(),
    undefined,
    near,
  );
  const agenda = {
    ...{ title, topic: topic.id, premise: over.premise ?? 'It is built.', context: '', whereWeAre: 'It is there.' },
    rounds: [{ action: over.action ?? GOT_IT, after: 'I go on.' }],
    links: { tasks, artifacts: [] },
  };
  return (await topics.createAgenda('asks', { agenda, urgency: 1 } as never, meta(), undefined, undefined, near)).id;
};

/** `by` writes the item anew at minute `at`, with these tasks in its links. */
const rewritten = async (
  by: string,
  at: number,
  item: string,
  tasks: readonly string[],
  whereWeAre = 'The typing mistake is out.',
): Promise<void> => {
  now = T(at);
  const read = await topics.readAgenda(item as never, { existing: false });
  if (read === undefined) throw new Error(`${item} is not there`);
  const agenda = { ...read.agenda, whereWeAre, links: { ...read.agenda.links, tasks } };
  const put = await topics.replaceAgenda('asks', item as never, { etag: read.etag, agenda } as never, {
    ...{ requestId: crypto.randomUUID(), by },
  });
  expect(put.changed).toBe(true);
};

const staged = (to: string, minute: number) =>
  ({
    ...{ type: 'staged', from: null, to, reason: null, lane: null, at: T(minute), seq: minute },
    actor: { kind: 'ferret', name: 'Nova', ferret: 'nova' },
  }) as never;

const TRIAGED = { type: 'triaged', at: T(0), seq: 0, actor: { kind: 'ferret', name: 'Nova', ferret: 'nova' } } as never;

const LINKED = {
  ...{ type: 'linked', field: 'pr', value: 'https://github.com/o/r/pull/1', at: T(7), seq: 7 },
  actor: { kind: 'daemon' },
} as never;

/** The owner's own small task, at work since minute 5 and built at minute 9; `unread` since that minute; `pull`: with a pull request since minute 7. */
const built = (id: string, ferret: string, owner: string, unread?: number, pull = false): Task =>
  ({
    ...workTask(
      { stage: 'built', triage: triage({ size: 'tiny' }) },
      {
        ...{ id, title: 'Fix the typing mistake', owner, assignee: ferret, parent: null },
        ...{
          askedBy: 'person',
          createdAt: T(0),
          history: [TRIAGED, staged('work', 5), ...(pull ? [LINKED] : []), staged('built', 9)] as never,
        },
      },
    ),
    ...(unread === undefined
      ? {}
      : {
          worldBlocks: [
            {
              ...{ kind: 'unread-result', on: null, freedBy: 'by-hand', since: T(unread) },
              note: 'Nova finished it, and no ferret told you the result.',
            },
          ],
        }),
  }) as unknown as Task;

/** One look of the Board at minute 30, over the real Asks: whom it told, what it put on the task, and what it took from it. */
const looked = async (task: Task, above: readonly string[]) => {
  now = T(30);
  const ferret = task.assignee ?? task.owner;
  const everybody = [ferret, ...above];
  const road = roadRig({
    now: Date.parse(now),
    hears: new Set(everybody),
    above: { [ferret]: above },
    names: {},
    warned: [],
  });
  const left: string[] = [];
  const over: string[] = [];
  const warned: string[] = [];
  const find = new Proxy(rig.service().view('board'), {
    get: (target, name) => {
      if (name === 'readAgenda') return (item: never) => topics.readAgenda(item, { existing: false });
      const member = Reflect.get(target, name) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  }) as AsksApiV2;
  const isUnread = (task.worldBlocks ?? []).length > 0;
  const wiring = resultWiring({
    store: { get: async () => task, workAt: async () => [] },
    now: () => Date.parse(T(30)),
    standing: async () => ({ kind: 'none' }),
    ferrets: { get: async (id: string) => ({ name: id, state: 'idle' }) },
    tail: async () => [],
    find,
    asks: { state: async () => 'none' },
    door: road.door(),
    above: async () => above,
    unread: {
      tasks: async () => (isUnread ? [task.id] : []),
      put: async (id: TaskId) => void left.push(id),
      end: async (_id: TaskId, why: string) => void over.push(why),
      over: async () => undefined,
    },
    warn: (message: string) => void warned.push(message),
  } as unknown as ResultNeeds);
  if (!isUnread) wiring.moved(task.id);
  await wiring.tidy();
  expect(warned).toEqual([]);
  return { told: road.sent.map(each => each.to), left, over };
};

const NOTHING = { told: [], left: [], over: [] };

/** The same task, finished at minute 20, with more in its story: a done of a ferret, or a move. */
const story = (task: Task, ...events: readonly never[]): Task =>
  ({ ...task, history: [TRIAGED, staged('work', 5), ...events, staged('built', 20)] }) as unknown as Task;
const saidDone = (ferret: string, minute: number) =>
  ({
    ...{ type: 'note', text: 'done: the word is right', at: T(minute), seq: minute },
    actor: { kind: 'ferret', name: ferret, ferret },
  }) as never;

describe('a helper is done and the item is one above it’s', () => {
  test('its lead’s item that names the task tells it: nobody is told, and nothing stands on the task', async () => {
    await raised('lead-a', 12, ['F11']);
    expect(await looked(built('F11', 'helper-a', 'lead-a'), ['lead-a'])).toEqual(NOTHING);
  });

  test('so does one of a lead further above, with other tasks on the same item and a question on it', async () => {
    await raised('top-b', 12, ['F19', 'F12'], { action: CHOICE });
    expect(await looked(built('F12', 'helper-b', 'lead-b'), ['lead-b', 'top-b'])).toEqual(NOTHING);
  });

  test('so does an item its lead made before the task was there and wrote the result into later', async () => {
    const item = await raised('lead-g', 0, []);
    await rewritten('lead-g', 12, item, ['F17']);
    const task = { ...built('F17', 'helper-g', 'lead-g'), createdAt: T(4) } as Task;
    expect(await looked(task, ['lead-g'])).toEqual(NOTHING);
  });

  test('so does the one item its lead writes everything into, after more writes than a page of them holds', async () => {
    const item = await raised('lead-m', 1, ['F27']);
    for (let time = 1; time <= 51; time += 1) await rewritten('lead-m', 6, item, ['F27'], `Step ${String(time)}.`);
    const waits = built('F27', 'helper-m', 'lead-m', 15);
    expect((await looked(waits, ['lead-m'])).over).toEqual([]);
    await rewritten('lead-m', 12, item, ['F27']);
    expect(await looked(built('F27', 'helper-m', 'lead-m'), ['lead-m'])).toEqual(NOTHING);
    expect((await looked(waits, ['lead-m'])).over).toEqual(['an item tells the owner']);
  });

  test('what its lead wrote while the work went on is not the result; once it writes the result there, nobody is told again and it leaves the task', async () => {
    const item = await raised('lead-i', 6, ['F20', 'F21', 'F22'], { premise: 'I have begun these three.' });
    expect(await looked(built('F20', 'helper-i', 'lead-i'), ['lead-i'])).toEqual({ ...NOTHING, told: ['helper-i'] });
    expect((await looked(built('F20', 'helper-i', 'lead-i', 15), ['lead-i'])).over).toEqual([]);
    // Written between the finish and the hour it was put on the task.
    await rewritten('lead-i', 14, item, ['F20', 'F21', 'F22']);
    expect(await looked(built('F20', 'helper-i', 'lead-i'), ['lead-i'])).toEqual(NOTHING);
    expect((await looked(built('F20', 'helper-i', 'lead-i', 15), ['lead-i'])).over).toEqual([
      'an item tells the owner',
    ]);
  });

  test('what its lead wrote once there was a pull request tells it, though the task was finished later by the merge; what it wrote before does not', async () => {
    const item = await raised('lead-l', 6, ['F25', 'F26']);
    const waits = built('F25', 'helper-l', 'lead-l', 15, true);
    expect(await looked(built('F25', 'helper-l', 'lead-l', undefined, true), ['lead-l'])).toEqual({
      ...NOTHING,
      told: ['helper-l'],
    });
    expect((await looked(waits, ['lead-l'])).over).toEqual([]);
    await rewritten('lead-l', 8, item, ['F25', 'F26']);
    expect(await looked(built('F25', 'helper-l', 'lead-l', undefined, true), ['lead-l'])).toEqual(NOTHING);
    expect((await looked(waits, ['lead-l'])).over).toEqual(['an item tells the owner']);
  });

  test('an item of another ferret, one that only mentions the task in its words, and one from before the work tell nothing', async () => {
    await raised('stranger-c', 12, ['F13']);
    await raised('lead-c', 12, ['F19'], { premise: 'It is built, as &F13 will be.' });
    await rewritten('lead-c', 4, await raised('lead-c', 3, ['F13']), ['F13', 'F19']);
    expect(await looked(built('F13', 'helper-c', 'lead-c'), ['lead-c'])).toEqual({ ...NOTHING, told: ['helper-c'] });
  });
});

describe('a helper is done with no pull request, and its lead shows it before it moves the task', () => {
  const [HELPER, LEAD] = ['helper-n', 'lead-n'];
  let made = 40;
  /** One Got it of the lead at this minute, about a task of its own; then one look at that task and at the same one with the result on it. */
  const orders: readonly (readonly [string, number, readonly never[], boolean])[] = [
    ['at the beginning of the work: its lead is told', 6, [saidDone(HELPER, 12)], false],
    ['after the done and before the move: nobody is told', 13, [saidDone(HELPER, 12)], true],
    ['after the finish: nobody is told', 21, [saidDone(HELPER, 12)], true],
    [
      'about the half, then the helper is sent back and says done again: its lead is told',
      13,
      [saidDone(HELPER, 12), saidDone(HELPER, 17)],
      false,
    ],
    [
      'the same, sent back by a move of the task: its lead is told',
      13,
      [saidDone(HELPER, 12), staged('built', 14), staged('work', 15), saidDone(HELPER, 17)],
      false,
    ],
    ['after the done of a helper of another part: its lead is told', 13, [saidDone('helper-of-a-part', 12)], false],
  ];
  test.each(orders)('written %s', async (_name, minute, events, tells) => {
    made += 1;
    const id = `F${String(made)}`;
    await raised(LEAD, minute, [id]);
    const plain = story(built(id, HELPER, LEAD), ...events);
    expect(await looked(plain, [LEAD])).toEqual(tells ? NOTHING : { ...NOTHING, told: [HELPER] });
    const waits = story(built(id, HELPER, LEAD, 25), ...events);
    expect((await looked(waits, [LEAD])).over).toEqual(tells ? ['an item tells the owner'] : []);
  });
});

describe('the item is the ferret’s own', () => {
  test('it tells the result when it was made since the work began, also as an open question (one of half way counts too: a known gap)', async () => {
    await raised('solo-j', 8, ['F23'], { action: CHOICE });
    expect(await looked(built('F23', 'solo-j', 'solo-j'), [])).toEqual(NOTHING);
  });

  test('one from before the work, and one that names another task, tell nothing', async () => {
    await raised('solo-k', 3, ['F24'], { action: CHOICE });
    await raised('solo-k', 12, ['F19']);
    expect(await looked(built('F24', 'solo-k', 'solo-k'), [])).toEqual({ ...NOTHING, told: ['solo-k'] });
  });
});

describe('a result that already stands on the task', () => {
  test('leaves it with the item its own ferret makes later, also with other tasks on it', async () => {
    await raised('solo-d', 20, ['F14', 'F19'], { action: CHOICE });
    expect((await looked(built('F14', 'solo-d', 'solo-d', 15), [])).over).toEqual(['an item tells the owner']);
  });

  test('leaves it with the item of its lead', async () => {
    await raised('lead-e', 20, ['F15']);
    expect((await looked(built('F15', 'helper-e', 'lead-e', 15), ['lead-e'])).over).toEqual([
      'an item tells the owner',
    ]);
  });

  test('leaves it with an older item of its lead, once the result was written into it, also when the lead closed many since', async () => {
    const item = await raised('lead-h', 1, ['F19']);
    // More than one page of newer ones, all of them over.
    for (let at = 0; at < 51; at += 1)
      await rig.service().close(
        'asks',
        (await raised('lead-h', 2, ['F19'])) as never,
        { reason: 'dismissed' },
        {
          ...{ requestId: crypto.randomUUID(), by: 'host' },
        },
      );
    await rewritten('lead-h', 20, item, ['F19', 'F18']);
    expect((await looked(built('F18', 'helper-h', 'lead-h', 15), ['lead-h'])).over).toEqual([
      'an item tells the owner',
    ]);
  });

  test('stays with an item from before the job was finished, and with one of another ferret', async () => {
    await raised('lead-f', 8, ['F16']);
    await raised('stranger-f', 20, ['F16']);
    expect((await looked(built('F16', 'helper-f', 'lead-f', 15), ['lead-f'])).over).toEqual([]);
  });
});
