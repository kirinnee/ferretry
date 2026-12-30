/** An item raised through the real Asks, its words kept and served by the real UL: kept, damaged alone, and absent when UL is off. */
import { describe, expect, test } from 'bun:test';
import { AgendaContext } from '@ferretry/core-asks/contract';
import asks from '@ferretry/core-asks/daemon';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon, type PluginClient } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { type ShownWord, UlSpaces, WORDS } from '../../contract/index.ts';
import topics from '@ferretry/plugin-topics/daemon';
import cli from '../../cli/index.ts';
import ul from '../../daemon/index.ts';
import { readFileSync } from 'node:fs';
import { as, gateStanding } from '../support/callers.ts';

const FERRET = 'f-own';

/** Stands for Ferrets in the hook Asks asks it: the one ferret of this machine, nobody's helper. */
const standIn = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Ferrets',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: AgendaContext, key: 'ferrets' }] },
  }),
  {
    build: () => ({
      hooks: {
        'agenda.context:ferrets': {
          has: async () => true,
          leadOf: async () => undefined,
          addressOf: async (id: string) => id,
          get: async (id: string) => ({
            id,
            origin: 'human',
            mode: 'interactive',
            updatedAt: '2026-01-01T00:00:00.000Z',
            live: true,
          }),
          all: async () => [FERRET],
        } as never,
      },
    }),
  },
);

const world = async (withUl: boolean) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: FERRET as never });
  return await testHost({
    plugins: withUl ? [asks, topics, standIn, ul] : [asks, standIn],
    gate: gateStanding,
    fakes: { gate: new FakeGate(), ferrets },
    everyDirectory: true,
  });
};
const raise = async (host: Awaited<ReturnType<typeof world>>, subject: string) => {
  const added = await host.request('POST', `/v1/ferrets/${FERRET}/agenda`, {
    headers: { ...as(`ferret/${FERRET}`).headers, 'x-fy-request-id': `raise-${subject.length}` },
    body: {
      action: 'add',
      subject,
      why: 'The NAS is full.',
      howToResolve: 'Pick one.',
      premise: 'The NAS holds the photos.',
      ask: { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] },
    },
  });
  expect([added.status, added.body.slice(0, 200)]).toEqual([200, expect.any(String)]);
  const id = added
    .json<{ items: { id: string; subject: string }[] }>()
    .items.find(item => item.subject === subject)?.id;
  if (id === undefined) throw new Error(`not raised: ${added.body.slice(0, 600)}`);
  return id;
};
const NAS = { term: 'NAS', meaning: 'The disk at home' };

describe('the words of an item through the real Asks', () => {
  test('are kept beside the item, served to its page, and a damaged file takes only its own words', async () => {
    const host = await world(true);
    const first = await raise(host, 'Which disk do we buy?');
    const second = await raise(host, 'Which photos do we keep there?');
    const read = async (id: string) => await host.request('GET', `/v1/ul/words/item/${id}`);
    expect(
      (await host.request('PUT', `/v1/ul/words/item/${first}`, { ...as(`ferret/${FERRET}`), body: { set: [NAS] } }))
        .status,
    ).toBe(200);
    expect((await read(first)).json<{ words: ShownWord[] }>().words).toEqual([{ ...NAS, from: 'item' }]);
    host.state('ul').plant(WORDS, '{ not json', `item-${first}`);
    expect((await read(first)).status).toBe(503);
    expect((await host.request('PUT', `/v1/ul/words/item/${first}`, { body: { remove: ['NAS'] } })).status).toBe(503);
    expect(host.state('ul').raw(WORDS, `item-${first}`)).toBe('{ not json');
    expect((await read(second)).status).toBe(200);
    await host.stop();
  });

  test('with UL off the item is raised all the same and nothing answers at the words', async () => {
    const host = await world(false);
    const id = await raise(host, 'Which disk do we buy?');
    expect(id).toMatch(/^A\d+$/u);
    expect((await host.request('GET', `/v1/ul/words/item/${id}`)).status).toBe(404);
    await host.stop();
  });
});

/** The very line a lead is told in a text, with its example id put right: `fy ul set A12 "WORD|other name=meaning"`. */
const lineOf = (text: string, id: string): string[] => {
  const found = readFileSync(new URL(`../../instructions/${text}.md`, import.meta.url), 'utf8').match(
    /`fy ul set ([AT]12) "([^"]+)"`/u,
  );
  if (found?.[1] === undefined || found[2] === undefined) throw new Error(`no command line in ${text}.md`);
  return [id, found[2]];
};

/** The program `fy ul`, built over the real daemon of this host: every route it names is requested as the ferret. */
const program = (host: Awaited<ReturnType<typeof world>>) => {
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: { params: Record<string, string>; body?: unknown }) => {
      const [method = 'GET', path = ''] = route.split(' ');
      const response = await host.request(
        method,
        path.replace(':kind', init.params.kind ?? '').replace(':id', init.params.id ?? ''),
        {
          ...as(`ferret/${FERRET}`),
          ...(init.body === undefined ? {} : { body: init.body }),
        },
      );
      if (response.status >= 400) throw new ApiError(response.status, response.body, 'refused');
      return response.json();
    },
  } as unknown as PluginClient;
  const half = cli.build?.({
    client,
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
  } as never);
  if (half === undefined) throw new Error('no cli half');
  const run = async (verb: 'ul show' | 'ul set', args: string[]) =>
    await half.verbs[verb]({ args, options: {} } as never);
  return { run, out, err };
};

describe('fy ul through the real Asks, Topics and UL', () => {
  test('the line of the topic text sets a word on a topic, and fy ul show prints it; the item text does the same on an item', async () => {
    const host = await world(true);
    const made = await host.request('POST', '/v1/topics', {
      headers: { ...as(`ferret/${FERRET}`).headers, 'x-fy-request-id': 'topic-1' },
      body: { topic: { title: 'Bees', premise: 'The owner asked how the bees go on.', context: '', tabs: [] } },
    });
    expect([made.status, made.body.slice(0, 200)]).toEqual([200, expect.any(String)]);
    const topic = made.json<{ id: string }>().id;
    const item = await raise(host, 'Which disk do we buy?');
    const fy = program(host);

    // A topic is written T12 and kept under the ask number A12: the line is the one the text gives, with the real number.
    const [, topicWord = ''] = lineOf('topic', '');
    expect(await fy.run('ul set', [`T${topic.slice(1)}`, topicWord])).toBe(0);
    expect(await fy.run('ul show', [`#T${topic.slice(1)}`])).toBe(0);
    expect(fy.err).toEqual([]);
    expect(fy.out.at(-1)).toBe('WORD: meaning\n');
    expect((await host.request('GET', `/v1/ul/words/topic/${topic}`)).json<{ words: ShownWord[] }>().words).toEqual([
      { term: 'WORD', aliases: ['other name', 'WORDs', 'other names'], meaning: 'meaning', from: 'topic' },
    ]);
    expect(host.state('ul').raw(WORDS, `topic-${topic}`)).toContain('WORD');

    const [, itemWord = ''] = lineOf('item', '');
    expect(await fy.run('ul set', [item, itemWord])).toBe(0);
    expect(await fy.run('ul show', [`^${item}`])).toBe(0);
    expect(fy.out.at(-1)).toBe('WORD: meaning\n');
    expect(host.state('ul').raw(WORDS, `item-${item}`)).toContain('WORD');
    await host.stop();
  });
});

/** A plugin that knows the parts of a project, as ddd does, without being it: it contributes names to `ul.spaces` and counts the questions. */
const contributor = (names: () => readonly string[], asked: { kind: string; id: string }[]) =>
  implementDaemon(
    definePlugin({
      id: 'contexts',
      title: 'Contexts',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: UlSpaces }] },
    }),
    {
      build: () => ({
        hooks: {
          'ul.spaces': () => [
            {
              id: 'contexts',
              item: {
                names: async (thing: { kind: string; id: string }) => {
                  asked.push(thing);
                  return names();
                },
              },
            },
          ],
        } as never,
      }),
    },
  );

const GARDEN = {
  id: 'garden',
  path: '/work/garden',
  repos: [{ path: 'api', commonDirectories: ['/work/garden/api/.git'] }],
};
const projectsPort = {
  ownershipOfFolder: async (folder: string) =>
    folder === '/work/garden/api'
      ? { project: GARDEN, commonDirectory: '/work/garden/api/.git' }
      : { project: undefined, commonDirectory: undefined },
  find: async (id: string) => (id === 'garden' ? GARDEN : undefined),
};
const REPO_FILE = 'parts:\n  orders:\n    basket:\n      desc: What a customer has picked, in the api.\n';
const PROJECT_FILE =
  "language:\n  seedling:\n    desc: A young plant.\n  bed:\n    desc: A strip of earth.\nparts:\n  Orders:\n    seedling:\n      desc: A tray on an order.\n    basket:\n      desc: The project's basket.\n";

/** The real Asks, Topics and UL on one host, a ferret of the garden project's api repository, and the files of the project. */
const partsWorld = async (plugins: readonly unknown[]) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: FERRET as never, folder: '/work/garden/api' });
  ferrets.add({ id: 'f-other' as never, folder: '/elsewhere' });
  const host = await testHost({
    plugins: plugins as never,
    gate: gateStanding,
    fakes: { gate: new FakeGate(), ferrets },
    uses: { projects: projectsPort },
    everyDirectory: true,
  });
  host.putRoot('project-files', '/work/garden/UL.yaml', PROJECT_FILE);
  host.putRoot('project-files', '/work/garden/api/UL.yaml', REPO_FILE);
  return host;
};
const wordsOf = async (host: Awaited<ReturnType<typeof partsWorld>>, id: string, by = FERRET) =>
  await host.request('GET', `/v1/ul/words/item/${id}`, { ...as(`ferret/${by}`) });
const terms = (answer: { json<T>(): T }) =>
  answer.json<{ words: ShownWord[] }>().words.map(word => [word.term, word.meaning, word.from, word.space ?? null]);

describe('the words of a part of a project, through the real host', () => {
  test('UL and a plugin that names parts, both on: item, the part (repository file, then project folder), the project; the part wins its word', async () => {
    const asked: { kind: string; id: string }[] = [];
    const host = await partsWorld([asks, topics, standIn, ul, contributor(() => ['Orders'], asked)]);
    const id = await raise(host, 'Which disk do we buy?');
    const answer = await wordsOf(host, id);
    expect(answer.status).toBe(200);
    expect(terms(answer)).toEqual([
      ['basket', 'What a customer has picked, in the api.', 'project', 'orders'],
      ['seedling', 'A tray on an order.', 'project', 'Orders'],
      ['bed', 'A strip of earth.', 'project', null],
    ]);
    expect(asked).toEqual([{ kind: 'item', id }]);
    await host.stop();
  });

  test('UL alone: a read is what it was, the words of the whole project only', async () => {
    const host = await partsWorld([asks, topics, standIn, ul]);
    const id = await raise(host, 'Which disk do we buy?');
    expect(terms(await wordsOf(host, id))).toEqual([
      ['seedling', 'A young plant.', 'project', null],
      ['bed', 'A strip of earth.', 'project', null],
    ]);
    await host.stop();
  });

  test('the plugin that names parts, alone: UL is off, nothing answers, and nobody is asked', async () => {
    const asked: { kind: string; id: string }[] = [];
    const host = await partsWorld([asks, standIn, contributor(() => ['Orders'], asked)]);
    const id = await raise(host, 'Which disk do we buy?');
    expect((await wordsOf(host, id)).status).toBe(404);
    expect(asked).toEqual([]);
    await host.stop();
  });

  test('rights first: a ferret with no right to the item hears "not there" and the contributor is never asked; the owner of the item is asked once per read', async () => {
    const asked: { kind: string; id: string }[] = [];
    const host = await partsWorld([asks, topics, standIn, ul, contributor(() => ['Orders'], asked)]);
    const id = await raise(host, 'Which disk do we buy?');
    expect((await wordsOf(host, id, 'f-other')).status).toBe(404);
    expect(asked).toEqual([]);
    expect((await wordsOf(host, id)).status).toBe(200);
    expect(asked).toHaveLength(1);
    await host.stop();
  });

  test('a contributor that begins to name a part later is heard at the next read, and one that names none leaves the words as they were', async () => {
    const asked: { kind: string; id: string }[] = [];
    let names: readonly string[] = [];
    const host = await partsWorld([asks, topics, standIn, ul, contributor(() => names, asked)]);
    const id = await raise(host, 'Which disk do we buy?');
    expect(terms(await wordsOf(host, id)).map(word => word[0])).toEqual(['seedling', 'bed']);
    names = ['Orders'];
    expect(terms(await wordsOf(host, id)).map(word => word[0])).toEqual(['basket', 'seedling', 'bed']);
    await host.stop();
  });
});
