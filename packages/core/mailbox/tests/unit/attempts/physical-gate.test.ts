import { expect, test } from 'bun:test';
import type {
  FerretHarness,
  FerretsApi,
  TailDeliveryRequest,
  HarnessDeliveryFailure,
} from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import { createTailDelivery } from '../../../daemon/tail-delivery.ts';
import { ledgerDelivery } from '../../../daemon/lib/attempts/executor.ts';
import { flush, rig, send } from './support.ts';

const request: TailDeliveryRequest = {
  ferretId: 'f1',
  sendId: 'invented-send',
  n: 1,
  channel: 'typed',
  text: 'Invented words.',
};

function world() {
  const events: string[] = [];
  let identity: string | undefined = 'invented-process-a';
  let failure: HarnessDeliveryFailure | undefined;
  let claims = 0;
  let physical = 0;
  let held = false;
  let duringChecks: (() => void) | undefined;
  let failClaim = false;
  const started = new Set<string>();
  const bound = {
    processIdentity: async () => {
      expect(held).toBe(true);
      events.push('identity');
      return identity;
    },
    observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
    deliver: async ({ beforeWrite }: { beforeWrite?: () => Promise<void> }) => {
      events.push('pane checks');
      duringChecks?.();
      if (failure !== undefined) return err(failure);
      await beforeWrite?.();
      expect(held).toBe(true);
      events.push('bytes');
      physical += 1;
      return ok('turn-started');
    },
    sendProtocol: async () => {
      expect(held).toBe(true);
      physical += 1;
      events.push('protocol');
      return { outcome: 'handed' };
    },
  } as unknown as FerretHarness;
  const ferrets = {
    harness: async () => bound,
    exclusive: async (_id: string, work: () => Promise<unknown>) => {
      held = true;
      try {
        return await work();
      } finally {
        held = false;
      }
    },
  } as unknown as Pick<FerretsApi, 'harness' | 'exclusive'>;
  const make = () =>
    ledgerDelivery({
      owns: async () => true,
      open: async () => ({
        canExecute: async value => !started.has(value.sendId),
        claimExecution: async value => {
          expect(held).toBe(true);
          if (failClaim) throw new Error('invented disk failure');
          if (started.has(value.sendId)) return false;
          started.add(value.sendId);
          claims += 1;
          events.push('started committed');
          return true;
        },
      }),
      delivery: beforePhysical =>
        createTailDelivery({
          ferrets,
          beforePhysical,
          expectedProcess: async () => 'invented-process-a',
          claude: {
            connected: () => true,
            push: () => {
              expect(held).toBe(true);
              expect(claims).toBe(1);
              physical += 1;
              events.push('push');
            },
            claimedAt: () => undefined,
            withdraw: () => 'withdrawn',
          },
          sleep: async () => {
            expect(held).toBe(false);
            events.push('claim wait outside lane');
          },
          claimWaitMs: 1,
        }),
    });
  return {
    make,
    events,
    claims: () => claims,
    physical: () => physical,
    identity: (value: string | undefined) => {
      identity = value;
    },
    failure: (value: HarnessDeliveryFailure) => {
      failure = value;
    },
    duringChecks: (work: () => void) => {
      duringChecks = work;
    },
    failClaim: () => {
      failClaim = true;
    },
  };
}

test('typed identity and pane checks precede the durable claim and message bytes', async () => {
  const w = world();
  const delivery = w.make();
  expect(await delivery.deliver(request)).toEqual({ result: 'acked' });
  expect(w.events).toEqual(['identity', 'pane checks', 'identity', 'started committed', 'bytes']);
  expect(await delivery.deliver(request)).toEqual({ result: 'acked' });
  expect(await w.make().deliver(request)).toMatchObject({ result: 'unknown' });
  expect(w.claims()).toBe(1);
  expect(w.physical()).toBe(1);
});

for (const identity of ['invented-process-b', undefined])
  for (const channel of ['typed', 'mcp-channel', 'app-server'] as const)
    test(`a ${channel} hand for a different or unknown process refuses before any claim`, async () => {
      const w = world();
      w.identity(identity);
      expect(await w.make().deliver({ ...request, channel })).toMatchObject({ result: 'refused' });
      expect(w.claims()).toBe(0);
      expect(w.physical()).toBe(0);
    });

for (const failure of [
  { refused: 'not_ready', why: 'dialog' },
  { refused: 'composer_occupied', draft: 'Invented draft.' },
  { refused: 'composer_unreadable' },
] as const)
  test(`a pane refusal leaves the started mark absent: ${failure.refused}`, async () => {
    const w = world();
    w.failure(failure);
    expect(await w.make().deliver(request)).toMatchObject({ result: 'refused' });
    expect(w.claims()).toBe(0);
    expect(w.physical()).toBe(0);
  });

test('the identity is rechecked at the final write point', async () => {
  const w = world();
  w.duringChecks(() => w.identity('invented-process-b'));
  expect(await w.make().deliver(request)).toMatchObject({ result: 'refused' });
  expect(w.claims()).toBe(0);
  expect(w.physical()).toBe(0);
});

for (const channel of ['typed', 'app-server', 'mcp-channel'] as const)
  test(`a failed durable start cannot execute ${channel}`, async () => {
    const w = world();
    w.failClaim();
    expect(await w.make().deliver({ ...request, channel })).toMatchObject({ result: 'unknown' });
    expect(w.physical()).toBe(0);
  });

test('MCP check and push use the lane, while waiting for its claim releases it', async () => {
  const w = world();
  expect(await w.make().deliver({ ...request, channel: 'mcp-channel' })).toMatchObject({ result: 'refused' });
  expect(w.events).toEqual(['identity', 'started committed', 'push', 'claim wait outside lane']);
});

test('the protocol start is claimed inside the same lane before dispatch', async () => {
  const w = world();
  expect(await w.make().deliver({ ...request, channel: 'app-server' })).toEqual({ result: 'acked' });
  expect(w.events).toEqual(['identity', 'started committed', 'protocol']);
});

test('an unreadable hand identity stays prepared; its first successful read is saved with the original hand time', async () => {
  let identity: string | undefined;
  const f = rig({ processIdentity: async () => identity });
  await send(f, 'invented-send', ['typed']);
  expect(f.port.requests).toHaveLength(0);
  expect((await f.ledger.status('invented-send'))?.state).toBe('held');
  identity = 'invented-process-a';
  await f.ledger.recover();
  const handed = f.port.requests[0]!.attempt;
  expect(handed).toMatchObject({ processIdentity: identity, handedAt: handed.at });
  await f.clock.advance(10);
  f.port.settle(f.port.requests[0]!, { result: 'acked' });
  await flush();
  expect((await f.store.get('invented-send'))?.attempts[0]?.handedAt).toBe(handed.at);
  f.ledger.dispose();
});
