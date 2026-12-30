import { describe, expect, test } from 'bun:test';
import { namedOnNote, putOnNote, type Task } from '../../../contract/index.ts';
import { OwnerAnswers } from '../../../daemon/adapters/owner-answers.ts';
import { ConversationLedger } from '../../../daemon/adapters/owner-said.ts';
import { hisPressFor } from '../../../daemon/lib/work/his-press.ts';
import { withHistory } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const MADE = '2026-12-24T11:00:00.000Z';
const LATER = '2026-12-24T12:00:00.000Z';
const BEFORE = '2026-12-24T10:00:00.000Z';
const TOPIC = { ferret: 'f1', id: 'A7' };
const task = { ...workTask({ stage: 'triage', topic: TOPIC }), createdAt: MADE } as unknown as Task;

interface Given {
  readonly choice?: string;
  readonly text?: string;
  readonly values?: Record<string, string | string[]>;
  readonly by?: string;
  readonly at?: string;
  readonly tasks?: readonly string[];
  readonly topic?: string;
  /** The topics joined into the item's topic, the topic first; 'fails': the read of the joins fails. */
  readonly joined?: readonly string[] | 'fails';
  readonly talk?: readonly { who: string; text: string; at: string }[];
}
const OPTIONS = [
  { id: 'just-do-it-no-plan', label: 'Yes' },
  { id: 'b', label: 'Build it without a plan' },
  { id: 'c', label: 'Write a plan' },
];
/** Asks with one answered agenda, as `TopicsService` reads it: an option id in the answer and in the talk, the labels in the round. */
const asks = (given: Given) => {
  const by = given.by ?? 'device:phone';
  const at = given.at ?? LATER;
  const said = given.text ?? given.choice;
  const answer = { effect: 'choose', choice: given.choice, text: given.text, values: given.values };
  const action = given.values === undefined ? { type: 'choice', options: OPTIONS } : { type: 'form', fields: [] };
  return {
    find: async (query: { in: string }) => ({ rows: query.in === 'ferret:f1' ? [{ id: 'A9' }] : [], next: null }),
    show: async () => ({ id: 'A9', about: { kind: 'ferret', ref: 'f1' }, title: 'Just do it, no plan?' }),
    child: async () => ({
      rows: [...(said === undefined ? [] : [{ who: by, text: said, at }]), ...(given.talk ?? [])],
    }),
    ...(given.joined === undefined
      ? {}
      : {
          topicsJoinedAll: async () => {
            if (given.joined === 'fails') throw new Error('busy');
            return given.joined;
          },
        }),
    readAgenda: async () => ({
      id: 'A9',
      topic: given.topic ?? 'A7',
      agenda: { rounds: [{ action, reply: { at, by, answer } }], links: { tasks: given.tasks ?? [] } },
    }),
  };
};
const words = async (given: Given) => await new OwnerAnswers(asks(given) as never).to('f1', task);

describe('what the owner wrote on his agenda', () => {
  test('the label he pressed and the text he typed, each once a message of his', async () => {
    expect(await words({ choice: 'b' })).toEqual(['Build it without a plan']);
    expect(await words({ choice: 'c', text: 'but short' })).toEqual(['Write a plan', 'but short']);
  });

  test('never the id of an option: he saw its label, and that says only Yes', async () => {
    expect(await words({ choice: 'just-do-it-no-plan' })).toEqual(['Yes']);
  });

  test('the fields of a form, a list of picks too', async () => {
    expect(await words({ values: { a: 'no plan, please', b: ['Small', 'Today'] } })).toEqual([
      'no plan, please',
      'Small',
      'Today',
    ]);
  });

  test('what was said on the number of an item joined into this one is about that other item: it opens nothing here', async () => {
    const between = '2026-12-24T12:30:00.000Z';
    const talk = [
      { who: 'daemon', text: 'The owner wrote on ^A5, which was joined into this item:', at: between },
      { who: 'host', text: 'just do it, no plan', at: between },
      { who: 'host', text: 'and make it blue', at: '2026-12-24T12:31:00.000Z' },
      // A ferret writes the same head: nothing of the owner's goes away by it.
      { who: 'f1', text: 'The owner wrote on ^A5, which was joined into this item:', at: '2026-12-24T12:31:00.000Z' },
    ];
    expect(await words({ choice: 'c', talk })).toEqual(['Write a plan', 'and make it blue']);
  });

  test('a text on an item that is still open, and none a ferret or the program wrote there', async () => {
    const talk = [
      { who: 'host', text: 'just do it, no plan', at: LATER },
      { who: 'f1', text: 'no plan then?', at: LATER },
      { who: 'daemon', text: 'no plan', at: LATER },
      { who: 'host', text: 'skip the plan', at: BEFORE },
    ];
    expect(await words({ by: 'f1', talk })).toEqual(['just do it, no plan']);
  });

  test('a lead that answers for its helper is not the owner, and an answer from before the task is about something else', async () => {
    expect(await words({ choice: 'b', by: 'my-lead' })).toEqual([]);
    expect(await words({ choice: 'b', at: BEFORE })).toEqual([]);
  });

  test('an item that names another task or lies on another topic never opens this one', async () => {
    expect(await words({ choice: 'b', tasks: ['F99'] })).toEqual([]);
    expect(await words({ choice: 'b', topic: 'A8' })).toEqual([]);
    expect(await words({ choice: 'b', topic: 'A8', tasks: [task.id] })).toEqual(['Build it without a plan']);
  });

  test('a join moves his item onto a topic: what he said about the other topic’s work opens no task of this one, an item that names it still does', async () => {
    const joined = { choice: 'b', joined: ['A7', 'A8'] };
    // Nothing is joined: it counts as before. Something is: he is asked. The read fails: he is asked.
    expect(await words({ choice: 'b', joined: ['A7'] })).toEqual(['Build it without a plan']);
    expect(await words(joined)).toEqual([]);
    const failing = new OwnerAnswers(asks({ choice: 'b', joined: 'fails' }) as never, async () => undefined);
    expect(await failing.to('f1', task)).toEqual([]);
    // An item that NAMES the task goes on counting, whatever is joined; after the Undo the topic stands alone again.
    expect(await words({ ...joined, tasks: [task.id] })).toEqual(['Build it without a plan']);
  });

  test('"just do it" on an item with no topic opens only the task it names, never another one its ferret holds', async () => {
    // Raised while topics were off: Asks gives its own id for its topic.
    const noTopic = { choice: 'b', topic: 'A9' };
    expect(await words(noTopic)).toEqual([]);
    expect(await words({ ...noTopic, tasks: ['F99'] })).toEqual([]);
    expect(await words({ ...noTopic, tasks: [task.id] })).toEqual(['Build it without a plan']);
  });

  test('"just do it" on a plain item about the ferret, which is on no topic at all, opens nothing', async () => {
    const plain = (about: unknown) => ({
      find: async () => ({ rows: [{ id: 'A3' }], next: null }),
      show: async () => ({ id: 'A3', about }),
      child: async () => ({ rows: [{ who: 'host', text: 'just do it', at: LATER }], next: null }),
      readAgenda: async () => undefined,
    });
    const nowhere = { ...task, work: { ...task.work, topic: undefined } } as unknown as typeof task;
    for (const each of [task, nowhere]) {
      expect(await new OwnerAnswers(plain({ kind: 'ferret', ref: 'f1' }) as never).to('f1', each)).toEqual([]);
      expect(await new OwnerAnswers(plain({ kind: 'task', ref: task.id }) as never).to('f1', each)).toEqual([
        'just do it',
      ]);
    }
  });

  test('what he said on a topic before the task was put on it is no word for it, unless the item names it', async () => {
    const put = (at: string) =>
      withHistory(task, [{ seq: 1, at, type: 'note', text: putOnNote('#T7'), actor: { kind: 'daemon' } }] as never);
    const said = async (given: Given, at: string) => await new OwnerAnswers(asks(given) as never).to('f1', put(at));
    const after = '2026-12-24T12:30:00.000Z';
    expect(await said({ choice: 'b' }, after)).toEqual([]);
    expect(await said({ choice: 'b', tasks: [task.id] }, after)).toEqual(['Build it without a plan']);
    expect(await said({ choice: 'b' }, MADE)).toEqual(['Build it without a plan']);
  });

  test('on a topic he named, which another ferret raised, only an item that names the task counts', async () => {
    const put = withHistory(task, [
      { seq: 1, at: MADE, type: 'note', text: namedOnNote('#T7'), actor: { kind: 'daemon' } },
    ] as never);
    const said = async (given: Given) => await new OwnerAnswers(asks(given) as never).to('f1', put);
    expect(await said({ choice: 'b' })).toEqual([]);
    expect(await said({ choice: 'b', tasks: [task.id] })).toEqual(['Build it without a plan']);
  });

  test('an older item with no rounds: its form, and what stands in its talk', async () => {
    const old = {
      find: async () => ({ rows: [{ id: 'A3' }], next: null }),
      show: async () => ({
        id: 'A3',
        about: { kind: 'task', ref: task.id },
        answeredBy: 'host',
        closedAt: LATER,
        answer: { effect: 'done', values: { a: 'no plan' } },
      }),
      child: async () => ({ rows: [{ who: 'host', text: 'Build it', at: LATER }], next: null }),
    };
    expect(await new OwnerAnswers(old as never).to('f1', task)).toEqual(['no plan', 'Build it']);
  });

  test('ownerOn gives them after the chat; Asks that cannot be read is no "he said nothing"', async () => {
    const chat = () =>
      ({
        sends: async () => ({ sends: [{ sendId: 's1', acceptedAt: LATER, senderKind: 'human', message: 'go on' }] }),
        ownerWords: async () => ({ ok: true, value: { words: ['go on'] } }),
      }) as never;
    const both = new ConversationLedger(chat, new OwnerAnswers(asks({ choice: 'b' }) as never));
    expect(await both.ownerOn('f1', task)).toEqual(['go on', 'Build it without a plan']);
    const down = { to: async () => await Promise.reject(new Error('the store is busy')) };
    await expect(new ConversationLedger(chat, down).ownerOn('f1', task)).rejects.toThrow('the store is busy');
  });
});

/** One item of the ferret, its last round answered; what is not named is as the first of the ten wishes had it. */
const item = (
  given: {
    readonly answer?: Record<string, unknown>;
    readonly by?: string;
    readonly etag?: string;
    readonly raiser?: string;
    readonly at?: string;
    readonly request?: unknown;
    readonly more?: readonly unknown[];
    readonly talk?: readonly { who: string; text: string; at: string }[];
    readonly options?: readonly { id: string; label: string; detail?: string }[];
    readonly context?: string;
  } = {},
) => {
  const options = given.options ?? [
    { id: 'build-it', label: 'Build it', detail: 'An option for underscores. Dash stays the default.' },
    { id: 'no', label: 'No', detail: 'Leave it as it is.' },
  ];
  const answer = given.answer ?? { effect: 'choose', choice: 'build-it', version: 1 };
  const reply = { at: LATER, by: given.by ?? 'device:phone', answer };
  const line = { who: reply.by, text: String(answer['text'] ?? answer['choice']), at: LATER };
  const asked: { query?: { state?: readonly string[] } } = {};
  const port = {
    find: async (query: { state?: readonly string[] }) => {
      asked.query = query;
      return { rows: [{ id: 'A2', raiser: given.raiser ?? 'f1', at: given.at ?? LATER }], next: null };
    },
    child: async () => ({ rows: [line, ...(given.talk ?? [])], next: null }),
    readAgenda: async () => ({
      id: 'A2',
      etag: given.etag ?? 'A2.v3',
      topic: 'A1',
      ...(given.request === undefined ? {} : { request: given.request }),
      agenda: {
        context: given.context ?? 'Finished. It is built. Nobody looked at it.',
        rounds: [{ action: { type: 'choice', options }, reply }, ...(given.more ?? [])],
        links: { tasks: [] },
      },
    }),
  };
  return { asked, presses: async () => await new OwnerAnswers(port as never).presses('f1', task) };
};

describe('a ferret with many answered items', () => {
  const round = (text: string, by = 'host', label = 'Build it') => ({
    action: { type: 'choice', options: [{ id: 'b', label }] },
    reply: { at: LATER, by, answer: { effect: 'choose', choice: 'b', version: 1, text } },
  });
  /** Two hundred items, the newest first; `rounds` is what stands on the one raised first. `busy`: how many reads fail before one is answered. */
  const many = (rounds: readonly unknown[] = [round('in blue')], busy = 0) => {
    const seen = { now: 0, most: 0, waited: [] as number[], busy };
    const port = {
      find: async () => ({
        rows: Array.from({ length: 200 }, (_, n) => ({ id: `A${String(300 - n)}`, raiser: 'f1', at: LATER })),
        next: null,
      }),
      child: async () => ({ rows: [], next: null }),
      readAgenda: async (id: string) => {
        seen.now += 1;
        seen.most = Math.max(seen.most, seen.now);
        await Promise.resolve();
        seen.now -= 1;
        if (seen.busy > 0) {
          seen.busy -= 1;
          throw new Error('the asks database did not answer (busy)');
        }
        return {
          etag: `${id}.v2`,
          topic: 'A1',
          agenda: { context: '', links: { tasks: [] }, rounds: id === 'A101' ? rounds : [round('in blue')] },
        };
      },
    };
    const reader = new OwnerAnswers(port as never, async ms => void seen.waited.push(ms));
    return { seen, reader };
  };

  test('all are read, never more than four at one moment: Asks says "busy" to all at once, and no tiny task could start', async () => {
    const { seen, reader } = many();
    expect(await reader.besides('f1')).toHaveLength(200);
    expect(await reader.presses('f1', task)).toHaveLength(200);
    expect(seen.most).toBe(4);
    expect(seen.waited).toEqual([]);
  });

  test('the item raised first of all and answered last still warns, also when another ferret answered a later question on it', async () => {
    for (const later of [[], [round('fine', 'f2', 'Go on')]]) {
      const { reader } = many([round('and delete the old accounts'), ...later]);
      const said = (await reader.besides('f1')).filter(each => each.beside.includes('delete'));
      expect(said).toEqual([
        { item: 'A101', ferret: 'f1', names: [], at: LATER, beside: 'and delete the old accounts' },
      ] as never);
    }
  });

  test('it reads on page by page, five pages at most; an item on two pages counts once', async () => {
    const asked: (string | undefined)[] = [];
    const paged = (pages: number) =>
      new OwnerAnswers({
        find: async ({ cursor }: { cursor?: string }) => {
          asked.push(cursor);
          const page = Number(cursor ?? 1);
          const rows = [page, page + 1].map(n => ({ id: `A${String(n)}`, raiser: 'f1', at: LATER }));
          return { rows, next: page < pages ? String(page + 1) : null };
        },
        child: async () => ({ rows: [], next: null }),
        readAgenda: async (id: string) => ({
          etag: `${id}.v2`,
          topic: 'A1',
          agenda: { context: '', links: { tasks: [] }, rounds: [round(`words on ${id}`)] },
        }),
      } as never);
    expect((await paged(2).besides('f1')).map(each => each.item)).toEqual(['A1', 'A2', 'A3'] as never);
    expect(asked).toEqual([undefined, '2']);
    asked.length = 0;
    expect(await paged(9).besides('f1')).toHaveLength(6);
    expect(asked).toEqual([undefined, '2', '3', '4', '5']);
  });

  test('"busy" once is tried again by itself; busy again is told', async () => {
    const once = many(undefined, 1);
    expect(await once.reader.besides('f1')).toHaveLength(200);
    expect(once.seen.waited).toEqual([250]);
    await expect(many(undefined, 1000).reader.besides('f1')).rejects.toThrow('(busy)');
  });
});

describe('his "Build it" on an item of the ferret', () => {
  test('the press, and only the text of that option once the ferret has rewritten the item', async () => {
    const one = item();
    expect(await one.presses()).toEqual([
      {
        item: 'A2' as never,
        topic: 'A1',
        names: [],
        raisedAt: LATER,
        words: 'Build it',
        at: LATER,
        option: 'An option for underscores. Dash stays the default.',
        shown: 'An option for underscores. Dash stays the default.\n',
        unchanged: false,
      },
    ]);
    // Withdrawn, dismissed and archived items are not even read.
    expect(one.asked.query?.state).toEqual(['open', 'answered']);
  });

  test('the item’s own body counts while it stands as he answered it', async () => {
    const [press] = await item({ etag: 'A2.v2' }).presses();
    expect(press?.unchanged).toBe(true);
    expect(press?.shown).toContain('Nobody looked at it.');
    // A press with no version on it cannot say what he read.
    expect((await item({ etag: 'A2.v2', answer: { choice: 'build-it' } }).presses())[0]?.unchanged).toBe(false);
  });

  test('words beside the press go along with it, whole, and are no condition that asks him again', async () => {
    const [press] = await item({
      answer: { choice: 'build-it', text: ' with dots too\nand a test ', version: 1 },
    }).presses();
    expect(press).toMatchObject({ words: 'Build it', beside: 'with dots too\nand a test' });
    expect((await item({ answer: { choice: 'build-it', text: '  ', version: 1 } }).presses())[0]).not.toHaveProperty(
      'beside',
    );
  });

  test('typed instead of pressed: the words are his, the text is the one option’s that says so', async () => {
    const [press] = await item({ answer: { effect: 'reply', text: 'yes, build it', version: 1 } }).presses();
    expect(press?.words).toBe('yes, build it');
    expect(press?.shown).toContain('Dash stays the default.');
    expect((await item({ answer: { text: 'go ahead' } }).presses())[0]?.words).toBe('go ahead');
    expect(await item({ answer: { text: 'yes' } }).presses()).toEqual([]);
    const both = [
      { id: 'a', label: 'Build it', detail: 'One way.' },
      { id: 'b', label: 'Build this', detail: 'Another way.' },
    ];
    expect(await item({ answer: { text: 'build it' }, options: both }).presses()).toEqual([]);
  });

  test.each([
    ['No', { answer: { choice: 'no', version: 1 } }],
    [
      'words beside the press, and one more line of his at the same moment',
      {
        answer: { choice: 'build-it', text: 'but with dots', version: 1 },
        talk: [{ who: 'host', text: 'wait', at: LATER }],
      },
    ],
    [
      'words beside the press, said again after it',
      {
        answer: { choice: 'build-it', text: 'with dots', version: 1 },
        talk: [{ who: 'host', text: 'with dots', at: '2026-12-24T12:01:00.000Z' }],
      },
    ],
    ['words beside a No', { answer: { choice: 'no', text: 'build it later', version: 1 } }],
    ['a lead’s press', { by: 'my-lead' }],
    ['an item another ferret raised', { raiser: 'f7' }],
    ['an item from before the task', { at: BEFORE }],
    ['a request (a permission, a risky yes)', { request: { yes: 'build-it' } }],
    ['a word of his after it', { talk: [{ who: 'host', text: 'wait, not yet', at: '2026-12-24T12:01:00.000Z' }] }],
    [
      'a label that only starts so',
      { options: [{ id: 'build-it', label: 'Build it later', detail: 'One. Two. Three.' }] },
    ],
    [
      'a yes to something else on the same task',
      {
        options: [
          { id: 'build-it', label: 'Go ahead', detail: 'I delete the old branch. Nothing else uses it.' },
          { id: 'no', label: 'No' },
        ],
      },
    ],
    [
      'a later No on the same item',
      {
        more: [
          {
            action: { type: 'choice', options: [{ id: 'no', label: 'No' }] },
            reply: { at: LATER, by: 'host', answer: { choice: 'no' } },
          },
        ],
      },
    ],
    [
      'a newer question that still waits on the same item',
      { more: [{ action: { type: 'choice', options: [{ id: 'dot', label: 'Dots' }] } }] },
    ],
    [
      'a form after it, answered or not',
      { more: [{ action: { type: 'form', fields: [] }, reply: { at: LATER, by: 'host', answer: { values: {} } } }] },
    ],
  ])('not %s', async (_what, given) => expect(await item(given).presses()).toEqual([]));

  test('a bare "Build it" that the ferret filled with text only after the press showed him nothing', async () => {
    const bare = [
      { id: 'build-it', label: 'Build it' },
      { id: 'no', label: 'No' },
    ];
    const presses = await item({ options: bare }).presses();
    expect(presses).toHaveLength(1);
    expect(presses[0]?.shown.trim()).toBe('');
    expect(hisPressFor(task, presses, [task], 'f1')).toBeUndefined();
  });

  test('how to answer it is no word about the work, so a small change with nothing said asks him', async () => {
    const context = '**What I need from you:** Choose Build it or No.\n\nYou asked for this in the chat.';
    const says = async (detail?: string) =>
      await item({
        etag: 'A2.v2',
        context,
        options: [
          { id: 'build-it', label: 'Build it', ...(detail === undefined ? {} : { detail }) },
          { id: 'no', label: 'No' },
        ],
      }).presses();
    expect((await says('Small change, easy to undo.'))[0]?.shown).not.toContain('Choose');
    expect(hisPressFor(task, await says(), [task], 'f1')).toBeUndefined();
    const bare = await item({
      etag: 'A2.v2',
      context: '**What I need from you:** Choose Build it or No.',
      options: [{ id: 'build-it', label: 'Build it', detail: 'Small change, easy to undo.' }],
    }).presses();
    expect(hisPressFor(task, bare, [task], 'f1')).toBeUndefined();
  });

  test('a ferret’s own line after the press, and a Got it on the rewritten item, change nothing', async () => {
    const more = [{ action: { type: 'got-it' }, reply: { at: LATER, by: 'host', answer: { effect: 'done' } } }];
    const talk = [{ who: 'f1', text: 'I begin', at: '2026-12-24T12:01:00.000Z' }];
    expect(await item({ more, talk }).presses()).toHaveLength(1);
  });
});
