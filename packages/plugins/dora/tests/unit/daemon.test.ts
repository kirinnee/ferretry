import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ferret as ferretCaller, testHost } from '@ferretry/kernel/testing';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import { fakeUsage } from '@ferretry/plugin-usage/contract/testing';
import { type Weeks, WeeksSchema, type Wish, WishSchema } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';
import { BUILDER, builtTask, LEAD } from '../support/world.ts';

const PATH = '/v1/dora/tasks/F1';
const world = (board = {}) => {
  const ferrets = new FakeFerrets();
  for (const id of [LEAD, BUILDER]) ferrets.add({ id: id as FerretId });
  return {
    plugins: [daemon],
    fakes: { ferrets, asks: new StubAsksV2() },
    uses: {
      board: {
        ...fakeBoard(),
        family: async (id: string) => (id === 'F1' ? { task: builtTask('F1'), below: [], cut: false } : undefined),
        tasksOf: async () => ({ tasks: [], cut: false }),
        ...board,
      },
    },
  };
};

describe('the two routes', () => {
  test('a person reads the last weeks of a task’s project; a ferret does not', async () => {
    const card = async (id: string) => (id === 'F1' ? builtTask('F1') : undefined);
    const host = await testHost(world({ card, doneSince: async () => ({ tasks: [], cut: false }) }) as never);
    const answer = await host.request('GET', `${PATH}/weeks`);
    expect(answer.status).toBe(200);
    expect(WeeksSchema.parse(answer.json<Weeks>()).weeks).toHaveLength(8);
    expect((await host.request('GET', `${PATH}/weeks`, { as: ferretCaller('F1') })).status).toBe(403);
    expect((await host.request('GET', '/v1/dora/tasks/F2/weeks')).status).toBe(404);
    await host.stop();
  });

  test('a person reads a task’s wish; a ferret does not', async () => {
    const host = await testHost(world() as never);
    const answer = await host.request('GET', PATH);
    expect(answer.status).toBe(200);
    expect(WishSchema.parse(answer.json<Wish>())).toMatchObject({ task: 'F1', end: { kind: 'done' }, spend: null });
    expect((await host.request('GET', PATH, { as: ferretCaller('F1') })).status).toBe(403);
    expect((await host.request('GET', '/v1/dora/tasks/F2')).status).toBe(404);
    expect((await host.request('GET', '/v1/dora/tasks/none')).status).toBe(400);
    await host.stop();
  });

  test('with an older Usage beside it the clock is still said', async () => {
    const { uses, ...rest } = world();
    const host = await testHost({ ...rest, uses: { ...uses, usage: fakeUsage() } } as never);
    expect((await host.request('GET', PATH)).json<Wish>().notes.join(' ')).toContain('are not known');
    await host.stop();
  });

  test('a Board that cannot say what hangs below a task is named', async () => {
    const host = await testHost(world({ family: undefined }) as never);
    expect((await host.request('GET', PATH)).status).toBe(503);
    await host.stop();
  });
});

test('with Board off it rests: the route says so and nothing else changes', async () => {
  const { uses: _, ...rest } = world();
  const host = await testHost(rest as never);
  for (const path of [PATH, `${PATH}/weeks`]) {
    const answer = await host.request('GET', path);
    expect(answer.status).toBe(503);
    expect(JSON.stringify(answer.json())).toContain('Board is off');
  }
  await host.stop();
});

test('it is on by itself, needs no Usage and no Board to stand, stores nothing and runs nothing by itself', () => {
  expect(manifest.core).toBe(false);
  expect('startsOff' in manifest && manifest.startsOff === true).toBe(false);
  expect(Object.keys(manifest.needs)).toEqual(['ferrets', 'asks']);
  expect(Object.keys(manifest.uses)).toEqual(['board', 'usage']);
  expect(manifest.actions.routes.map(({ key }) => key)).toEqual([
    'GET /v1/dora/tasks/:taskId',
    'GET /v1/dora/tasks/:taskId/weeks',
  ]);
  expect(Object.keys(manifest.actions)).toEqual(['routes']);
});
