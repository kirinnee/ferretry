import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { fakeConversation } from '../../../../../plugins/conversation/contract/testing/index.ts';
import { fakeLogins, sampleLogin } from '../../../../../plugins/logins/contract/testing/index.ts';
import { AsksPortV2 } from '../../../../asks/contract/v2/index.ts';
import { Harnesses, Runners, type FerretId } from '../../../../ferrets/contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import {
  deviceStanding,
  FakeGate,
  ferretStanding,
  ownerStanding,
  StandInAdmission,
} from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

/**
 * Audit A fix 7 (and fix 8: a hidden item answers exactly like an absent id): the per-ferret Asks board reads are open to any ferret (`caller: any`, v4 parity), and a Warden notice
 * keeps the investigator's reason, context and remedy on the board it was raised on. A FERRET reads a Warden-sourced item
 * of its own lineage as fixed sentences, and one about another lineage not at all (the item, its versions, one version,
 * its conversation); the board's count and order show no gap. The owner and a paired device read everything, as before,
 * and an item the Warden did not raise is unchanged for everyone.
 *
 * The REAL Ferrets, Asks and Warden halves run behind the stand-in admission (the kernel cannot import Gate's daemon,
 * `context-imports`): the caller's standing is the stand-in's `ferretStanding` / `ownerStanding` / `deviceStanding`, the same
 * `credential.tokenClass` the production Gate admits a ferret bearer, the admin token and an enrolled device with. The REAL
 * `GateAdmission` over the shipped Asks read descriptors is `core/gate/tests/unit/daemon/asks-routes-caller.test.ts`. The
 * Warden's notice is a REAL `AsksPortV2.notify` bound as the Warden, and every read is the store's projection (A1b-1). Fixture values only: no model, no spend.
 */

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const SECRET_WHY = 'FIXTURE investigator says the stranger spent $987.654';
const SECRET_CONTEXT = 'FIXTURE investigator context naming the stranger';
const SECRET_REMEDY = 'FIXTURE investigator remedy: stop the stranger';
const HIDDEN = [SECRET_WHY, SECRET_CONTEXT, SECRET_REMEDY, '987.654', 'FIXTURE investigator'];
const FIXED_WHY = 'The Warden asked the owner to look at this. The Warden’s reasons are the owner’s to read.';

const CALLER_HEADER = 'x-test-caller';
const PERSON_HEADER = 'x-test-person';

const world = async () => {
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      real('asks'),
      real('ferrets'),
      real('warden'),
      real('packs'),
      real('agenda'),
      implementDaemon(
        definePlugin({
          id: 'claude-code',
          title: 'Claude Code (fake)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
        }),
        { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
      ),
      implementDaemon(
        definePlugin({
          id: 'terminals',
          title: 'Terminals (fake)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
        }),
        { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
      ),
    ],
    gate: new StandInAdmission(request => {
      const caller = request.headers.get(CALLER_HEADER);
      if (caller !== undefined) return ferretStanding(caller as FerretId);
      return request.headers.get(PERSON_HEADER) === undefined ? ownerStanding() : deviceStanding('phone');
    }),
    fakes: {
      gate: new FakeGate(),
      vault: new FakeVault(),
      conversation: fakeConversation(),
      logins: fakeLogins([sampleLogin('work')]),
    },
  });
  const asks = host.provided(AsksPortV2, 'warden');
  const begin = async (parent?: string): Promise<string> => {
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: '/work/project', ...(parent === undefined ? {} : { parent }) },
    });
    expect([started.status, JSON.stringify(started.json())]).toEqual([201, expect.anything()]);
    const { id } = started.json<{ id: string }>();
    const stopped = await host.request('POST', `/v1/ferrets/${id}/stop`);
    expect(stopped.status).toBe(200);
    return id;
  };
  // lead -> helper is one lineage; the stranger is another.
  const lead = await begin();
  const helper = await begin(lead);
  const stranger = await begin();
  const get = async (who: 'ferret' | 'owner' | 'device', path: string) =>
    await host.request('GET', path, {
      ...(who === 'ferret'
        ? { headers: { [CALLER_HEADER]: lead } }
        : who === 'device'
          ? { headers: { [PERSON_HEADER]: 'phone' } }
          : {}),
    });
  /** A ferret reading as ITSELF (the `get` above reads as the lead). */
  const getAs = async (ferret: string, path: string) =>
    await host.request('GET', path, { headers: { [CALLER_HEADER]: ferret } });
  /** The Warden's notice about `ferret`, with the investigator's words in it: an ask about the ferret, raised by `warden`. */
  const warden = async (ferret: string, kind = 'sus_thinking'): Promise<string> =>
    await asks.notify(
      {
        title: `Warden flag for ${ferret}`,
        why: SECRET_WHY,
        context: SECRET_CONTEXT,
        howToResolve: SECRET_REMEDY,
        about: { kind: 'ferret', ref: ferret },
        raisedBy: 'daemon',
      },
      { requestId: `warden:${ferret}:${kind}`, raiseKey: `warden.${ferret}.${kind}` },
    );
  /**
   * An ask the Warden did not raise: the ferret's own, added on its own board. (A daemon item whose shape nobody listed is
   * the Warden's to a ferret reader since fix 8, so a plain daemon note no longer stands for "not the Warden's".)
   */
  // Two different questions: the daemon refuses one that looks like a question already open.
  const PLAIN_WORDS: Record<string, readonly [string, string, string, string]> = {
    'plain-1': [
      'about the hat colour',
      'The hats come in red or green',
      'Red costs less this week',
      'Green was asked for last year',
    ],
    'plain-2': [
      'about the ladder height',
      'Two ladders reach the roof',
      'The tall one needs a second person',
      'The short one stops below the gutter',
    ],
  };
  const plain = async (ferret: string, entry: string) => {
    const [topic, why, remedy, premise] = PLAIN_WORDS[entry] ?? PLAIN_WORDS['plain-1']!;
    const added = await host.request('POST', `/v1/ferrets/${ferret}/agenda`, {
      headers: { [CALLER_HEADER]: ferret, 'x-fy-request-id': crypto.randomUUID() },
      body: {
        action: 'add',
        subject: `Plain note ${topic}`,
        why,
        howToResolve: remedy,
        premise,
        context: `Seen while raising ${topic}`,
        ask: { kind: 'open-question' },
      },
    });
    expect([added.status, added.body]).toEqual([200, expect.anything()]);
  };
  return { host, lead, helper, stranger, get, getAs, warden, plain };
};

const ROUTES = ['', '/versions', '/versions/1', '/conversation'] as const;

test('audit A fix 7 a ferret reads its own lineage’s Warden notice as fixed sentences, on every read route', async () => {
  const w = await world();
  try {
    // A notice stands on the board of the ferret it is about: the lead reads its own, and its helper's (the lead is in its lineage).
    await w.warden(w.lead);
    await w.warden(w.helper, 'sus_subprocess');
    for (const board of [w.lead, w.helper]) {
      const read = await w.get('ferret', `/v1/ferrets/${board}/agenda`);
      expect(read.status).toBe(200);
      const items = read.json<{ items: { id: string; subject: string; why: string; howToResolve: string }[] }>().items;
      expect(items).toHaveLength(1);
      for (const entry of items) expect(entry.why).toBe(FIXED_WHY);
      const [item] = items;
      for (const suffix of ROUTES) {
        const one = await w.get('ferret', `/v1/ferrets/${board}/agenda/${item?.id}${suffix}`);
        expect([board, suffix, one.status]).toEqual([board, suffix, 200]);
        for (const hidden of HIDDEN) expect(one.body).not.toContain(hidden);
      }
      for (const hidden of HIDDEN) expect(read.body).not.toContain(hidden);
      expect(read.body).not.toContain('warden.');
      expect(read.body).toContain('"sourceRef":null');
    }
  } finally {
    await w.host.stop();
  }
});

test('audit A fix 7 a ferret sees no Warden item of another lineage: not the board, the item, its versions or its conversation', async () => {
  const w = await world();
  try {
    await w.plain(w.stranger, 'plain-1');
    await w.warden(w.stranger);
    await w.plain(w.stranger, 'plain-2');
    // The owner sees all three, in order.
    const owner = await w.get('owner', `/v1/ferrets/${w.stranger}/agenda`);
    const all = owner.json<{ count: number; items: { id: string; subject: string }[] }>();
    expect(all.count).toBe(3);
    const hidden = all.items[1];
    expect(hidden?.subject).toContain('Warden flag');
    // M1: another lineage's ferret (the lead reading the stranger's board) reads exactly what a board with no asks reads like:
    // no items, no gap, and every id route (the plain items too) answers as an id that was never raised.
    const board = await w.get('ferret', `/v1/ferrets/${w.stranger}/agenda`);
    expect(board.status).toBe(200);
    expect(board.json<{ count: number; items: unknown[] }>()).toMatchObject({ count: 0, items: [] });
    for (const text of HIDDEN) expect(board.body).not.toContain(text);
    expect(board.body).not.toContain('Plain note');
    const absentId = 'A99';
    for (const id of [hidden?.id, all.items[0]?.id, all.items[2]?.id]) {
      for (const suffix of [...ROUTES, '/versions/9', '/conversation?version=1']) {
        const read = await w.get('ferret', `/v1/ferrets/${w.stranger}/agenda/${id}${suffix}`);
        const absent = await w.get('ferret', `/v1/ferrets/${w.stranger}/agenda/${absentId}${suffix}`);
        expect([suffix, read.status, read.body.replaceAll(id ?? '', '<ID>')]).toEqual([
          suffix,
          404,
          absent.body.replaceAll(absentId, '<ID>'),
        ]);
      }
    }
    // The stranger itself reads its own board: the two plain items as the owner reads them, the Warden's as three fixed sentences.
    const own = await w.getAs(w.stranger, `/v1/ferrets/${w.stranger}/agenda`);
    expect(own.status).toBe(200);
    for (const text of HIDDEN) expect(own.body).not.toContain(text);
    expect(own.json<{ count: number }>().count).toBe(3);
    const plainId = all.items[0]?.id;
    const ferretPlain = await w.getAs(w.stranger, `/v1/ferrets/${w.stranger}/agenda/${plainId}`);
    const ownerPlain = await w.get('owner', `/v1/ferrets/${w.stranger}/agenda/${plainId}`);
    expect(ferretPlain.status).toBe(200);
    expect(ferretPlain.body).toBe(ownerPlain.body);
  } finally {
    await w.host.stop();
  }
});

test('audit A fix 7 control: the owner and a device read the Warden notice whole, on every route', async () => {
  const w = await world();
  try {
    await w.warden(w.stranger);
    for (const who of ['owner', 'device'] as const) {
      const board = await w.get(who, `/v1/ferrets/${w.stranger}/agenda`);
      expect(board.status).toBe(200);
      for (const text of [SECRET_WHY, SECRET_CONTEXT, SECRET_REMEDY]) expect(board.body).toContain(text);
      const id = board.json<{ items: { id: string }[] }>().items[0]?.id;
      for (const suffix of ROUTES) {
        const read = await w.get(who, `/v1/ferrets/${w.stranger}/agenda/${id}${suffix}`);
        expect([who, suffix, read.status]).toEqual([who, suffix, 200]);
      }
      const item = await w.get(who, `/v1/ferrets/${w.stranger}/agenda/${id}`);
      expect(item.body).toContain(SECRET_WHY);
      expect(item.body).toContain('sourceRef');
    }
    // The owner's and the device's bytes are the same.
    expect((await w.get('owner', `/v1/ferrets/${w.stranger}/agenda`)).body).toBe(
      (await w.get('device', `/v1/ferrets/${w.stranger}/agenda`)).body,
    );
  } finally {
    await w.host.stop();
  }
});
