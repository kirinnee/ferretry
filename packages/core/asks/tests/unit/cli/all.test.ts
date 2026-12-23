import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import { agendaAll } from '../../../cli/lib/all.ts';
import manifest from '../../../manifest.ts';
import { humanItem, snapshot } from './fixtures.ts';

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
  waiting: 'owner' | 'ferret';
  action?: string;
  answer?: { effect: string; choice?: string; text?: string };
}

function world(
  topics: Fake['topics'],
  board: Fake['board'] = snapshot([], { sessionId: ME }),
): { client: AllClient; calls: string[] } {
  const calls: string[] = [];
  const client: AllClient = {
    call: async (route, request) => {
      calls.push(route);
      if (route === 'GET /v1/ferrets/:ferretId/agenda') return board;
      if (route === 'GET /v1/topics')
        return {
          rows: topics.map(topic => ({ id: topic.id, title: topic.title, state: 'open', raiser: topic.from ?? ME })),
        };
      if (route === 'GET /v1/topics/:id') {
        const topic = topics.find(each => each.id === request?.params?.id);
        return {
          topic: {
            title: topic?.title,
            premise: 'a premise',
            context: '',
            tabs: [
              {
                id: 'status',
                title: 'Status',
                type: 'markdown',
                body: `# Status\n\n${topic?.first ?? 'On track.'}\nmore`,
              },
            ],
          },
          agendas: (topic?.items ?? []).map(item => ({
            id: item.id,
            title: item.title,
            state: 'open',
            waiting: item.waiting,
            action: item.action ?? 'choice',
            urgency: 1,
            at: '2026-12-23T20:00:00.000Z',
          })),
          updatedAt: topic?.at,
        };
      }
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
    items: [{ id: 'A112', title: 'Cut page 3?', waiting: 'owner' }],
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
    expect(page).toContain('6 open topics, 9 open items on them, 1 answered and waiting on YOU');
    expect(page).toMatch(/A107 {2}\[choice\] {2}ANSWERED, your turn/u);
    expect(page).toContain('his answer: choose "keep" "but only for a week"');
    expect(page).toContain('A110');
    expect(page).toContain('first page: On track.');
    expect(page).toContain('(30m ago)');
    // The topic that owes the ferret something comes first.
    expect(page.indexOf('A102')).toBeLessThan(page.indexOf('A101'));
    expect(page.indexOf('A101')).toBeLessThan(page.indexOf('A106'));
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(ALL_MAX_BYTES);
    expect(page).not.toContain('Not shown');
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
    const shown = (page.match(/^A1\d{3} {2}/gmu) ?? []).length;
    const hidden = Number(/Not shown: (\d+) topics with/u.exec(page)?.[1]);
    expect(shown).toBeGreaterThan(10);
    expect(shown + hidden).toBe(200);
    expect(page).toContain('`fy topic ls`');
  });

  test('a helper holds nothing: its lead does', async () => {
    const { client, calls } = world(SIX);
    const page = await agendaAll(client, options({ helper: true }));
    expect(page).toContain('you are a helper, and your lead holds them');
    expect(calls).toEqual([]);
  });

  test('a ferret with nothing is told how to start, not given an empty page', async () => {
    const { client } = world([]);
    const page = await agendaAll(client, options());
    expect(page).toContain('You hold no open topics or items');
  });

  test('old-kind items on no topic come after the topics, the same way', async () => {
    const { client } = world(SIX.slice(0, 1), snapshot([humanItem('A7', 'approve the deploy')], { sessionId: ME }));
    const page = await agendaAll(client, options());
    expect(page).toContain('1 old-kind item on no topic');
    expect(page.indexOf('Old-kind items (no topic):')).toBeGreaterThan(page.indexOf('A101'));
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

describe('the verb', () => {
  function run(env: Record<string, string>, client: PluginClient) {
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
          signal?.addEventListener('abort', () => reject(new Error('stopped')));
          void resolve;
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
    expect(out.join('')).toContain('ANSWERED, your turn');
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
    expect(helper.out.join('')).toContain('your lead holds them');
    const owner = run({}, { call: async () => ({}), subscribe: () => () => {} } as PluginClient);
    expect(await owner.go()).toBe(1);
  });
});
