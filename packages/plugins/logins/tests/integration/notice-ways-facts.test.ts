/**
 * THE FACTS THE ITEM PAGE DECIDES ITS WAYS BY, as the REAL Asks store keeps them: the line about automatic moves and the Request about sign-ins that end
 * soon are raised by Logins' own services through the view a part of the program is handed, and what is read back is what `waysOf`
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

test('the line about automatic moves is raised by Logins, as the program, under the exact key', async () => {
  const port = host.provided(AsksPortV2, part);
  const notices = new LoginNotices({
    asks: () => port,
    reader: {
      rows: async () => [
        { id: 'home', place: 'claude-code anthropic ', signInCounter: 1, moves: 'unset' },
        { id: 'work', place: 'claude-code anthropic ', signInCounter: 1, moves: 'unset' },
      ],
    },
    memory: { read: async () => EMPTY, write: async () => undefined },
    nowMs: () => host.clock.nowMs(),
    warn: () => undefined,
  });
  expect((await notices.reconcile()).raised).toBe(1);
  const [line] = (await port.find({ keyPrefix: 'logins.moves-allowed', state: ['open'] })).rows;
  const shown = await port.show(line?.id as never);
  expect({ raiser: shown?.raiser, raisedBy: shown?.raisedBy, raiseKey: shown?.raiseKey }).toEqual({
    raiser: 'logins',
    raisedBy: 'daemon',
    raiseKey: 'logins.moves-allowed',
  });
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
