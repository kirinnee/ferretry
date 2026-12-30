import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { Contribution, FerretId } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import { type SpaceNames, UlSpaces } from '@ferretry/plugin-ul/contract';
import ul from '@ferretry/plugin-ul/daemon';
import daemon from '../../../daemon/index.ts';
import { as, gateStanding } from '../../support/callers.ts';
import { SHOP } from '../../support/shop.ts';

const OWN = 'f-own' as FerretId;

/** A stand-in for what UL does with the hook: it offers `ul.spaces` and lets the test ask the contributors, as UL does for a text. */
const asker = () => {
  let ask: () => readonly Contribution<SpaceNames>[] = () => [];
  const plugin = implementDaemon(
    definePlugin({
      id: 'ul-standin',
      title: 'UL stand-in',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { offers: [{ hook: UlSpaces }] },
    }),
    {
      build: ({ hooks }) => {
        ask = () => hooks.contributions(UlSpaces);
        return {};
      },
    },
  );
  return {
    plugin,
    names: async (kind: 'task' | 'item' | 'topic', id: string) =>
      (await Promise.all(ask().map(async source => await source.item.names({ kind, id })))).flat(),
    sources: () => ask().map(source => source.id),
  };
};

const world = async (plugins: 'ddd alone' | 'ul alone' | 'ddd and ul' | 'ddd and the door' | 'the door alone') => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: OWN });
  const board = fakeBoard();
  const made = await board.create('owner', {
    kind: 'feature',
    title: 'Show the delivery day',
    ask: { text: 'show the delivery day', source: 'owner' },
    summary: '',
    premise: '',
    context: '',
    terms: [],
    brief: '',
    howToTest: '',
    parent: null,
    assignee: OWN,
    dependsOn: [],
    files: [],
    docs: [],
  });
  if (!made.ok) throw new Error('setup');
  const standIn = asker();
  const host = await testHost({
    plugins:
      plugins === 'ddd alone'
        ? [daemon]
        : plugins === 'ul alone'
          ? [ul]
          : plugins === 'ddd and ul'
            ? [daemon, ul]
            : plugins === 'the door alone'
              ? [standIn.plugin]
              : [daemon, standIn.plugin],
    gate: gateStanding,
    fakes: { asks: new StubAsksV2Store().view('ddd'), ferrets },
    uses: { board },
  });
  host.putRoot('work', 'CONTEXTS.yaml', SHOP);
  return { host, standIn, id: made.value.id };
};

describe('ddd beside UL, through the real host', () => {
  test('ddd alone, with no UL anywhere: it starts, serves, and nobody is asked for names', async () => {
    const { host, id } = await world('ddd alone');
    expect((await host.request('GET', '/v1/ddd/contexts', as(`ferret/${OWN}`))).status).toBe(200);
    const put = await host.request('PUT', `/v1/ddd/marks/${id}`, {
      ...as(`ferret/${OWN}`),
      body: { contexts: ['orders'] },
    });
    expect(put.status).toBe(200);
    await host.stop();
  });

  test('UL alone, with no ddd: it starts and serves', async () => {
    const { host } = await world('ul alone');
    expect((await host.request('GET', '/v1/ul/words/item/A1', as(`ferret/${OWN}`))).status).not.toBe(500);
    await host.stop();
  });

  test('the door with nobody at it: no contributor, no names', async () => {
    const { host, standIn } = await world('the door alone');
    expect(standIn.sources()).toEqual([]);
    expect(await standIn.names('task', 'F1')).toEqual([]);
    await host.stop();
  });

  test('ddd and UL both on: each starts and serves, and a mark is set beside UL as before', async () => {
    const { host, id } = await world('ddd and ul');
    expect((await host.request('GET', '/v1/ul/words/item/A1', as(`ferret/${OWN}`))).status).not.toBe(500);
    const put = await host.request('PUT', `/v1/ddd/marks/${id}`, {
      ...as(`ferret/${OWN}`),
      body: { contexts: ['orders'] },
    });
    expect(put.status).toBe(200);
    expect((await host.request('GET', '/v1/ul/words/item/A1', as(`ferret/${OWN}`))).status).not.toBe(500);
    await host.stop();
  });

  test('ddd at the door: it contributes the names of its mark, and a restart (ddd off, then on again) keeps them', async () => {
    const { host, standIn, id } = await world('ddd and the door');
    expect(standIn.sources()).toEqual(['ddd']);
    expect(await standIn.names('task', id)).toEqual([]);
    const put = await host.request('PUT', `/v1/ddd/marks/${id}`, {
      ...as(`ferret/${OWN}`),
      body: { contexts: ['orders'] },
    });
    expect(put.status).toBe(200);
    expect(await standIn.names('task', id)).toEqual(['Orders']);
    const again = await host.restart();
    expect(standIn.sources()).toEqual(['ddd']);
    expect(await standIn.names('task', id)).toEqual(['Orders']);
    await again.stop();
  });
});
