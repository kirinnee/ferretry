import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import { agendaAll } from '../../../cli/lib/all.ts';
import manifest from '../../../manifest.ts';
import { humanItem, resolvedItem, snapshot } from './fixtures.ts';

/** `fy agenda all`: the page a ferret is handed after a compaction (made-up words throughout). */

type AllClient = Parameters<typeof agendaAll>[0];
const ALL_MAX_BYTES = 8 * 1024;
const NOW = Date.parse('2026-12-23T22:00:00.000Z');
const ME = 'ferret-1';

interface Fake {
  readonly topics: { id: string; title: string; from?: string; first?: string; at: string; items: Item[] }[];
  readonly board?: ReturnType<typeof snapshot>;
  readonly calls: string[];
}
interface Item {
  id: string;
  title: string;
  /** 'ferret' = the owner ANSWERED it (the daemon's state is then 'answered', never 'open'); 'snoozed' = put on Later. */
  waiting: 'owner' | 'ferret' | 'snoozed';
  action?: string;
  /** The ferret has dealt with it: an answered item that was closed with a reason. */
  closeReason?: string;
  /** Another ferret's item on this topic. */
  whose?: string;
  /** No ferret made it (the owner's own hand): the list says nothing of whose it is. */
  noFerret?: true;
  answer?: { effect: string; choice?: string; text?: string; values?: Record<string, string | string[]> };
}

/** An open item of the ferret as the item list gives it; `topic` is the topic it stands on (left out when it stands on none). */
interface Own {
  id: string;
  title: string;
  waiting?: 'owner' | 'ferret' | 'snoozed';
  topic?: string;
  /** He answered it and the ferret has not closed it (his words are `said`). */
  answered?: { said: string };
  /** What he wrote on it while it stays open. */
  said?: string;
  request?: boolean;
  /** The topic is another ferret's. */
  onTheirs?: boolean;
}

/** What a topic read gives, as the core route returns it for a ferret's own open topic. */
const topicRead = (topic: Fake['topics'][number]) => ({
  topic: {
    title: topic.title,
    premise: 'a premise',
    context: '',
    tabs: [
      { id: 'status', title: 'Status', type: 'markdown', body: `# Status\n\n${topic.first ?? 'On track.'}\nmore` },
    ],
  },
  agendas: topic.items.map(item => ({
    id: item.id,
    title: item.title,
    // As the daemon says it: an answered item is state 'answered' (waiting on the ferret) with a closing time.
    state: item.waiting === 'ferret' ? 'answered' : 'open',
    waiting: item.waiting,
    action: item.action ?? 'choice',
    urgency: 1,
    at: '2026-12-20T09:00:00.000Z',
    ...(item.waiting === 'ferret' ? { closedAt: '2026-12-23T21:30:00.000Z' } : {}),
    ...(item.closeReason === undefined ? {} : { closeReason: item.closeReason }),
    ...(item.whose === undefined ? {} : { from: item.whose }),
    // The daemon always says whose an item is, but for one that no ferret made.
    ...(item.noFerret === true ? {} : { whose: item.whose ?? ME }),
  })),
  updatedAt: topic.at,
});

function world(
  topics: Fake['topics'],
  board: Fake['board'] = snapshot([], { sessionId: ME }),
  extra: { own?: Own[]; topicsOff?: boolean; agendaMode?: string; standing?: object } = {},
  /** What the owner was asked about this ferret's tasks (`GET /v1/questions?ferret=`); absent: the daemon has no such route. */
  questions?: { id: string; title: string; tasks: string[] }[],
  /** The machine's list of questions was cut at its hundred: the answer says there are more. */
  cut = false,
): { client: AllClient; calls: string[] } {
  const calls: string[] = [];
  const client: AllClient = {
    call: async (route, request) => {
      calls.push(route);
      if (route === 'GET /v1/questions' && questions !== undefined)
        return {
          questions: questions.map(each => ({ id: each.id, title: each.title, tasks: each.tasks })),
          more: cut,
        };
      if (route === 'GET /v1/agendas') {
        if (request?.query?.ferret !== ME) throw new Error(`unexpected ${route}`);
        return {
          ...(extra.agendaMode === undefined ? {} : { agendaMode: extra.agendaMode }),
          ...(extra.standing === undefined ? {} : { standing: extra.standing }),
          ...(extra.topicsOff === true
            ? { topicsOff: true }
            : {
                topics: topics
                  .filter(topic => (topic.from ?? ME) === ME)
                  .map(topic => ({ id: topic.id, ...topicRead(topic) })),
              }),
          agendas: (extra.own ?? []).map(item => ({
            id: item.id,
            title: item.title,
            state: item.answered === undefined ? 'open' : 'answered',
            waiting: item.answered === undefined ? (item.waiting ?? 'owner') : 'ferret',
            at: item.answered === undefined ? '2026-12-20T09:00:00.000Z' : '2026-12-23T21:30:00.000Z',
            ...(item.topic === undefined ? {} : { topic: item.topic }),
            ...(item.request === true ? { request: true } : {}),
            ...(item.onTheirs === true ? { onTheirs: true } : {}),
            ...(item.said === undefined ? {} : { said: item.said }),
          })),
        };
      }
      const answeredOwn =
        route === 'GET /v1/agendas/:id'
          ? extra.own?.find(each => each.id === request?.params?.id && each.answered)
          : undefined;
      if (answeredOwn?.answered !== undefined)
        return {
          agenda: {
            title: answeredOwn.title,
            premise: 'Pick one.',
            rounds: [
              {
                reply: {
                  at: '2026-12-23T21:30:00.000Z',
                  answer: { effect: 'choice', choice: answeredOwn.answered.said },
                },
              },
            ],
          },
        };
      if (route === 'GET /v1/ferrets/:ferretId/agenda') return board;
      if (route === 'GET /v1/agendas/:id') {
        const item = topics.flatMap(topic => topic.items).find(each => each.id === request?.params?.id);
        return {
          agenda: {
            title: item?.title,
            premise: 'Pick one so the build can go on.',
            rounds: [
              {
                action: { type: 'choice' },
                ...(item?.answer === undefined
                  ? {}
                  : { reply: { at: '2026-12-23T21:30:00.000Z', by: 'host', answer: item.answer } }),
              },
            ],
          },
        };
      }
      throw new Error(`unexpected ${route}`);
    },
  };
  return { client, calls };
}

const options = (over: Partial<Parameters<typeof agendaAll>[1]> = {}) => ({
  ferret: ME,
  helper: false,
  nowMs: NOW,
  signal: new AbortController().signal,
  ...over,
});

/** Six topics and nine items (made up); A107 was answered while the ferret was busy. */
const SIX: Fake['topics'] = [
  {
    id: 'A101',
    title: 'Release plan',
    at: '2026-12-23T21:00:00.000Z',
    items: [{ id: 'A110', title: 'Which day?', waiting: 'owner' }],
  },
  {
    id: 'A102',
    title: 'Speed numbers',
    at: '2026-12-23T21:40:00.000Z',
    items: [
      {
        id: 'A107',
        title: 'Keep the cache?',
        waiting: 'ferret',
        answer: { effect: 'choose', choice: 'keep', text: 'but only for a week' },
      },
      { id: 'A111', title: 'Rename it?', waiting: 'owner' },
    ],
  },
  {
    id: 'A103',
    title: 'Docs sweep',
    at: '2026-12-23T19:00:00.000Z',
    items: [
      { id: 'A112', title: 'Cut page 3?', waiting: 'owner' },
      { id: 'A117', title: 'Keep the old index?', waiting: 'owner' },
    ],
  },
  {
    id: 'A104',
    title: 'Server tidy',
    at: '2026-12-23T18:00:00.000Z',
    items: [
      { id: 'A113', title: 'Delete old logs?', waiting: 'owner' },
      { id: 'A114', title: 'Move disk?', waiting: 'owner' },
    ],
  },
  {
    id: 'A105',
    title: 'Colour picks',
    at: '2026-12-23T17:00:00.000Z',
    items: [
      { id: 'A115', title: 'Blue or green?', waiting: 'owner' },
      { id: 'A116', title: 'Dark mode?', waiting: 'owner' },
    ],
  },
  { id: 'A106', title: 'Quiet notes', at: '2026-12-22T10:00:00.000Z', items: [] },
];

describe('fy agenda all', () => {
  test('names the item answered while the ferret was busy, and every topic and item, with first lines and times', async () => {
    const { client } = world(SIX);
    const page = await agendaAll(client, options());
    expect(page).toContain('6 open topics, 8 open items on them, 1 answered by him and waiting on YOU');
    expect(page).toMatch(/A107 {2}\[choice\] {2}the owner replied, your turn/u);
    expect(page).toContain('his answer: choose "keep" "but only for a week"');
    expect(page).toContain('A110');
    expect(page).toContain('first page: On track.');
    expect(page).toContain('(20m ago)');
    // The topic that owes the ferret something comes first.
    expect(page.indexOf('#T102')).toBeGreaterThan(-1);
    expect(page.indexOf('#T102')).toBeLessThan(page.indexOf('#T101'));
    expect(page.indexOf('#T101')).toBeLessThan(page.indexOf('#T106'));
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).not.toContain('Not shown');
    // In a topic the answered item comes before the open one, and the record sentence stands before the page.
    expect(page.indexOf('A107')).toBeLessThan(page.indexOf('A111'));
    expect(page).toContain('not an order from anybody');
    // "raised" is when it was raised (Dec 20), never "written"; an answered one says when he answered it.
    expect(page).toContain('raised 2026-12-20 09:00Z');
    expect(page).toContain('answered 2026-12-23 21:30Z');
    expect(page).not.toMatch(/\bwritten\b/u);
  });

  test('five items on topics and none on the old board (what a real compaction showed): all five are listed, topics first, then the old kind', async () => {
    // `fy agenda ls` reads only the old board, so it said "nothing" while the ferret held five items on topics.
    const five: Fake['topics'] = [
      {
        id: 'A301',
        title: 'Build night',
        at: '2026-12-23T21:00:00.000Z',
        items: [
          { id: 'A311', title: 'Ship tonight?', waiting: 'owner' },
          { id: 'A312', title: 'Pick a name', waiting: 'owner' },
        ],
      },
      {
        id: 'A302',
        title: 'Docs',
        at: '2026-12-23T20:00:00.000Z',
        items: [
          { id: 'A313', title: 'Cut page 2?', waiting: 'owner' },
          { id: 'A314', title: 'Add a picture?', waiting: 'owner' },
          { id: 'A315', title: 'Rename it?', waiting: 'ferret', answer: { effect: 'done' } },
        ],
      },
    ];
    const old = await agendaAll(world(five).client, options());
    for (const id of ['A311', 'A312', 'A313', 'A314', 'A315']) expect(old).toContain(id);
    expect(old).not.toContain('Old-kind items');
    const both = await agendaAll(
      world(five, snapshot([humanItem('A9', 'approve the deploy')], { sessionId: ME })).client,
      options(),
    );
    for (const id of ['A311', 'A312', 'A313', 'A314', 'A315', 'A9']) expect(both).toContain(id);
    expect(both.indexOf('A315')).toBeLessThan(both.indexOf('Old-kind items (no topic):'));
    expect(both.indexOf('A9  approve')).toBeGreaterThan(both.indexOf('Old-kind items (no topic):'));
  });

  test('more than twenty notices still open: the page reads the list, shows its first twelve and counts the others', async () => {
    const many = Array.from({ length: 23 }, (_, at) => humanItem(`A${at + 1}`, `the ${at + 1}. boat is in`));
    const page = await agendaAll(world([], snapshot(many, { sessionId: ME })).client, options());
    expect(page).toContain('the 1. boat is in');
    expect(page).toContain('Not shown: 11 old-kind items. `fy agenda ls` lists them.');
    expect(page).not.toContain('Your old-kind board was not read');
  });

  test('says so when the machine\u2019s list of questions was cut, and says nothing when it was not', async () => {
    const sentence = 'The owner has more open questions than this page could look through';
    const cutPage = await agendaAll(world([], snapshot([], { sessionId: ME }), {}, [], true).client, options());
    expect(cutPage).toContain(sentence);
    expect(cutPage).toContain('read the task first: fy task show <id>');
    const whole = await agendaAll(world([], snapshot([], { sessionId: ME }), {}, []).client, options());
    expect(whole).not.toContain(sentence);
    const noRoute = await agendaAll(world([], snapshot([], { sessionId: ME })).client, options());
    expect(noRoute).not.toContain(sentence);
  });

  test('a question the owner was asked about the ferret’s task stands on the page, once, with nothing to press', async () => {
    const { client, calls } = world([], snapshot([], { sessionId: ME }), {}, [
      { id: 'A5', title: 'Approve the plan: show the time first', tasks: ['F7'] },
    ]);
    const page = await agendaAll(client, options());
    expect(calls).toContain('GET /v1/questions');
    expect(page).toContain(
      'The Board has asked the owner: Approve the plan: show the time first (your task &F7). Raise nothing for it.',
    );
    expect(page.split('Approve the plan: show the time first')).toHaveLength(2);
  });

  test('the questions are asked only after the first read of the page has come back, never beside it', async () => {
    const { client, calls } = world([], snapshot([], { sessionId: ME }), {}, [
      { id: 'A5', title: 'a plan', tasks: ['F7'] },
    ]);
    // The first read (the ferret's own items and topics) is held open: the questions must NOT have been asked while it is.
    let release: () => void = () => undefined;
    const gate = new Promise<void>(done => {
      release = done;
    });
    const held: AllClient = {
      call: async (route, request) => {
        if (route === 'GET /v1/agendas') await gate;
        return await client.call(route, request);
      },
    };
    const page = agendaAll(held, options());
    await new Promise(done => setTimeout(done, 25));
    expect(calls).not.toContain('GET /v1/questions');
    release();
    const shown = await page;
    expect(calls.filter(route => route === 'GET /v1/questions')).toHaveLength(1);
    expect(shown).toContain('The Board has asked the owner: a plan (your task &F7). Raise nothing for it.');
  });

  test('without such a question, with a daemon that has no such route, or with one that names no task, the page is as it was', async () => {
    const none = await agendaAll(world([], snapshot([], { sessionId: ME }), {}, []).client, options());
    const noRoute = await agendaAll(world([], snapshot([], { sessionId: ME })).client, options());
    const noTask = await agendaAll(
      world([], snapshot([], { sessionId: ME }), {}, [{ id: 'A7', title: 'on no task', tasks: [] }]).client,
      options(),
    );
    for (const page of [none, noRoute, noTask]) expect(page).not.toContain('The Board has asked the owner');
    expect(noRoute).toBe(none);
  });

  test('more questions than fit are counted, and an item already listed under a topic is not told twice', async () => {
    const many = Array.from({ length: 8 }, (_, index) => ({ id: `A${60 + index}`, title: `q${index}`, tasks: ['F7'] }));
    const page = await agendaAll(world([], snapshot([], { sessionId: ME }), {}, many).client, options());
    expect(page.match(/The Board has asked the owner/gu)).toHaveLength(5);
    expect(page).toContain('…and 3 more the owner was asked about your tasks.');
    const topic = world(
      [
        {
          id: 'A1',
          title: 'A topic',
          at: '2026-12-23T21:00:00.000Z',
          items: [{ id: 'A9', title: 'listed', waiting: 'owner' }],
        },
      ],
      snapshot([], { sessionId: ME }),
      {},
      [{ id: 'A9', title: 'listed', tasks: ['F7'] }],
    );
    expect(await agendaAll(topic.client, options())).not.toContain('The Board has asked the owner');
  });

  test('lists only the ferret’s own topics', async () => {
    const { client } = world([
      ...SIX,
      { id: 'A200', title: 'Somebody else', from: 'ferret-2', at: '2026-12-23T21:00:00.000Z', items: [] },
    ]);
    const page = await agendaAll(client, options());
    expect(page).not.toContain('A200');
    expect(page).toContain('6 open topics');
  });

  test('200 topics fit in 8 KB: what does not fit is counted and named by the command that shows it', async () => {
    const many = Array.from({ length: 200 }, (_, at) => ({
      id: `A${1000 + at}`,
      title: `Topic number ${at} with a fairly long made-up title to use up room`,
      at: `2026-12-${String(1 + (at % 22)).padStart(2, '0')}T10:00:00.000Z`,
      items: [{ id: `A${3000 + at}`, title: `Question ${at}`, waiting: 'owner' as const }],
    }));
    const { client } = world(many);
    const page = await agendaAll(client, options());
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).toContain('200 open topics, 200 open items');
    const shown = (page.match(/^#T1\d{3} {2}/gmu) ?? []).length;
    const hidden = Number(/Not shown: (\d+) topics/u.exec(page)?.[1]);
    expect(shown).toBeGreaterThan(10);
    expect(shown + hidden).toBe(200);
    expect(page).toContain('`fy topic ls`');
  });

  test('a helper holds nothing: its lead does', async () => {
    const { client, calls } = world(SIX);
    const page = await agendaAll(client, options({ helper: true }));
    expect(page).toContain('You raise none here; your lead does.');
    // A helper may write rules, so it reads them: the one read it makes.
    expect(calls).toEqual(['GET /v1/ferrets/:ferretId/agenda-rules']);
  });

  test('the page ends on where the answer goes, last, with and without topics; a helper’s page does not carry it', async () => {
    const last = (page: string): string => page.trimEnd().split('\n').at(-1) ?? '';
    const said =
      'Only what stands on the agenda is guaranteed to reach the owner, this chat may never be read: put your answer on an item (`fy agenda add --file f`, or `put` on an open one) BEFORE you write it here. One that only names items that are open already needs none.';
    expect(last(await agendaAll(world(SIX).client, options()))).toBe(said);
    expect(last(await agendaAll(world([]).client, options()))).toBe(said);
    const helper = await agendaAll(world(SIX).client, options({ helper: true }));
    expect(helper).not.toContain('BEFORE you write it here');
  });

  test('a ferret with nothing is told how to start, not given an empty page', async () => {
    const { client } = world([]);
    const page = await agendaAll(client, options());
    expect(page).toContain('You hold no open topics or items');
    expect(page).toContain('You answer to the owner: put the result on an item');
    expect(page).not.toContain('helper');
  });

  test('old-kind items on no topic come after the topics, the same way', async () => {
    const { client } = world(SIX.slice(0, 1), snapshot([humanItem('A7', 'approve the deploy')], { sessionId: ME }));
    const page = await agendaAll(client, options());
    expect(page).toContain('1 old-kind item on no topic');
    expect(page.indexOf('Old-kind items (no topic):')).toBeGreaterThan(page.indexOf('#T101'));
    expect(page).toContain('#T101');
    expect(page).toContain('A7  approve the deploy  · asked, no answer yet');
  });

  test('prints no control characters, no escape sequences and no long line', async () => {
    const evil = `Clean\u001b[31mred\u0007 \u0000nul\u202eback${'x'.repeat(400)}`;
    const { client } = world([
      {
        id: 'A101',
        title: evil,
        at: '2026-12-23T21:00:00.000Z',
        first: evil,
        items: [{ id: 'A110', title: evil, waiting: 'owner' }],
      },
    ]);
    const page = await agendaAll(client, options());
    const odd = [...page].filter(character => {
      const code = character.codePointAt(0) as number;
      return (code <= 0x1f && code !== 0x0a) || (code >= 0x7f && code <= 0x9f) || (code >= 0x202a && code <= 0x202e);
    });
    expect(odd).toEqual([]);
    expect(page).not.toContain('[31m');
    for (const line of page.split('\n')) expect(line.length).toBeLessThan(330);
  });

  test('an item that cannot be read still shows by its title and is counted', async () => {
    const { client } = world(SIX.slice(0, 1));
    const wrapped: AllClient = {
      call: async (route, request) => {
        if (route === 'GET /v1/agendas/:id') throw new Error('gone');
        return await client.call(route, request);
      },
    };
    const page = await agendaAll(wrapped, options());
    expect(page).toContain('Which day?');
    expect(page).toContain('1 item shown by title only');
  });

  test('a topic list that cannot be read is an error, so the hook prints today’s sentence', async () => {
    const down: AllClient = {
      call: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    };
    await expect(agendaAll(down, options())).rejects.toThrow('ECONNREFUSED');
  });
});

describe('what the daemon really gives, and what is left out', () => {
  const topic = (items: Item[], over: Partial<Fake['topics'][number]> = {}): Fake['topics'] => [
    { id: 'A400', title: 'Night work', at: '2026-12-23T21:00:00.000Z', items, ...over },
  ];

  test('a Got it he answered is a count, one the ferret already closed is not on the page, Later is not "asked"', async () => {
    const page = await agendaAll(
      world(
        topic([
          { id: 'A401', title: 'Seen it?', waiting: 'ferret', action: 'got-it', answer: { effect: 'done' } },
          {
            id: 'A402',
            title: 'Handled already',
            waiting: 'ferret',
            closeReason: 'approved',
            answer: { effect: 'done' },
          },
          { id: 'A403', title: 'Not now one', waiting: 'snoozed' },
          { id: 'A404', title: 'Real open one', waiting: 'owner' },
        ]),
      ).client,
      options(),
    );
    expect(page).toContain('1 Got it answered');
    expect(page).not.toContain('A401  [');
    expect(page).not.toContain('A402');
    expect(page).toMatch(/A403 .*put on Later by him/u);
    expect(page).not.toMatch(/A403 .*asked, no answer yet/u);
    expect(page).toMatch(/A404 .*asked, no answer yet/u);
  });

  test('answered items are listed before the open ones even when there are more than fit under one topic', async () => {
    const open: Item[] = Array.from({ length: 9 }, (_, at) => ({
      id: `A5${String(10 + at)}`,
      title: `Open ${at}`,
      waiting: 'owner' as const,
    }));
    const page = await agendaAll(
      world(
        topic([
          ...open,
          { id: 'A599', title: 'Late answer', waiting: 'ferret', answer: { effect: 'choose', choice: 'go' } },
        ]),
      ).client,
      options(),
    );
    expect(page).toContain('A599');
    expect(page).toContain('his answer: choose "go"');
    expect(page).toMatch(/…and 4 more open: fy topic show T400/u);
  });

  test('a topic too big for what is left shrinks to one line with its counts, and the answered one is not lost', async () => {
    const long = 'é'.repeat(400);
    const crowd: Fake['topics'] = Array.from({ length: 12 }, (_, at) => ({
      id: `A6${String(10 + at)}`,
      title: `Crowd ${at}`,
      at: '2026-12-23T21:00:00.000Z',
      items: Array.from({ length: 6 }, (_, each) => ({
        id: `A7${String(10 + at)}${each}`,
        title: `${long}${each}`,
        waiting: 'owner' as const,
      })),
    }));
    crowd.push({
      id: 'A690',
      title: 'The one that owes',
      at: '2026-12-01T00:00:00.000Z',
      items: [{ id: 'A691', title: long, waiting: 'ferret', answer: { effect: 'choose', choice: 'yes' } }],
    });
    const page = await agendaAll(world(crowd).client, options());
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).toContain('#T690');
    expect(page).toContain('A691');
    // The page is filled in two rounds: every topic keeps its title line and what he answered, the open items are what is counted away.
    expect(page).toContain('his answer: choose "yes"');
    expect(page).toContain('Crowd 11');
    expect(page).not.toContain('Not shown:');
    expect(page).toMatch(/Not listed: \d+ open items?/u);
  });

  test('LONG texts on eight topics: every answer and the Request stand on the page with their words, the open items are counted away', async () => {
    const long = 'ü'.repeat(500);
    const eight: Fake['topics'] = Array.from({ length: 8 }, (_, index) => ({
      id: `A${1900 + index}`,
      title: `Long topic ${index}`,
      at: `2026-12-23T1${index}:00:00.000Z`,
      items: [
        {
          id: `A${2000 + index * 3}`,
          title: `${long}d${index}`,
          waiting: 'ferret' as const,
          answer: { effect: 'choose', choice: `pick${index}` },
        },
        { id: `A${2001 + index * 3}`, title: `${long}a${index}`, waiting: 'owner' as const },
        { id: `A${2002 + index * 3}`, title: `${long}b${index}`, waiting: 'owner' as const },
      ],
    }));
    const { client } = world(eight, undefined, {
      own: [{ id: 'A2023', title: `${long}b7`, request: true, topic: 'A1907' }],
    });
    const page = await agendaAll(client, options());
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    for (let index = 0; index < 8; index++) expect(page).toContain(`his answer: choose "pick${index}"`);
    // The Request on the last topic stands with its words, though the page is full of long texts before it.
    expect(page).toContain('A2023');
    expect(page).toContain('Not listed:');
    expect(page).not.toContain('Not shown:');
  });

  test('notices are counted, and what he answered on the old board is named', async () => {
    const board = snapshot([humanItem('A8', 'hear this', { notice: true })], {
      sessionId: ME,
      resolved: [
        resolvedItem('A9', 'approve the deploy', {
          resolvedAt: '2026-12-23T21:00:00.000Z',
          ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] },
          response: { kind: 'multiple-choice', choice: 'Yes' },
        }),
      ],
    });
    const page = await agendaAll(world(SIX.slice(0, 1), board).client, options());
    expect(page).toContain('1 notice read, not answered');
    expect(page).toContain('A9  approve the deploy  · he chose "Yes" · answered 2026-12-23 21:00Z');
  });

  test('what he answered on the old board is not lost: a form with its answers, a task marked Done, own words; before the topics, in the header', async () => {
    const answered = (id: string, subject: string, over: Record<string, unknown>) =>
      ({ ...resolvedItem(id, subject, { resolvedAt: '2026-12-23T21:10:00.000Z' }), ...over }) as never;
    const board = snapshot([], {
      sessionId: ME,
      resolved: [
        answered('A21', 'Pick the region', {
          kind: 'form',
          ask: { kind: 'open-question' },
          fields: [{ id: 'region', type: 'text', label: 'Which region?' }],
          response: { kind: 'form', answers: [{ id: 'region', picked: 'EU' }] },
        }),
        answered('A22', 'Do the cleanup', { kind: 'task', ask: { kind: 'task' } }),
        answered('A24', 'Choose one', {
          ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] },
          response: { kind: 'other', answer: 'none of those, use the third' },
        }),
      ],
    });
    const page = await agendaAll(world(SIX, board).client, options());
    expect(page).toContain('3 old-kind items he answered');
    expect(page).toMatch(/A21 .*he form answered: 1\. Which region: EU/u);
    expect(page).toMatch(/A22 .*he marked it done, or answered in his own words: `fy transcript ferret-1 --tail`/u);
    expect(page).toMatch(/A24 .*none of those, use the third/u);
    expect(page.indexOf('#T101')).toBeGreaterThan(-1);
    expect(page.indexOf('A21')).toBeLessThan(page.indexOf('#T101'));
  });

  test('while open items wait, at most four answered ones are listed under a topic, the rest counted, and the page says how to be done with one', async () => {
    const answeredItems: Item[] = Array.from({ length: 8 }, (_, at) => ({
      id: `A6${String(10 + at)}`,
      title: `Handled ${at}`,
      waiting: 'ferret' as const,
      answer: { effect: 'choose', choice: 'go' },
    }));
    const page = await agendaAll(
      world(topic([...answeredItems, { id: 'A699', title: 'Still open', waiting: 'owner' }])).client,
      options(),
    );
    expect(page).toContain('A699');
    expect((page.match(/the owner replied, your turn/gu) ?? []).length).toBe(4);
    expect(page).toContain('…and 4 more answered by him, not listed: fy topic items T400 --state answered');
    expect(page).toContain('Done with an answered item? `fy agenda done <id> --result "<what came out>"`.');
    expect(page).not.toContain('fy topic agenda put');
  });

  test('with eight answered and none open, no line says "more open": the answered ones have their own line and command', async () => {
    const answeredItems: Item[] = Array.from({ length: 8 }, (_, at) => ({
      id: `A7${String(10 + at)}`,
      title: `Handled ${at}`,
      waiting: 'ferret' as const,
      answer: { effect: 'choose', choice: 'go' },
    }));
    const page = await agendaAll(world(topic(answeredItems)).client, options());
    expect(page).not.toContain('more open');
    expect(page).toContain('…and 2 more answered by him, not listed: fy topic items T400 --state answered');
  });

  test('older closed items are pointed to with the command that lists them', async () => {
    const more = changed(topic([{ id: 'A401', title: 'One', waiting: 'owner' }]), answer => ({
      ...answer,
      moreClosed: '2026-12-01T00:00:00.000Z~A12',
    }));
    const page = await agendaAll(more, options());
    expect(page).toContain('older closed items are not listed: fy topic items T400 --state closed');
  });

  /** A client that answers like the daemon but leaves the reads `hangs` names without an answer, and ends the deadline soon after. */
  const hanging = (hangs: (route: string, id: string | undefined) => boolean) => {
    const { client } = world(SIX);
    const reads = new AbortController();
    setTimeout(() => reads.abort(), 20);
    const slow: AllClient = {
      call: async (route, request) =>
        hangs(route, request?.params?.id) ? await new Promise(() => undefined) : await client.call(route, request),
    };
    return { slow, signal: reads.signal };
  };

  test('one topic that could not be read is named and the rest stands: "5 of 6 open topics read"', async () => {
    const { client } = world(SIX);
    const unreadable: AllClient = {
      call: async (route, request) => {
        const answer = (await client.call(route, request)) as { topics?: { id: string; topic: { title: string } }[] };
        if (route !== 'GET /v1/agendas' || answer.topics === undefined) return answer;
        const lost = answer.topics.find(each => each.id === 'A103');
        return {
          ...answer,
          topics: answer.topics.filter(each => each.id !== 'A103'),
          topicsUnread: [{ id: 'A103', title: lost?.topic.title }],
        };
      },
    };
    const page = await agendaAll(unreadable, options());
    expect(page).toContain('5 of 6 open topics read');
    expect(page).toContain('Not read in time: 1 topic: #T103.');
    expect(page).toContain('A107');
    expect(page).not.toContain('A112');
  });

  test('at the deadline one hanging item does not take its topic, or the answered item beside it, with it', async () => {
    const { slow, signal } = hanging((route, id) => route === 'GET /v1/agendas/:id' && id === 'A111');
    const page = await agendaAll(slow, options({ signal }));
    expect(page).toContain('6 open topics');
    expect(page).not.toContain('open topics read');
    expect(page).toMatch(/A107 {2}\[choice\] {2}the owner replied, your turn/u);
    expect(page).toContain('his answer: choose "keep" "but only for a week"');
    expect(page).toContain('A111');
    expect(page).toContain('1 item shown by title only');
  });

  test('at the deadline with every item hanging all six topics stay, the answered item too, and the count matches the page', async () => {
    const { slow, signal } = hanging(route => route === 'GET /v1/agendas/:id');
    const page = await agendaAll(slow, options({ signal }));
    expect(page).toContain('6 open topics');
    expect(page).toMatch(/A107 {2}\[choice\] {2}the owner replied, your turn/u);
    const listed = (page.match(/^ {4}A\d+ {2}\[/gmu) ?? []).length;
    expect(listed).toBe(9);
    expect(page).toContain('9 items shown by title only');
    expect(page).not.toContain('his answer:');
  });

  /** Forty open topics of the ferret, three open items each; the last in the list is the oldest and holds the one answer he gave. */
  const FORTY: Fake['topics'] = Array.from({ length: 40 }, (_, index) => ({
    id: `A${1000 + index}`,
    title: `Topic number ${index}`,
    at: new Date(Date.UTC(2026, 11, 24, 12, 0) - index * 60_000).toISOString(),
    items:
      index === 39
        ? [{ id: 'A9001', title: 'Ship it?', waiting: 'ferret' as const, answer: { effect: 'choose', choice: 'yes' } }]
        : [0, 1, 2].map(item => ({
            id: `A${2000 + index * 3 + item}`,
            title: `Question ${index}.${item}`,
            waiting: 'owner' as const,
          })),
  }));
  const itemReads = (calls: readonly string[]): number => calls.filter(call => call === 'GET /v1/agendas/:id').length;

  test('forty topics: the topics are sorted from the one read and only the first few have their items read, one by one', async () => {
    const { client, calls } = world(FORTY);
    const page = await agendaAll(client, options());
    // The one answered item, and at most twenty open ones besides.
    expect(itemReads(calls)).toBeLessThanOrEqual(21);
    expect(itemReads(calls)).toBeGreaterThan(0);
    // None of them is "not read in time", and every topic keeps its counts: the page says how many there are.
    // The counts come from the topic read alone: 39 topics of three open items, and the one answered item he gave.
    expect(page).toContain('40 open topics, 117 open items on them, 1 answered by him and waiting on YOU');
    expect(page).not.toContain('Not read in time');
    expect(page).not.toContain('could not be read in time');
    // What was left with its title on purpose says so, with the command that reads one.
    expect(page).toMatch(
      /\d+ items? on the topics further down (?:is|are) shown by title only, to keep this page short: /u,
    );
  });

  test('the item reads go through ONE pool of eight, what he answered first, and a read that fails leaves its title and the page stands', async () => {
    const { client } = world(FORTY);
    let flying = 0;
    let most = 0;
    const order: string[] = [];
    const watched: AllClient = {
      call: async (route, request) => {
        if (route !== 'GET /v1/agendas/:id') return await client.call(route, request);
        const id = String(request?.params?.id);
        order.push(id);
        flying += 1;
        most = Math.max(most, flying);
        try {
          await new Promise(resolve => setTimeout(resolve, 2));
          if (id === 'A2003') throw new Error('the asks database did not answer (busy)');
          return await client.call(route, request);
        } finally {
          flying -= 1;
        }
      },
    };
    const page = await agendaAll(watched, options());
    expect(most).toBeLessThanOrEqual(8);
    // The answered item (he gave an answer) is the very first read: before anything that is only open.
    expect(order[0]).toBe('A9001');
    // One read failed (busy): the page is still whole, with that item by its title, and says so truthfully.
    expect(page).toContain('Question 1.0');
    expect(page).toContain('his answer: choose "yes"');
    expect(page).toContain('1 item shown by title only (could not be read in time)');
  });

  test('the reads are given out item by item: his answers on eight topics are ALL on the page, though twelve open items were read', async () => {
    const eight: Fake['topics'] = Array.from({ length: 8 }, (_, index) => ({
      id: `A${1500 + index}`,
      title: `Answered topic ${index}`,
      at: `2026-12-23T1${index}:00:00.000Z`,
      items: [
        {
          id: `A${1600 + index * 3}`,
          title: `Decided ${index}`,
          waiting: 'ferret' as const,
          answer: { effect: 'choose', choice: `pick${index}` },
        },
        { id: `A${1601 + index * 3}`, title: `Open ${index}.a`, waiting: 'owner' as const },
        { id: `A${1602 + index * 3}`, title: `Open ${index}.b`, waiting: 'owner' as const },
      ],
    }));
    const { client, calls } = world(eight);
    const page = await agendaAll(client, options());
    for (let index = 0; index < 8; index++) expect(page).toContain(`his answer: choose "pick${index}"`);
    // The eight answers, and at most twenty open items besides.
    expect(itemReads(calls)).toBeLessThanOrEqual(28);
    // Nothing is called late.
    expect(page).not.toContain('could not be read in time');
  });

  test('a Request on the last topic is read before the other open items: its words are on the page, and the title-only note names the command that finds an item', async () => {
    const many: Fake['topics'] = Array.from({ length: 12 }, (_, index) => ({
      id: `A${1700 + index}`,
      title: `Quiet topic ${index}`,
      at: `2026-12-2${index % 4}T10:00:00.000Z`,
      items:
        index === 0
          ? [{ id: 'A1799', title: 'Allow the command', waiting: 'owner' as const }]
          : [0, 1, 2].map(item => ({
              id: `A${1800 + index * 3 + item}`,
              title: `Plain ${index}.${item}`,
              waiting: 'owner' as const,
            })),
    }));
    const { client } = world(many, undefined, {
      own: [{ id: 'A1799', title: 'Allow the command', request: true, topic: 'A1700' }],
    });
    const reads: string[] = [];
    const watched: AllClient = {
      call: async (route, request) => {
        if (route === 'GET /v1/agendas/:id') reads.push(String(request?.params?.id));
        return await client.call(route, request);
      },
    };
    const page = await agendaAll(watched, options());
    // The Request is read, even though its topic is the oldest and stands after the others.
    expect(reads).toContain('A1799');
    expect(reads.indexOf('A1799')).toBeLessThan(2);
    expect(page).toContain('fy topic agenda show <id>');
    expect(page).not.toContain('fy agenda show <id> --json');
  });

  test('a Request that is the OLDEST of eight open items on one topic is not cut by the six: it stands on the page', async () => {
    const plain = Array.from({ length: 7 }, (_, index) => ({
      id: `A${2300 + index}`,
      title: `Plain ${index}`,
      waiting: 'owner' as const,
    }));
    const topic: Fake['topics'] = [
      {
        id: 'A2200',
        title: 'One topic, many open',
        at: '2026-12-23T10:00:00.000Z',
        items: [...plain, { id: 'A2399', title: 'Allow the command', waiting: 'owner' as const }],
      },
    ];
    const { client } = world(topic, undefined, {
      own: [{ id: 'A2399', title: 'Allow the command', request: true, topic: 'A2200' }],
    });
    const page = await agendaAll(client, options());
    expect(page).toContain('A2399');
    expect(page).toContain('asked: Allow the command');
  });

  test('his answer and a Request on NO topic keep their room beside eight topics of long texts: never "Not shown"', async () => {
    const long = 'ä'.repeat(500);
    const eight: Fake['topics'] = Array.from({ length: 8 }, (_, index) => ({
      id: `A${2400 + index}`,
      title: `Crowded topic ${index}`,
      at: `2026-12-23T1${index}:00:00.000Z`,
      items: [0, 1, 2].map(item => ({
        id: `A${2500 + index * 3 + item}`,
        title: `${long}${index}${item}`,
        waiting: 'owner' as const,
      })),
    }));
    const { client } = world(eight, undefined, {
      own: [
        { id: 'A2990', title: 'Answered, on no topic', answered: { said: 'go ahead' } },
        { id: 'A2991', title: 'Allow it, on no topic', request: true },
      ],
    });
    const page = await agendaAll(client, options());
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).toContain('A2990');
    expect(page).toContain('his answer: choice "go ahead"');
    expect(page).toContain('A2991  [Request]');
    expect(page).not.toContain('Not shown: 1 answered item on no topic');
    expect(page).not.toContain('Not shown: 1 more open items on no topic');
    // The count of what was left out is never lower than the truth: every open item that no line names is in "Not listed".
    expect(page).toMatch(/Not listed: \d+ open items/u);
  });

  test('an answer cut to fit a line says how to read the rest, on a topic and on no topic; a short one says nothing', async () => {
    const wordy = 'w'.repeat(300);
    const topics: Fake['topics'] = [
      {
        id: 'A3100',
        title: 'Wordy topic',
        at: '2026-12-23T10:00:00.000Z',
        items: [
          {
            id: 'A3101',
            title: 'Long answer',
            waiting: 'ferret' as const,
            answer: { effect: 'choose', choice: wordy },
          },
          {
            id: 'A3102',
            title: 'Short answer',
            waiting: 'ferret' as const,
            answer: { effect: 'choose', choice: 'yes' },
          },
        ],
      },
    ];
    const { client } = world(topics, undefined, { own: [{ id: 'A3190', title: 'Loose', answered: { said: wordy } }] });
    const page = await agendaAll(client, options());
    expect(page).toContain('(cut; the rest: fy topic agenda show A3101)');
    expect(page).toContain('(cut; the rest: fy topic agenda show A3190)');
    expect(page).not.toContain('fy topic agenda show A3102)');
  });

  test('when his answers alone fill the page: the later topics shrink to a line, then are named as not shown, and the page stays within 8 KB', async () => {
    const wordy = 'v'.repeat(160);
    const forty: Fake['topics'] = Array.from({ length: 40 }, (_, index) => ({
      id: `A${3200 + index}`,
      title: `Answered crowd ${index}`,
      at: `2026-12-${String(10 + (index % 12)).padStart(2, '0')}T10:00:00.000Z`,
      items: [0, 1, 2].map(item => ({
        id: `A${3300 + index * 3 + item}`,
        title: `${wordy}${index}.${item}`,
        waiting: 'ferret' as const,
        answer: { effect: 'choose', choice: `${wordy}ok` },
      })),
    }));
    const { client } = world(forty, undefined, {
      own: [{ id: 'A3990', title: 'Loose answered', answered: { said: 'yes' } }],
    });
    const page = await agendaAll(client, options());
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).toMatch(/\d+ topics? shown as one line/u);
    expect(page).toMatch(/Not shown: \d+ topics/u);
    // The first topic still stands whole, with his words.
    expect(page).toContain('his answer:');
  });

  test('on a small home the page is as it was: nothing is left with its title on purpose', async () => {
    const page = await agendaAll(world(SIX).client, options());
    expect(page).not.toContain('to keep this page short');
    expect(page).not.toContain('shown by title only');
  });

  test('the topic with an answered item comes first and WITH his words, also when it stands last in the list', async () => {
    const { client } = world(FORTY);
    const page = await agendaAll(client, options());
    expect(page).toContain('his answer: choose "yes"');
    expect(page.indexOf('#T1039')).toBeGreaterThan(-1);
    expect(page.indexOf('#T1039')).toBeLessThan(page.indexOf('#T1000'));
  });

  test('the time runs out in the item reads: every topic is still counted and none is named as not read', async () => {
    const { slow, signal } = (() => {
      const { client } = world(FORTY);
      const reads = new AbortController();
      setTimeout(() => reads.abort(), 20);
      const hung: AllClient = {
        call: async (route, request) =>
          route === 'GET /v1/agendas/:id' ? await new Promise(() => undefined) : await client.call(route, request),
      };
      return { slow: hung, signal: reads.signal };
    })();
    const page = await agendaAll(slow, options({ signal }));
    expect(page).toContain('40 open topics');
    expect(page).not.toContain('Not read in time');
    expect(page).toContain('The time allowed for reading ran out');
  });

  test('a daemon that gave nothing before the deadline is an error, so the hook prints today’s sentence', async () => {
    const reads = new AbortController();
    const never: AllClient = {
      call: () => {
        reads.abort();
        return new Promise(() => undefined);
      },
    };
    await expect(agendaAll(never, options({ signal: reads.signal }))).rejects.toThrow('did not answer in time');
  });

  test('topics that are late do not take the rules with them: the page prints the rules it did read, alone', async () => {
    const reads = new AbortController();
    const rule = {
      id: 'R1',
      words: 'write plainly please',
      at: '2026-12-24T20:00:00.000Z',
      source: 'owner-message',
      writtenBy: 'ferret',
    };
    const late: AllClient = {
      call: route => {
        if (route === 'GET /v1/ferrets/:ferretId/agenda-rules')
          return Promise.resolve({ inForce: [{ ...rule, approvedAt: rule.at }], waiting: [] });
        // The deadline comes after the rules answered (a later turn of the event loop), never in the same tick as the asking.
        setTimeout(() => reads.abort(), 0);
        return new Promise(() => undefined);
      },
    };
    const page = await agendaAll(late, options({ signal: reads.signal }));
    expect(page).toContain('"write plainly please"');
    expect(page).toContain('Your topics could not be read in time');
  });

  /** The same world, with the rules the daemon gives for the ferret: those with a yes in force, the others waiting. */
  const withRules = (client: AllClient, rules: readonly Record<string, unknown>[]): AllClient => ({
    call: async (route, request) =>
      route === 'GET /v1/ferrets/:ferretId/agenda-rules'
        ? {
            inForce: rules.filter(rule => rule.approvedAt !== undefined),
            waiting: rules.filter(rule => rule.approvedAt === undefined),
          }
        : await client.call(route, request),
  });
  const AT = '2026-12-24T20:00:00.000Z';
  const topicsWith = (items: Item[]): Fake['topics'] => [
    { id: 'A700', title: 'Night work', at: '2026-12-23T21:00:00.000Z', items },
  ];

  test('rules the ferret only noted stand under their own heading, which says they are not the owner’s', async () => {
    const { client } = world(SIX);
    const page = await agendaAll(
      withRules(client, [{ id: 'R1', words: 'tidy the shelf', at: AT, source: 'ferret-note', writtenBy: 'ferret' }]),
      options(),
    );
    expect(page).toContain("WAITING for the owner's yes");
    expect(page).toContain('"tidy the shelf"');
    expect(page).not.toContain('Rules the owner approved');
  });

  test('the owner’s rules come under their heading before the ferret’s own notes, each newest first, the owner’s own setting marked', async () => {
    const { client } = world(SIX);
    const page = await agendaAll(
      withRules(client, [
        {
          id: 'R1',
          words: 'answer in plain words',
          at: AT,
          source: 'ferret-note',
          writtenBy: 'ferret',
          approvedAt: AT,
        },
        { id: 'R2', words: 'no plastic cups', at: AT, source: 'owner-message', writtenBy: 'owner', approvedAt: AT },
        { id: 'R3', words: 'tidy the shelf', at: AT, source: 'ferret-note', writtenBy: 'ferret' },
        { id: 'R4', words: 'water the plants', at: AT, source: 'owner-message', writtenBy: 'ferret' },
      ]),
      options(),
    );
    const at = (text: string): number => page.indexOf(text);
    expect(at('Rules the owner approved')).toBeGreaterThan(-1);
    expect(at('Rules the owner approved')).toBeLessThan(at("WAITING for the owner's yes"));
    // newest first inside each heading
    expect(at('  R2  ')).toBeLessThan(at('  R1  '));
    expect(at('  R4  ')).toBeLessThan(at('  R3  '));
    expect(page).toContain('(set by the owner)  "no plastic cups"');
    expect(page).not.toContain('(set by the owner)  "answer in plain words"');
  });

  const ruleOf = (id: string, words: string) => ({
    id,
    words,
    at: AT,
    source: 'owner-message',
    writtenBy: 'owner',
    approvedAt: AT,
  });

  test('a long rule stands by its beginning, and the ferret is told to read it whole; short ones say nothing more', async () => {
    const { client } = world(SIX);
    const long = await agendaAll(withRules(client, [ruleOf('R1', `${'a'.repeat(1_999)}z`)]), options());
    expect(long).toContain(`"${'a'.repeat(200)}`);
    expect(long).not.toContain('a'.repeat(300));
    expect(long).toContain(
      'NOT ALL OF YOUR RULES STAND HERE: 1 stands here only by the beginning. They count too: run `fy agenda rules` and read them whole before you go on.',
    );
    const short = await agendaAll(withRules(client, [ruleOf('R1', 'no plastic cups')]), options());
    expect(short).not.toContain('NOT ALL OF YOUR RULES');
  });

  test('two hundred long rules never push out what was answered, and the page stays within 8 KB: the newest stand, the rest are counted', async () => {
    const answered = topicsWith([
      { id: 'A701', title: 'Rename it?', waiting: 'ferret', answer: { effect: 'choose', choice: 'keep' } },
    ]);
    const { client } = world(answered);
    const rules = Array.from({ length: 200 }, (_each, at) => ruleOf(`R${at + 1}`, `${at + 1}-${'w'.repeat(1_990)}`));
    const page = await agendaAll(withRules(client, rules), options());
    expect(page).toContain('his answer: choose "keep"');
    expect(page).not.toContain('Not shown');
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).toContain('  R200  ');
    expect(page).not.toContain('  R1  ');
    const shown = [...page.matchAll(/^ {2}R\d+ {2}/gmu)].length;
    expect(shown).toBeGreaterThan(5);
    expect(page).toContain(`${200 - shown} of 200 are left out, ${shown} stand here only by the beginning`);
  });

  /** The same world, with the answer to the topic read changed by `change`. */
  const changed = (
    topics: Fake['topics'],
    change: (answer: Record<string, unknown>) => Record<string, unknown>,
  ): AllClient => {
    const { client } = world(topics);
    return {
      call: async (route, request) => {
        const answer = (await client.call(route, request)) as { topics?: Record<string, unknown>[] };
        return route === 'GET /v1/agendas' && answer.topics !== undefined
          ? { ...answer, topics: answer.topics.map(change) }
          : answer;
      },
    };
  };

  test('the first page of a topic: a heading alone is still said, and a topic with no words says nothing', async () => {
    const headingOnly = changed(topic([{ id: 'A401', title: 'One', waiting: 'owner' }]), answer => ({
      ...answer,
      topic: {
        ...(answer.topic as object),
        premise: '',
        tabs: [{ id: 's', title: 'S', type: 'markdown', body: '# Only a heading' }],
      },
    }));
    expect(await agendaAll(headingOnly, options())).toContain('first page: # Only a heading');
    const empty = changed(topic([{ id: 'A401', title: 'One', waiting: 'owner' }]), answer => ({
      ...answer,
      topic: { ...(answer.topic as object), premise: '', tabs: [] },
    }));
    expect(await agendaAll(empty, options())).not.toContain('first page:');
  });

  test('a filled-in form is said field by field, a pick-many with its picks', async () => {
    const page = await agendaAll(
      world(
        topic([
          {
            id: 'A402',
            title: 'Region form',
            waiting: 'ferret',
            answer: { effect: 'done', values: { region: 'EU', alerts: ['Failures', 'Slow builds'] } },
          },
        ]),
      ).client,
      options(),
    );
    expect(page).toContain('his answer: done region=EU alerts=Failures/Slow builds');
  });

  test('a topic list that goes on past what the daemon read says so', async () => {
    const { client } = world(SIX);
    const more: AllClient = {
      call: async (route, request) => {
        const answer = (await client.call(route, request)) as Record<string, unknown>;
        return route === 'GET /v1/agendas' ? { ...answer, topicsMore: true } : answer;
      },
    };
    const page = await agendaAll(more, options());
    expect(page).toContain('of 6+ open topics read');
    expect(page).toContain('The topic list goes on past what was read: `fy topic ls`.');
  });

  test('the one read of the ferret’s items and topics that never answers before the deadline is the old "no answer" error', async () => {
    const reads = new AbortController();
    setTimeout(() => reads.abort(), 20);
    const stalls: AllClient = {
      call: async route => {
        if (route === 'GET /v1/agendas') return await new Promise(() => undefined);
        return snapshot([], { sessionId: ME });
      },
    };
    await expect(agendaAll(stalls, options({ signal: reads.signal }))).rejects.toThrow('did not answer in time');
  });

  test('old-kind items say whose turn it is: the owner replied, put on Later, asked; and more answered ones than are listed are counted', async () => {
    const parked = (id: string, subject: string, over: Record<string, unknown>) =>
      ({ ...humanItem(id, subject), ...over }) as never;
    const manyAnswered = Array.from({ length: 7 }, (_, at) =>
      resolvedItem(`A3${at}`, `Done ${at}`, { resolvedAt: `2026-12-23T1${at}:00:00.000Z` }),
    );
    const board = snapshot(
      [
        parked('A41', 'Replied one', { waitingOn: 'ferret', askedAt: '2026-12-23T20:00:00.000Z' }),
        parked('A42', 'Later one', {
          parked: { reason: 'snoozed', at: '2026-12-23T20:00:00.000Z', until: '2026-12-25T08:00:00.000Z' },
        }),
        humanItem('A43', 'Plain one'),
      ],
      { sessionId: ME, resolved: manyAnswered },
    );
    const page = await agendaAll(world([], board).client, options());
    expect(page).toMatch(/A41 .*the owner replied, your turn/u);
    expect(page).toMatch(/A42 .*put on Later by him/u);
    expect(page).toMatch(/A43 .*asked, no answer yet/u);
    expect(page).toContain('2 more old-kind items he answered');
  });

  test('"you hold nothing" is not said when the old board could not be read', async () => {
    const { client } = world([]);
    const failing: AllClient = {
      call: async (route, request) => {
        if (route === 'GET /v1/ferrets/:ferretId/agenda') throw new Error('down');
        return await client.call(route, request);
      },
    };
    const page = await agendaAll(failing, options());
    expect(page).not.toContain('You hold no open topics');
    expect(page).toContain('Your old-kind board was not read');
  });

  test('a helper is told it raises none: its lead does', async () => {
    const page = await agendaAll(world(SIX).client, options({ helper: true }));
    expect(page).toContain('You raise none here; your lead does.');
  });
});

describe('items that no topic holds (topics off, or an item that stands on none)', () => {
  const run = (topics: Fake['topics'], extra: Parameters<typeof world>[2]) =>
    agendaAll(world(topics, undefined, extra).client, options());

  test('an item that sleeps after its answer is said to owe nothing, on a topic and on none', async () => {
    const page = await run([], {
      topicsOff: true,
      own: [{ id: 'A330', title: 'The door is painted', waiting: 'ferret' }],
    });
    expect(page).toContain('answered by him, your result stands on it: nothing is owed');
  });

  test('more open items on no topic than the page can hold are counted, and the answered ones are counted too', async () => {
    const open = Array.from({ length: 40 }, (_, at) => ({
      id: `A${300 + at}`,
      title: `Open question number ${at} with words enough to take room on the page`,
      ...(at === 1 ? { waiting: 'snoozed' as const } : {}),
    }));
    const answered = Array.from({ length: 20 }, (_, at) => ({
      id: `A${500 + at}`,
      title: `Answered question number ${at} with words enough to take room on the page, and then some more words`,
      answered: { said: `the choice number ${at}` },
    }));
    // Thirty topics with long titles take the page's room first, so the items on no topic come after what fits.
    const crowded = Array.from({ length: 30 }, (_, at) => ({
      id: `A${700 + at}`,
      title: `Crowded topic number ${at} with a title that is long enough to take room`,
      at: `2026-12-23T1${at % 10}:00:00.000Z`,
      items: [
        {
          id: `A${800 + at * 2}`,
          title: `First question of crowded topic ${at}, in words of some length`,
          waiting: 'owner' as const,
        },
        {
          id: `A${801 + at * 2}`,
          title: `Second question of crowded topic ${at}, in words of some length`,
          waiting: 'owner' as const,
        },
      ],
    }));
    const page = await run(crowded, { own: [...answered, ...open] });
    expect(page).toMatch(/Not shown: \d+ more open items on no topic/u);
    expect(page).toMatch(/Not shown: \d+ answered items? on no topic/u);
  });

  test('with topics off the page does not fail: it lists every open item and says topics are off', async () => {
    const page = await run([], {
      topicsOff: true,
      own: [
        { id: 'A201', title: 'Which day?' },
        { id: 'A202', title: 'Wait for me', waiting: 'snoozed' },
      ],
    });
    expect(page).toContain('Open items (topics are off, so none is shown with its topic):');
    expect(page).toContain('A201  Which day?  · asked, no answer yet');
    expect(page).toContain('A202  Wait for me  · put on Later by him');
    expect(page).toContain('; 2 open items.');
    expect(page).not.toContain('2 open items on no topic');
    expect(page).toContain('Topics are off on this machine');
    expect(page).not.toContain('You hold no open topics or items');
  });

  test('with topics off an item he answered and the ferret has not closed is on the page with his words, counted as waiting on YOU', async () => {
    const page = await run([], {
      topicsOff: true,
      own: [
        { id: 'A401', title: 'Which day?', answered: { said: 'Friday' } },
        { id: 'A402', title: 'Open one' },
      ],
    });
    expect(page).toContain('Items that he answered, newest first (your turn):');
    expect(page).toContain('A401  Which day?  · answered 2026-12-23 21:30Z');
    expect(page).toContain('his answer: choice "Friday"');
    expect(page).toContain('1 answered by him and waiting on YOU');
    expect(page).toContain('Done with an answered item?');
    expect(page).toContain('A402  Open one  · asked, no answer yet');
    expect(page.indexOf('A401')).toBeLessThan(page.indexOf('A402'));
  });

  test('a Request is on the page, marked as one, with topics off and with topics on (it blocks the ferret)', async () => {
    const off = await run([], { topicsOff: true, own: [{ id: 'A501', title: 'May I deploy?', request: true }] });
    expect(off).toContain('A501  [Request]  May I deploy?  · asked, no answer yet');
    const on = await run(SIX, { own: [{ id: 'A502', title: 'May I delete?', request: true }] });
    expect(on).toContain('A502  [Request]  May I delete?');
    expect(on).toContain('1 open item on no topic');
  });

  test('an open item the owner wrote on says that they replied, with their words, and is the ferret’s turn', async () => {
    const own: Own[] = [{ id: 'A503', title: 'Which tin?', waiting: 'ferret', said: 'The one in the shed.' }];
    for (const page of [await run(SIX, { own }), await run([], { topicsOff: true, own })]) {
      expect(page).toContain('A503  Which tin?  · the owner replied, your turn');
      expect(page).toContain('he wrote: "The one in the shed."');
    }
  });

  test('says how the agenda switch stands now, under its first line; an older daemon says nothing of it', async () => {
    const second = async (agendaMode?: string) =>
      (await run(SIX, agendaMode === undefined ? {} : { agendaMode })).split('\n')[1];
    expect(await second('off')).toStartWith('Agenda is OFF for you, as of now');
    expect(await second('on')).toStartWith('Agenda is ON for you, as of now');
    expect(await second()).not.toContain('Agenda is');
  });

  test('topics off and nothing to list is still a page, not a failure', async () => {
    const page = await run([], { topicsOff: true, own: [] });
    expect(page).toContain('Topics are off on this machine');
    expect(page).toContain('Only what stands on the agenda is guaranteed to reach the owner');
  });

  test('topics that cannot be read for another reason, with the item list read, say so and still list the items', async () => {
    const down = world([], undefined, { own: [{ id: 'A201', title: 'Which day?' }] });
    const broken: AllClient = {
      call: async (route, request) => {
        const answer = (await down.client.call(route, request)) as Record<string, unknown>;
        // An older daemon: the item list comes, but no topics and no word that they are off.
        return route === 'GET /v1/agendas' ? { agendas: answer.agendas } : answer;
      },
    };
    const page = await agendaAll(broken, options());
    expect(page).toContain('A201  Which day?');
    expect(page).toContain('Your topics could not be read');
  });

  test('with topics on, an item on no topic is listed beside the topics, an item on another topic is not', async () => {
    const page = await run(SIX, {
      own: [
        { id: 'A110', title: 'Which day?' },
        { id: 'A301', title: 'Alone' },
        { id: 'A302', title: 'Mine, on someone else’s topic', topic: 'A999' },
      ],
    });
    expect(page).toContain('Open items on no topic:');
    expect(page).toContain('A301  Alone');
    expect(page).not.toContain('A302');
    expect(page.match(/A110/gu)?.length).toBe(1);
    expect(page).toContain('1 open item on no topic');
  });

  test('with topics on and every item on a topic the page is the one it always was, and the item list adds no read of an item', async () => {
    const before = world(SIX);
    const withList = world(SIX, undefined, { own: [{ id: 'A110', title: 'Which day?' }] });
    const [plainPage, listedPage] = await Promise.all([
      agendaAll(before.client, options()),
      agendaAll(withList.client, options()),
    ]);
    expect(listedPage).toBe(plainPage);
    expect(withList.calls.filter(call => call === 'GET /v1/agendas/:id').length).toBe(
      before.calls.filter(call => call === 'GET /v1/agendas/:id').length,
    );
  });

  test('a daemon with no item list gives the page as it was', async () => {
    const page = await agendaAll(world(SIX).client, options());
    expect(page).not.toContain('on no topic');
  });
});

describe('the verb', () => {
  function run(env: Record<string, string>, client: PluginClient, deadlineNow = false) {
    const out: string[] = [];
    const err: string[] = [];
    const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
    const half = cli.build?.({
      manifest,
      client,
      io,
      env,
      readText: async () => '',
      clock: { now: () => ({}) as never, nowMs: () => NOW },
      sleep: async (_delay, signal) =>
        await new Promise<void>((resolve, reject) => {
          if (deadlineNow) resolve();
          signal?.addEventListener('abort', () => reject(new Error('stopped')));
        }),
    });
    if (half === undefined) throw new Error('missing CLI half');
    const verb = (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[
      'agenda all'
    ];
    return {
      out,
      err,
      go: async () => await (verb as (invocation: VerbInvocation) => Promise<number>)({ args: [], options: {} }),
    };
  }

  test('is declared, prints the page and exits 0', async () => {
    expect((manifest.actions?.cli ?? []).some(entry => entry.verb === 'agenda all')).toBe(true);
    const { client } = world(SIX);
    const { out, err, go } = run({ FY_SESSION_ID: ME }, {
      call: async (route, init) => await client.call(route, init as never),
      subscribe: () => () => {},
    } as PluginClient);
    expect(await go()).toBe(0);
    expect(err).toEqual([]);
    expect(out.join('')).toContain('the owner replied, your turn');
  });

  test('a daemon that never answers is given up on at the deadline: exit 1, and the reads are aborted', async () => {
    let aborted = false;
    const silent = run(
      { FY_SESSION_ID: ME },
      {
        call: (_route: string, init?: { signal?: AbortSignal }) =>
          new Promise(() => {
            init?.signal?.addEventListener('abort', () => (aborted = true));
          }),
        subscribe: () => () => {},
      } as unknown as PluginClient,
      true,
    );
    expect(await silent.go()).toBe(1);
    expect(silent.err.join('')).toContain('did not answer in time');
    expect(aborted).toBe(true);
  });

  test('a dead daemon is exit 1 with a sentence, and a helper reads its own page', async () => {
    const dead = run({ FY_SESSION_ID: ME }, {
      call: async () => {
        throw new Error('connect ECONNREFUSED');
      },
      subscribe: () => () => {},
    } as PluginClient);
    expect(await dead.go()).toBe(1);
    expect(dead.err.join('')).toContain('ECONNREFUSED');
    const helper = run({ FY_SESSION_ID: ME, FY_SUB_FERRET: '1' }, {
      call: async () => {
        throw new Error('never');
      },
      subscribe: () => () => {},
    } as PluginClient);
    expect(await helper.go()).toBe(0);
    expect(helper.out.join('')).toContain('your lead does');
    const owner = run({}, { call: async () => ({}), subscribe: () => () => {} } as PluginClient);
    expect(await owner.go()).toBe(1);
  });
});

describe('a question that is asked on another ferret’s item', () => {
  test('is named with it, so that it is not asked again; nothing that another ferret has open is on the page', async () => {
    const options = { ferret: ME, helper: false, nowMs: NOW, signal: new AbortController().signal };
    const standing = [{ id: 'A23', title: 'Rent of\nthe cold room', with: 'A17', of: 'zoe' }];
    const text = await agendaAll(world([], undefined, { standing }).client, options);
    expect(text).toContain('do not ask it again.\n  A23 «Rent of the cold room» stands with A17 of zoe');
    const plain = await agendaAll(world([]).client, options);
    expect(plain).not.toContain('stands with');
    expect(plain).not.toContain('Other ferrets');
  });
});

describe('items that stand on another ferret’s topic', () => {
  const pageOf = async (topics: Fake['topics'], own: Own[] = []): Promise<string> =>
    await agendaAll(world(topics, undefined, { own }).client, {
      ferret: ME,
      helper: false,
      nowMs: NOW,
      signal: new AbortController().signal,
    });
  const theirs = (n: number, waiting: Item['waiting'] = 'owner'): Item => ({
    id: `A${String(70 + n)}`,
    title: `Their question ${String(n)}`,
    waiting,
    whose: 'fx-birch',
  });

  test('on the lead’s page: whose they are and that there is nothing to do, never counted, never its turn', async () => {
    const page = await pageOf([
      {
        id: 'A5',
        title: 'Second shop',
        at: '2026-12-23T09:00:00.000Z',
        items: [
          { id: 'A6', title: 'My own question', waiting: 'owner' },
          theirs(9, 'ferret'),
          ...[1, 2, 3, 4, 5].map(n => theirs(n)),
        ],
      },
    ]);
    expect(page).toContain('1 open topic, 1 open item on them.');
    expect(page).toContain("    A71  fx-birch's, nothing for you to do: Their question 1");
    expect(page).toContain('…and 2 more of other ferrets: fy topic items T5');
    // Answered: it is that ferret's turn, so this page says nothing of it.
    expect(page).not.toContain('Their question 9');
    expect(page).not.toContain('your turn');
  });

  test('an item of no ferret is marked so, whatever its state: no turn of the lead, no count, and no "your turn" or "fy agenda done" beside it', async () => {
    const none = (n: number, waiting: Item['waiting']): Item => ({
      id: `A${String(80 + n)}`,
      title: `Nobody's question ${String(n)}`,
      waiting,
      noFerret: true,
    });
    const page = await pageOf([
      {
        id: 'A5',
        title: 'Second shop',
        at: '2026-12-23T09:00:00.000Z',
        items: [{ id: 'A6', title: 'My own question', waiting: 'owner' }, none(1, 'owner'), none(2, 'ferret')],
      },
    ]);
    expect(page).toContain('1 open topic, 1 open item on them.');
    expect(page).toContain("    A81  no ferret yet: Nobody's question 1");
    expect(page).toContain("    A82  no ferret yet: Nobody's question 2");
    expect(page).not.toContain('your turn');
    expect(page).not.toContain('waiting on YOU');
    expect(page).not.toContain('fy agenda done');
  });

  test('three of them are all named, and nothing speaks of more', async () => {
    const items = [1, 2, 3].map(n => theirs(n));
    const page = await pageOf([{ id: 'A5', title: 'Second shop', at: '2026-12-23T09:00:00.000Z', items }]);
    expect(page).toContain("    A73  fx-birch's, nothing for you to do: Their question 3");
    expect(page).not.toContain('more of other ferrets');
  });

  test('on the page of the ferret that made them: with the topic they stand on', async () => {
    const page = await pageOf(
      [],
      [
        { id: 'A71', title: 'Which till?', topic: 'A5', onTheirs: true },
        { id: 'A72', title: 'Which door?', topic: 'A5', onTheirs: true, answered: { said: 'oak' } },
        { id: 'A73', title: 'On an own topic that was put away', topic: 'A8' },
      ],
    );
    expect(page).toContain('1 open item on no topic of yours');
    expect(page).toMatch(/A71 {2}Which till\? .*· on T5/u);
    expect(page).toMatch(/A72 {2}Which door\? · on T5 .*his answer: choice "oak"/u);
    expect(page).not.toContain('put away');
  });
});
