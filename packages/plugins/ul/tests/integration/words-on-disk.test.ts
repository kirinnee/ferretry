/** An item raised through the real Asks, its words kept and served by the real UL: kept, damaged alone, and absent when UL is off. */
import { describe, expect, test } from 'bun:test';
import { AgendaContext } from '@ferretry/core-asks/contract';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import asks from '@ferretry/core-asks/daemon';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon, type PluginClient } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { UNFILED_PROJECT_ID } from '@ferretry/plugin-board/contract';
import { type ShownWord, WORDS } from '../../contract/index.ts';
import topics from '@ferretry/plugin-topics/daemon';
import cli from '../../cli/index.ts';
import { wordWorld } from '../../daemon/adapters/world.ts';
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

/** The world UL finds its places in, over the real Asks and a Projects and a Board that answer as a machine with one project would. */
describe('the world of UL: the real Asks, a project of one repository, a board of three tasks', () => {
  const garden = {
    id: 'garden',
    path: '/work/garden',
    repos: [{ path: 'api', commonDirectories: ['/work/garden/api/.git'] }],
  };
  const projects = {
    ownershipOfFolder: async (folder: string) =>
      folder === '/work/garden/api'
        ? { project: garden, commonDirectory: '/work/garden/api/.git' }
        : folder === '/work/garden/docs'
          ? { project: garden, commonDirectory: '/work/garden/docs/.git' }
          : { project: undefined, commonDirectory: undefined },
    find: async (id: string) => (id === 'garden' ? garden : undefined),
  };
  const cards: Record<string, unknown> = {
    K1: { projectId: 'garden', topic: { id: 'T1' }, work: {}, assignee: FERRET, owner: 'f-lead' },
    K2: { projectId: UNFILED_PROJECT_ID, work: { topic: { id: 'T2' } }, assignee: null, owner: FERRET },
    K3: { projectId: 'garden', work: {}, assignee: null, owner: null },
  };
  const board = { card: async (id: string) => cards[id] };

  test('an item, a topic, the topic of an item, a ferret of the project, of no project, and a project', async () => {
    const host = await world(true);
    const item = await raise(host, 'Which disk do we buy?');
    const made = await host.request('POST', '/v1/topics', {
      headers: { ...as(`ferret/${FERRET}`).headers, 'x-fy-request-id': 'topic-world' },
      body: { topic: { title: 'Bees', premise: 'The owner asked how the bees go on.', context: '', tabs: [] } },
    });
    const topic = made.json<{ id: string }>().id;
    const ferrets = new FakeFerrets();
    ferrets.add({ id: FERRET as never, folder: '/work/garden/api' });
    ferrets.add({ id: 'f-docs' as never, folder: '/work/garden/docs' });
    ferrets.add({ id: 'f-away' as never, folder: '/elsewhere' });
    ferrets.add({ id: 'f-lead' as never });
    const open = wordWorld({
      asks: host.provided(AsksPortV2, 'asks'),
      ferrets,
      projects: () => projects as never,
      board: () => board as never,
    });
    expect(await open.ask(item)).toMatchObject({ topic: false });
    expect(await open.ask(topic)).toMatchObject({ topic: true });
    expect(await open.ask('A9999')).toBeUndefined();
    expect(await open.topicOfItem(item)).toBeUndefined();
    // The ferret of the repository: the project and the repository row; of a folder whose common directory is no row: the project alone.
    expect(await open.projectOfFerret(FERRET)).toEqual({ project: 'garden', repo: 'api' });
    expect(await open.projectOfFerret('f-docs')).toEqual({ project: 'garden' });
    expect(await open.projectOfFerret('f-away')).toBeUndefined();
    expect(await open.projectOfFerret('f-nobody')).toBeUndefined();
    expect(await open.projectKnown('garden')).toBe(true);
    expect(await open.projectKnown('shed')).toBe(false);
    expect(open.mayTouch(FERRET, FERRET)).toBe(true);
    await host.stop();
  });

  test('a task: its topic from the card or from its work, its project unless it is unfiled, its ferret the assignee or else the owner', async () => {
    const host = await world(true);
    const open = wordWorld({
      asks: host.provided(AsksPortV2, 'asks'),
      ferrets: new FakeFerrets(),
      projects: () => projects as never,
      board: () => board as never,
    });
    expect(await open.task('K1')).toEqual({ topic: 'T1', project: 'garden', ferret: FERRET });
    expect(await open.task('K2')).toEqual({ topic: 'T2', ferret: FERRET });
    expect(await open.task('K3')).toEqual({ project: 'garden' });
    expect(await open.task('K9')).toBeUndefined();
    await host.stop();
  });

  test('with Projects and the Board off: no project of a ferret, every project is taken as known, no task', async () => {
    const host = await world(true);
    const ferrets = new FakeFerrets();
    ferrets.add({ id: FERRET as never, folder: '/work/garden/api' });
    const off = wordWorld({
      asks: host.provided(AsksPortV2, 'asks'),
      ferrets,
      projects: () => undefined,
      board: () => undefined,
    });
    expect(await off.projectOfFerret(FERRET)).toBeUndefined();
    expect(await off.projectKnown('anything')).toBe(true);
    expect(await off.task('K1')).toBeUndefined();
    await host.stop();
  });
});
