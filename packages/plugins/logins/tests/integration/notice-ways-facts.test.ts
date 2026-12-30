/**
 * THE FACTS THE ITEM PAGE DECIDES ITS WAYS BY, as the REAL Asks store keeps them: the Request about sign-ins that end
 * soon is raised by Logins' own services through the view a part of the program is handed, and what is read back is what `waysOf`
 * (`agenda/app/features/agenda/ask-renderers.tsx`, its own rows) is told: the raiser, who raised it, the exact key (none for the Request) and the
 * Request's problem key. The rows of `waysOf` hold the same words, so if a raise ever changes one of them, this file says so while the page's rows stay green.
 * Made-up logins only.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import asks from '@ferretry/core-asks/daemon';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import type { Admission, CallStanding } from '@ferretry/kernel/contract';
import type { Needer } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import type { NoticesState } from '../../contract/index.ts';
import { AskAhead, askAheadAsks, ASK_AHEAD_PROBLEM } from '../../daemon/lib/health/ask-ahead.ts';
import { LoginNotices } from '../../daemon/lib/notices/index.ts';

/** An Admission that lets every request in as the host's owner. */
const owner = (): Admission =>
  ({
    admit: () => ({
      outcome: 'admitted',
      standing: {
        actor: 'admin-cli',
        credential: { kind: 'authenticated', tokenClass: 'admin' },
      } as unknown as CallStanding,
      actor: 'owner-tools',
    }),
    readmit: () => true,
    inventory: (_request: unknown, entries: unknown) => entries,
  }) as unknown as Admission;

/** The plugin Logins as the kernel hands the port to a fixed part: a needer that is not loaded in this host. */
const part: Needer = { id: 'logins', permissions: {}, ownedSecretReferences: () => new Set() };

let host: TestHost;
beforeAll(async () => {
  host = await testHost({ plugins: [asks], gate: owner(), fakes: { gate: new FakeGate() }, everyDirectory: true });
});
afterAll(async () => await host.stop());

const MIN = 60_000;
const EMPTY: NoticesState = { format: 1, raised: {}, tokenReminded: {}, subscriptionReminded: {} };

test('the lines an older build raised once about automatic moves are closed by a pass, and nothing like them is raised again', async () => {
  const port = host.provided(AsksPortV2, part);
  const keys = ['logins.moves-allowed', 'logins.moves-jobs', 'logins.moves-stop-jobs'];
  // As the older build raised them: the program's own notice under each exact key, standing.
  for (const key of keys)
    await port.raise(
      {
        kind: 'notice',
        title: 'An old line',
        why: 'Nothing to do.',
        urgency: 1,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: `old.${key}`, raiseKey: key as never, mode: 'standing' },
    );
  expect((await port.find({ keyPrefix: 'logins.moves-', state: ['open'] })).rows).toHaveLength(3);
  const notices = new LoginNotices({
    asks: () => port,
    reader: {
      rows: async () => [
        { id: 'home', signInCounter: 1 },
        { id: 'work', signInCounter: 1 },
      ],
    },
    memory: { read: async () => EMPTY, write: async () => undefined },
    nowMs: () => host.clock.nowMs(),
    warn: () => undefined,
  });
  expect(await notices.reconcile()).toEqual({ raised: 0, closed: 3, reminded: 0 });
  expect((await port.find({ keyPrefix: 'logins.moves-', state: ['open'] })).rows).toHaveLength(0);
  expect(await notices.reconcile()).toEqual({ raised: 0, closed: 0, reminded: 0 });
  expect((await port.find({ keyPrefix: 'logins.moves-', state: ['open'] })).rows).toHaveLength(0);
});

/** The three keys an older build raised once about automatic moves. */
const OLD_KEYS = ['logins.moves-allowed', 'logins.moves-jobs', 'logins.moves-stop-jobs'] as const;

test('an open item of each of the three old keys is closed as withdrawn by one pass, over the real Asks', async () => {
  const port = host.provided(AsksPortV2, part);
  for (const key of OLD_KEYS)
    await port.raise(
      {
        kind: 'notice',
        title: 'An old line',
        why: 'Nothing to do.',
        urgency: 1,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: `withdrawn.${key}`, raiseKey: key as never, mode: 'standing' },
    );
  const notices = new LoginNotices({
    asks: () => port,
    reader: { rows: async () => [{ id: 'home', signInCounter: 1 }] },
    memory: { read: async () => EMPTY, write: async () => undefined },
    nowMs: () => host.clock.nowMs(),
    warn: () => undefined,
  });
  expect((await notices.reconcile()).closed).toBe(3);
  expect((await port.find({ keyPrefix: 'logins.moves-', state: ['open'] })).rows).toHaveLength(0);
  const closed = (await port.find({ keyPrefix: 'logins.moves-', state: ['answered', 'dismissed', 'archived'] })).rows;
  const shown = (await Promise.all(closed.map(async row => await port.show(row.id)))).filter(each =>
    OLD_KEYS.includes(each?.raiseKey as never),
  );
  // The three of this row (an earlier row of the file closed its own three under the same keys): every one of them was withdrawn.
  expect(shown.length).toBeGreaterThanOrEqual(3);
  expect(shown.map(each => each?.closeReason)).toEqual(shown.map(() => 'withdrawn'));
});

test('a close that fails is said once, in one line, tried again by the next pass, and then done', async () => {
  const other = await testHost({
    plugins: [asks],
    gate: owner(),
    fakes: { gate: new FakeGate() },
    everyDirectory: true,
  });
  try {
    const port = other.provided(AsksPortV2, part);
    for (const key of OLD_KEYS)
      await port.raise(
        {
          kind: 'notice',
          title: 'An old line',
          why: 'Nothing to do.',
          urgency: 1,
          about: { kind: 'machine' },
          raisedBy: 'daemon',
        },
        { requestId: `flaky.${key}`, raiseKey: key as never, mode: 'standing' },
      );
    // The close refuses the first TWO times it is asked, as a store that is down for two passes would.
    let refused = 0;
    const flaky = new Proxy(port, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (name === 'close')
          return async (...args: unknown[]) => {
            if (refused < 2) {
              refused += 1;
              throw new Error('the store is down');
            }
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const said: string[] = [];
    const notices = new LoginNotices({
      asks: () => flaky,
      reader: { rows: async () => [{ id: 'home', signInCounter: 1 }] },
      memory: { read: async () => EMPTY, write: async () => undefined },
      nowMs: () => other.clock.nowMs(),
      warn: message => void said.push(message),
    });
    const open = async () => (await port.find({ keyPrefix: 'logins.moves-', state: ['open'] })).rows.length;
    expect((await notices.reconcile()).closed).toBe(0);
    expect(said).toEqual(['the old line about automatic moves could not be closed']);
    expect(await open()).toBe(3);
    // The next pass tries again, fails again, and does NOT say it twice.
    expect((await notices.reconcile()).closed).toBe(0);
    expect(said).toHaveLength(1);
    expect(refused).toBe(2);
    expect(await open()).toBe(3);
    // The third pass finds the store back: all three close, and it says nothing more.
    expect((await notices.reconcile()).closed).toBe(3);
    expect(await open()).toBe(0);
    expect(said).toHaveLength(1);
    expect((await notices.reconcile()).closed).toBe(0);
  } finally {
    await other.stop();
  }
});

test('the sign-in asked for ahead of time is raised by Logins, as the program, with no key, and its problem key says which Request it is', async () => {
  const port = host.provided(AsksPortV2, part);
  const ahead = new AskAhead({
    daemonId: 'machine',
    push: async () => true,
    asks: () => askAheadAsks(port),
    agent: async () => [{ id: 'la', harness: 'claude', expiresAt: host.clock.nowMs() + 25 * MIN }],
    labelOf: async id => `name-${id}`,
    tools: () => [],
    flows: () => undefined,
    clock: host.clock,
    warn: () => undefined,
  });
  await ahead.pass(new AbortController().signal);
  const [row] = (await port.find({ type: ['agenda'], state: ['open'], limit: 50 })).rows.filter(
    each => each.raiser === 'logins',
  );
  const shown = await port.show(row?.id as never);
  expect({ raiser: shown?.raiser, raisedBy: shown?.raisedBy, raiseKey: shown?.raiseKey ?? null }).toEqual({
    raiser: 'logins',
    raisedBy: 'daemon',
    raiseKey: null,
  });
  expect((await port.readAgenda?.(row?.id as never))?.request?.problemKey).toBe(ASK_AHEAD_PROBLEM);
});
