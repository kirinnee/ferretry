/**
 * THE NUMBER IN "N NEED YOU" IS WHAT WAITS, after every way a Request comes and goes. A device draws it from the synced object
 * `agenda:summary`, which is counted again only when a change is announced to it. So each act is done as its owner does it (the
 * plugin's view, the person's answer over HTTP, the wake job) on the composed daemon, and nothing else happens meanwhile that would
 * put a wrong number right.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePort, SyncObjects, type SyncSource } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon, type Needer } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { AsksPortV2 } from '../../../contract/v2/index.ts';
import asks from '../../../daemon/index.ts';
import { ownerAdmission } from '../../support/daemon/owner-admission.ts';

const SyncProbe = definePort<{ sources(): readonly SyncSource[] }>('agenda-sync-probe');
/** Reads the synced objects where the machine's own sync reads them. */
const probe = implementDaemon(
  definePlugin({
    id: 'agenda-sync-probe',
    title: 'Sync probe',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    provides: { probe: SyncProbe },
    hooks: { offers: [{ hook: SyncObjects }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: { sources: () => ctx.hooks.contributions(SyncObjects).map(contribution => contribution.item) },
      },
    }),
  },
);

const part = (id: string): Needer => ({ id, permissions: {}, ownedSecretReferences: () => new Set() });
const MINUTE = 60_000;

let host: TestHost;
beforeAll(async () => {
  host = await testHost({
    plugins: [asks, probe],
    gate: ownerAdmission(),
    fakes: { gate: new FakeGate() },
    everyDirectory: true,
  });
  await host.runJob('asks-sync-summary');
});
afterAll(async () => await host.stop());

/** What a device is told: how many agendas wait on the owner. */
const needYou = (): number => {
  const source = host
    .provided(SyncProbe)
    .sources()
    .find(each => each.kind === 'agenda');
  const page = source?.snapshot('agenda:summary', 100_000)?.page as { readonly kinds: Record<string, number> };
  return page.kinds['agenda'] ?? 0;
};

/** The number once a change had its time to be told: the moment a burst is gathered in, then the count itself. */
const settledAt = async (expected: number): Promise<number> => {
  await host.clock.advance(200);
  for (let tries = 0; tries < 100 && needYou() !== expected; tries += 1) await Bun.sleep(10);
  return needYou();
};

/** The same number counted now, whatever was announced. */
const counted = async (): Promise<number> => {
  await host.runJob('asks-sync-summary');
  return needYou();
};

const raise = async (key: string, waiting = 'api-fix') => {
  const raised = await host.provided(AsksPortV2, part('warden')).raiseRequest?.(
    {
      title: 'Is this your tablet?',
      premise: 'A device nobody knows asks to come in.',
      round: {
        action: {
          type: 'choice',
          options: [
            { id: 'allow', label: 'It is mine' },
            { id: 'deny', label: 'Not now' },
          ],
          recommended: 'deny',
          why: 'Nobody here started it.',
        },
        after: 'The device comes in, or it does not.',
      },
      request: {
        place: 'request',
        cause: 'unknown-device',
        expiresAt: new Date(host.clock.nowMs() + 10 * MINUTE).toISOString(),
        default: 'deny',
        problemKey: key,
        yes: ['allow'],
      },
      waiting,
    },
    { requestId: `raise-${key}-${waiting}` },
  );
  if (raised === undefined) throw new Error('the view raises no Request');
  return raised;
};

const answer = async (made: { readonly id: string; readonly etag: string }, choice: string): Promise<void> => {
  const said = await host.request('POST', `/v1/agendas/${made.id}/answer`, {
    headers: { 'x-fy-request-id': `answer-${made.id}` },
    body: { etag: made.etag, reply: { type: 'choice', choice } },
  });
  expect(said.status, String(said.body)).toBe(200);
};

test('a new Request raises the number, and one more ferret on the same one does not', async () => {
  const before = needYou();
  await raise('k-new');
  expect(await settledAt(before + 1)).toBe(before + 1);
  expect(await raise('k-new', 'docs-ferret')).toMatchObject({ joined: true });
  expect(await settledAt(before + 1)).toBe(before + 1);
  expect(await counted()).toBe(before + 1);
});

test('a Request whose cause ended by itself, or was settled at its own button, leaves the number', async () => {
  const before = await counted();
  const made = await raise('k-ends');
  expect(await settledAt(before + 1)).toBe(before + 1);
  const view = host.provided(AsksPortV2, part('warden'));
  expect(await view.endRequest?.(made.id, 'resolved', { requestId: 'ends' })).toEqual({ ended: true });
  expect(await settledAt(before)).toBe(before);
  expect(await counted()).toBe(before);
});

test('two devices that follow the number are both told, when one comes and when it goes', async () => {
  const source = host
    .provided(SyncProbe)
    .sources()
    .find(each => each.kind === 'agenda');
  const before = await counted();
  const told: Record<string, number[]> = { phone: [], laptop: [] };
  const leave = Object.values(told).map(seen => source?.follow('agenda:summary', () => void seen.push(needYou())));
  try {
    const made = await raise('k-two-devices');
    await settledAt(before + 1);
    await host.provided(AsksPortV2, part('warden')).endRequest?.(made.id, 'resolved', { requestId: 'ends-two' });
    await settledAt(before);
    expect([told['phone']?.at(-1), told['laptop']?.at(-1)]).toEqual([before, before]);
    expect(told['phone']).toContain(before + 1);
    expect(told['laptop']).toEqual(told['phone'] as number[]);
  } finally {
    for (const stop of leave) stop?.();
  }
});

test.each(['allow', 'deny'])(
  'a Request the owner answers with "%s" leaves the number, and its end changes nothing more',
  async choice => {
    const before = await counted();
    const made = await raise(`k-${choice}`);
    expect(await settledAt(before + 1)).toBe(before + 1);
    await answer(made, choice);
    expect(await settledAt(before)).toBe(before);
    const view = host.provided(AsksPortV2, part('warden'));
    await view.endRequest?.(made.id, 'resolved', { requestId: `end-${choice}` });
    expect(await settledAt(before)).toBe(before);
    expect(await counted()).toBe(before);
  },
);

test('a Request that runs out moves to the Inbox and still waits there: the number stays', async () => {
  const before = await counted();
  const made = await raise('k-runs-out');
  expect(await settledAt(before + 1)).toBe(before + 1);
  await host.clock.advance(11 * MINUTE);
  await host.runJob('asks-wake');
  const read = JSON.parse((await host.request('GET', `/v1/agendas/${made.id}`, {})).body as string);
  expect(read).toMatchObject({ state: 'open', waiting: 'owner', request: { place: 'inbox' } });
  expect(await settledAt(before + 1)).toBe(before + 1);
  expect(await counted()).toBe(before + 1);
});
