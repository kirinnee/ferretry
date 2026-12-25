/** An item raised with words, through the real Asks and the real UL: kept, served, damaged alone, and simply absent when UL is off. */
import { describe, expect, test } from 'bun:test';
import { AgendaContext } from '@ferretry/core-asks/contract';
import asks from '@ferretry/core-asks/daemon';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { type ShownWord, WORDS } from '../../contract/index.ts';
import ul from '../../daemon/index.ts';
import { as, gateStanding } from '../support/callers.ts';

const FERRET = 'f-own';
/** Stands for Ferrets: the one ferret of this machine, nobody's helper. */
const ferrets = implementDaemon(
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

const world = async (withUl: boolean) =>
  await testHost({
    plugins: withUl ? [asks, ferrets, ul] : [asks, ferrets],
    gate: gateStanding,
    fakes: { gate: new FakeGate() },
    everyDirectory: true,
  });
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
      terms: [{ term: 'NAS', meaning: 'The disk at home' }],
    },
  });
  expect([added.status, added.body.slice(0, 200)]).toEqual([200, expect.any(String)]);
  const answer = added.json<{ items: { id: string; subject: string }[]; warnings?: string[] }>();
  const id = answer.items.find(item => item.subject === subject)?.id;
  if (id === undefined) throw new Error(`not raised: ${added.body.slice(0, 600)}`);
  return {
    id,
    unexplained: (answer.warnings ?? []).filter(line => line.startsWith('unexplained capitals')),
  };
};

describe('the words an item is raised with', () => {
  test('are kept beside the item, served to its page, and a damaged file takes only its own words', async () => {
    const host = await world(true);
    const first = await raise(host, 'Which disk do we buy?');
    const second = await raise(host, 'Which photos do we keep there?');
    expect([first.unexplained, second.unexplained]).toEqual([[], []]);
    const read = async (id: string) => await host.request('GET', `/v1/ul/words/item/${id}`);
    expect((await read(first.id)).json<{ words: ShownWord[] }>().words).toEqual([
      { term: 'NAS', meaning: 'The disk at home', from: 'item' },
    ]);
    host.state('ul').plant(WORDS, '{ not json', `item-${first.id}`);
    expect((await read(first.id)).status).toBe(503);
    expect((await host.request('PUT', `/v1/ul/words/item/${first.id}`, { body: { remove: ['NAS'] } })).status).toBe(
      503,
    );
    expect(host.state('ul').raw(WORDS, `item-${first.id}`)).toBe('{ not json');
    expect((await read(second.id)).status).toBe(200);
    await host.stop();
  });

  test('with UL off the item is raised all the same, and its ferret is told that the word is not explained', async () => {
    const host = await world(false);
    const { id, unexplained } = await raise(host, 'Which disk do we buy?');
    expect(id).toMatch(/^A\d+$/u);
    expect(unexplained).toHaveLength(1);
    await host.stop();
  });
});
