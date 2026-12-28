import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { stopRoutes } from '../../daemon/adapters/stop-routes.ts';
import { StateStops } from '../../daemon/adapters/stops-store.ts';
import { EMPTY_STOPS } from '../../contract/stops-state.ts';
import type { StopLadderService } from '../../daemon/lib/stop-ladder-service.ts';
import { fakeKernel } from '../support/kernel.ts';

const call = (credential: CallContext['credential'], body: unknown = {}, actor = 'admin-ui'): CallContext => ({
  credential,
  actor: actor as CallContext['actor'],
  params: new Map(),
  request: { text: async () => JSON.stringify(body) } as CallContext['request'],
});
const owner = { kind: 'authenticated', tokenClass: 'admin' } as const;
const ferret = {
  kind: 'authenticated',
  tokenClass: 'ferret',
  ferret: 'f-lead',
} as unknown as CallContext['credential'];
const connector = { kind: 'authenticated', tokenClass: 'connector' } as unknown as CallContext['credential'];

function rig() {
  const acks: unknown[] = [];
  const ladder = {
    ack: async (request: unknown, who: unknown) => {
      acks.push({ request, who });
      return { taken: [1], refused: [] };
    },
    list: async () => [{ id: 1, sentence: 'x' }],
  } as unknown as Pick<StopLadderService, 'ack' | 'list'>;
  return { routes: stopRoutes(ladder), acks };
}

const body = { numbers: [1], outcome: 'handled', words: 'I took it over' };

test('the owner answers a stop and a ferret answers as itself, whatever it says about who it is', async () => {
  const { routes, acks } = rig();
  const ack = routes['POST /v1/warden/stops/ack']!;
  expect(JSON.parse((await ack(call(owner, body))).body)).toEqual({ taken: [1], refused: [] });
  await ack(call(ferret, { ...body, outcome: 'needs-owner', amountUsd: 5 }, 'ferret:f-lead'));
  expect(acks).toEqual([
    { request: { numbers: [1], outcome: 'handled', words: 'I took it over' }, who: { kind: 'owner' } },
    {
      request: { numbers: [1], outcome: 'needs-owner', words: 'I took it over', amountUsd: 5 },
      who: { kind: 'ferret', id: 'f-lead' },
    },
  ]);
});

test('no credential and a connector are not callers; a bad body is refused before the ladder sees it', async () => {
  const { routes, acks } = rig();
  const ack = routes['POST /v1/warden/stops/ack']!;
  await expect(ack(call(undefined, body))).rejects.toMatchObject({ status: 403 });
  await expect(ack(call(connector, body))).rejects.toMatchObject({ status: 403 });
  await expect(ack(call(owner, { numbers: [], outcome: 'handled', words: 'x' }))).rejects.toMatchObject({
    status: 400,
  });
  expect(acks).toEqual([]);
});

test('only the owner reads the open points', async () => {
  const { routes } = rig();
  const list = routes['GET /v1/warden/stops']!;
  expect(JSON.parse((await list(call(owner))).body)).toEqual({ stops: [{ id: 1, sentence: 'x' }] });
  await expect(list(call(ferret, {}, 'ferret:f-lead'))).rejects.toMatchObject({ status: 403 });
  await expect(list(call(undefined))).rejects.toMatchObject({ status: 403 });
});

test('the open points are written to state/warden/stops.json and read back; nothing stored reads as the empty file', async () => {
  const { kernel } = fakeKernel();
  const store = new StateStops(kernel.state);
  expect(await store.read()).toBeUndefined();
  await store.write({ ...EMPTY_STOPS, next: 4 } as never);
  expect(await store.read()).toMatchObject({ next: 4 });
});
