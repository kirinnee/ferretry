/**
 * The ask buzz is Access's (docs/notifications.md): the phone hears an ask that buzzes by itself — a card's ask, a notice
 * that asked for it (`fy notify --buzz`, urgency 2 or more) — once, with the Agenda plugin OFF (it is not in this host at
 * all). Asks is the v2 in-memory stub, `pushes` counts what the push service received (no network), and a "restart" is a new host on the same
 * ledger. Agenda sends no ask buzz (its own test), so with it on the phone still hears one.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  type AskFull,
  type AsksApiV2,
  AsksChangedV2,
  type OwnerDecision,
  type RaiseInput,
} from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { AskBuzzesFile, DevicesFile, PushFile } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const DEVICE = `fy_device_id_${'p'.repeat(22)}`;
const AT = '2026-11-10T09:00:00.000Z';

/** Access alone on the kernel's test host (no Agenda), one paired device with ONE push enrolment, and a counting push service. */
async function world(ledger?: string, change: (asks: AsksApiV2) => AsksApiV2 = asks => asks) {
  const store = new StubAsksV2Store();
  const asks = change(store.view('plugin-a'));
  const pushes: string[] = [];
  const host = await testHost({
    plugins: [daemon],
    fakes: { gate: new FakeGate(), asks },
    fetch: url => {
      pushes.push(url.href);
      return new Response(null, { status: 201 });
    },
  });
  hosts.push(host);
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const point = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const signing = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const spki = Buffer.from(await crypto.subtle.exportKey('spki', signing.publicKey)).toString('base64url');
  host.state('access').plant(
    DevicesFile,
    JSON.stringify({
      format: 1,
      daemonId: host.identity.daemonId,
      devices: [
        {
          id: DEVICE,
          daemonId: host.identity.daemonId,
          name: 'Phone',
          platform: 'browser',
          createdAt: AT,
          lastSeenAt: AT,
          publicKey: spki,
          grants: FULL_DEVICE_GRANTS,
        },
      ],
    }),
  );
  host.state('access').plant(
    PushFile,
    JSON.stringify({
      format: 1,
      subscriptions: [
        {
          id: 'push-aaaaaaaa-1111-4111-8111-111111111111',
          deviceId: DEVICE,
          deviceName: 'Phone',
          subscription: {
            endpoint: 'https://fcm.googleapis.com/send/abc',
            expirationTime: null,
            keys: {
              p256dh: Buffer.from(point).toString('base64url'),
              auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'),
            },
          },
          createdAt: AT,
          updatedAt: AT,
        },
      ],
    }),
  );
  if (ledger !== undefined) host.state('access').plant(AskBuzzesFile, ledger);
  return { host, asks, store, pushes };
}

let counter = 0;
/** One raise: a card's ask is about a task and raised by the daemon; a notice that asks for the phone has urgency 2. */
const raise = async (
  asks: AsksApiV2,
  entry: string,
  options: { card?: boolean; kind?: RaiseInput['kind']; urgency?: number } = {},
) => {
  counter += 1;
  return await asks.raise(
    {
      kind: options.kind ?? 'task',
      title: `Do ${entry}`,
      why: 'because',
      urgency: options.urgency ?? 1,
      about: options.card === true ? { kind: 'task', ref: 'F1' } : { kind: 'machine' },
      raisedBy: 'daemon',
    },
    { requestId: `buzz-${String(counter)}`, raiseKey: `test.${entry}.${String(counter)}` },
  );
};

const announce = async (host: TestHost, ask: string, times = 1) => {
  for (let i = 0; i < times; i += 1) host.emit(AsksChangedV2, { ask: ask as never });
  await host.settle();
};

describe('the ask buzz, with the Agenda plugin off', () => {
  test("a card's ask buzzes the owner's phone exactly once, however often it is announced", async () => {
    const { host, asks, pushes } = await world();
    const ref = await raise(asks, 'e1', { card: true });
    await announce(host, ref, 3);
    expect(pushes).toHaveLength(1);
    expect(host.state('access').files.get('ask-buzzes.jsonl')).toContain(`ask:${ref}`);
  });

  test('a notice that asked for the phone buzzes once; a quiet notice and an ordinary ask do not', async () => {
    const { host, asks, pushes } = await world();
    const loud = await raise(asks, 'e1', { kind: 'notice', urgency: 2 });
    const quiet = await raise(asks, 'e2', { kind: 'notice' });
    const plain = await raise(asks, 'e3');
    await announce(host, quiet);
    await announce(host, plain);
    expect(pushes).toHaveLength(0);
    await announce(host, loud, 2);
    expect(pushes).toHaveLength(1);
  });

  test('a closed ask never buzzes', async () => {
    const { host, asks, pushes } = await world();
    const ref = await raise(asks, 'e1', { card: true });
    await asks.close(ref, { reason: 'withdrawn' }, { requestId: 'close-1' });
    await announce(host, ref);
    expect(pushes).toHaveLength(0);
  });

  test('a change that names no ask is not a raise and buzzes nothing', async () => {
    const { host, asks, pushes } = await world();
    await raise(asks, 'e1', { card: true });
    host.emit(AsksChangedV2, {});
    await host.settle();
    expect(pushes).toHaveLength(0);
  });

  test('an ask the owner snoozed does not buzz', async () => {
    const { host, asks, store, pushes } = await world();
    const ref = await raise(asks, 'e1', { card: true });
    await store
      .view('agenda')
      .snooze(ref, { until: '2030-01-01T00:00:00.000Z' as never }, { requestId: 'snooze-1', by: 'host' });
    await announce(host, ref);
    expect(pushes).toHaveLength(0);
  });

  test('an ask that closes drops its key from the ledger, and the ledger a restart reads is what is still open', async () => {
    const { host, asks, pushes } = await world();
    const one = await raise(asks, 'e1', { card: true });
    const two = await raise(asks, 'e2', { card: true });
    await announce(host, one);
    await announce(host, two);
    expect(pushes).toHaveLength(2);
    await asks.close(one, { reason: 'withdrawn' }, { requestId: 'close-1' });
    await announce(host, one);
    const kept = host.state('access').files.get('ask-buzzes.jsonl') ?? '';
    expect(kept).not.toContain(`ask:${one}`);
    expect(kept).toContain(`ask:${two}`);
  });

  test('a restart replays no buzz: the ledger the new host reads still holds the key, and the bound holds', async () => {
    const first = await world();
    const ref = await raise(first.asks, 'e1', { card: true });
    await announce(first.host, ref);
    expect(first.pushes).toHaveLength(1);
    const ledger = first.host.state('access').files.get('ask-buzzes.jsonl') ?? '';
    const second = await world(ledger);
    const again = await raise(second.asks, 'e1', { card: true });
    await announce(second.host, again, 2);
    expect(second.pushes).toHaveLength(0);
  });

  /** Asks with one item of a plugin's in it, raised at `at`, and what it says of the decision. */
  const withItem = (
    at: string,
    decisionOf: (() => Promise<OwnerDecision | undefined>) | undefined,
    extra: Partial<AskFull> = {},
  ) => {
    const item = { id: 'A1', type: 'agenda', state: 'open', waiting: 'owner', title: 'Approve the plan', urgency: 1 };
    const full = { ...item, about: { kind: 'machine' }, raisedBy: 'daemon', at, ...extra } as unknown as AskFull;
    return async () =>
      await world(undefined, asks => Object.assign(asks, { show: async () => full, decisionOf }) as AsksApiV2);
  };
  const LATER = '2099-01-01T00:00:00.000Z';

  test('a plan that waits for the yes buzzes once, though it is stored about the machine', async () => {
    const { host, pushes } = await withItem(LATER, async () => ({ ferret: 'f1' }))();
    await announce(host, 'A1', 3);
    expect(pushes).toHaveLength(1);
  });

  test('a line of the program that was raised to ring does so once; a Request that weighs as much, or more, does not', async () => {
    const tells = async () => undefined;
    const line = await withItem(LATER, tells, { urgency: 2, gotIt: 'first' })();
    await announce(line.host, 'A1', 3);
    expect(line.pushes).toHaveLength(1);
    for (const urgency of [2, 3] as const) {
      const request = await withItem(LATER, tells, { urgency, request: 'own' })();
      await announce(request.host, 'A1', 2);
      expect(request.pushes).toHaveLength(0);
    }
  });

  test('an item that already waited when the daemon started buzzes nothing: an update says nothing of old ones', async () => {
    const { host, pushes } = await withItem('2001-01-01T00:00:00.000Z', async () => ({ ferret: 'f1' }))();
    await announce(host, 'A1', 2);
    expect(pushes).toHaveLength(0);
    expect(host.state('access').files.get('ask-buzzes.jsonl') ?? '').not.toContain('ask:A1');
  });

  test('no decision, no buzz: a result to read, one that cannot be read, a build that cannot say, a ferret’s own item', async () => {
    const yes = async () => ({ ferret: 'f1' });
    for (const make of [
      withItem(LATER, async () => undefined),
      withItem(LATER, async () => await Promise.reject(new Error('it cannot be read'))),
      withItem(LATER, undefined),
      withItem(LATER, yes, { raisedBy: 'agent', from: 'f1' } as Partial<AskFull>),
    ]) {
      const { host, pushes } = await make();
      await announce(host, 'A1');
      expect(pushes).toHaveLength(0);
    }
  });

  test('an ask that is gone by the time it is read buzzes nothing, and says nothing', async () => {
    const { host, pushes } = await world();
    host.emit(AsksChangedV2, { ask: 'A99' as never });
    await host.settle();
    expect(pushes).toHaveLength(0);
  });

  test('an ask that already buzzed before a restart does not buzz again: the ledger remembers', async () => {
    const line = JSON.stringify({ format: 1, key: 'ask:A1', at: AT, kind: 'card-ask' });
    const { host, asks, pushes } = await world(`${line}\n`);
    const ref = await raise(asks, 'e1', { card: true });
    expect(ref).toBe('A1' as never);
    await announce(host, ref);
    expect(pushes).toHaveLength(0);
  });
});
