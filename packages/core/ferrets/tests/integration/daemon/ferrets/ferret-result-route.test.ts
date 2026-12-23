import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  deviceStanding,
  FakeGate,
  ferretStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction, FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding, Redaction } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  FerretFiles,
  type FerretId,
  type FerretRecord,
  FerretTokensFile,
  type FerretResultRead,
  Harnesses,
  RESULT_READ_LIMIT,
  Runners,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/**
 * `GET /v1/ferrets/:ferretId/result`, through the real daemon half: what a helper wrote with `signal done` reaches the
 * person or lead that asks, masked and bounded, and reaches nobody who may not read it. Fixture values only.
 */

const harnessPlugin = (harness: FakeHarness) =>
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
    { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
  );
const runnerPlugin = (runner: FakeRunner) =>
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
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

const callerHeader = 'x-test-caller';
const NO_FLEET = { ...FULL_DEVICE_GRANTS, fleet: { use: false, configure: false } };
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader) ?? '';
  if (raw.startsWith('ferret:')) return ferretStanding(raw.slice(7) as FerretId);
  if (raw === 'device:full') return deviceStanding('phone', FULL_DEVICE_GRANTS);
  if (raw === 'device:no-fleet') return deviceStanding('phone', NO_FLEET);
  return ownerStanding();
};
const as = (caller: string) => ({ headers: { [callerHeader]: caller } });
const asFerret = (ferret: string) => as(`ferret:${ferret}`);

const record = (id: string, parent?: string): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  ...(parent === undefined ? {} : { parent: ferretId(parent) }),
  role: parent === undefined ? 'lead' : 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'working',
  birth: 'person',
  createdAt: T0,
  stateAt: T0,
});

/** A redactor that cannot answer: the route must hand back no text at all. */
class BrokenRedaction extends FakeRedaction {
  override async read<T>(): Promise<T> {
    throw new Error('the redactor is down');
  }
}

const SECRET = 'sk-fixture-result-0123456789';

/** `lead` with the helpers `kid` and `twin` under it, and `stranger`, another lead. */
const boot = async (
  redaction: Redaction = new FakeRedaction(new Map<SecretName, string>([['TOKEN' as SecretName, SECRET]])),
) => {
  const first = await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin(new FakeHarness()), runnerPlugin(new FakeRunner())],
    gate: new StandInAdmission(standingFor),
    redaction: redaction as FakeRedaction,
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  first.state('ferrets').plant(FerretTokensFile, JSON.stringify({ format: 1, tokens: [] }));
  for (const each of [
    record('lead'),
    record('kid', 'lead'),
    record('twin', 'lead'),
    record('stranger'),
    record('quiet', 'lead'),
  ])
    first.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await first.restart();
};

const done = async (h: TestHost, id: string, message?: string): Promise<void> => {
  const said = await h.request('POST', `/v1/ferrets/${id}/signal`, {
    ...asFerret(id),
    body: { kind: 'done', ...(message === undefined ? {} : { message }) },
  });
  expect(said.status).toBeLessThan(300);
  await h.settle();
};

const read = async (h: TestHost, id: string, caller?: string) =>
  await h.request('GET', `/v1/ferrets/${id}/result`, caller === undefined ? undefined : as(caller));

describe('what a finished ferret reported, through the route', () => {
  test('a person and the lead above read the words, masked; the helper itself reads them too', async () => {
    const h = await boot();
    await done(h, 'kid', `Shipped it; token ${SECRET} rotated.`);

    for (const caller of [undefined, 'ferret:lead', 'ferret:kid', 'device:full']) {
      const answer = await read(h, 'kid', caller);
      expect(answer.status).toBe(200);
      const body = answer.json<FerretResultRead>();
      expect([body.state, body.finished, body.finishedAt === undefined]).toEqual(['stopped', true, false]);
      expect(body.summary?.startsWith('Shipped it; token ')).toBe(true);
      expect(body.summary?.endsWith(' rotated.')).toBe(true);
      expect(answer.body).not.toContain(SECRET);
    }
  });

  test('a sibling, a stranger and a ferret that is not there are refused the same way; a lead is not readable by its helper', async () => {
    const h = await boot();
    await done(h, 'kid', 'private words');
    await done(h, 'lead', 'the lead’s own words');

    const refusals = [
      await read(h, 'kid', 'ferret:twin'),
      await read(h, 'kid', 'ferret:stranger'),
      await read(h, 'nobody', 'ferret:twin'),
    ];
    expect(refusals.map(answer => answer.status)).toEqual([403, 403, 403]);
    expect(new Set(refusals.map(answer => answer.json<{ code?: string }>().code)).size).toBe(1);
    for (const answer of refusals) expect(answer.body).not.toContain('private words');
    // Never the lead above it.
    expect((await read(h, 'lead', 'ferret:kid')).status).toBe(403);
    // A person asking for a ferret that is not there is told so.
    expect((await read(h, 'nobody')).status).toBe(404);
  });

  test('a device that holds no fleet use is refused before anything is read', async () => {
    const h = await boot();
    await done(h, 'kid', 'words');
    expect((await read(h, 'kid', 'device:no-fleet')).status).toBe(403);
  });

  test('a ferret still at work, one the owner stopped, and one revived after its done report nothing', async () => {
    const h = await boot();
    expect((await read(h, 'kid')).json<FerretResultRead>()).toMatchObject({ state: 'working', finished: false });

    // A lead: a helper's revival is admitted by Packs, which this host has none of.
    await done(h, 'stranger', 'first report');
    const resumed = await h.request('POST', '/v1/ferrets/stranger/resume', { body: {} });
    expect(resumed.status, resumed.body).toBe(200);
    await h.settle();
    const revived = (await read(h, 'stranger')).json<FerretResultRead>();
    expect([revived.finished, revived.summary]).toEqual([false, undefined]);

    await h.request('POST', '/v1/ferrets/quiet/stop', { body: {} });
    await h.settle();
    const stopped = (await read(h, 'quiet')).json<FerretResultRead>();
    expect([stopped.state, stopped.finished, stopped.summary]).toEqual(['stopped', false, undefined]);
  });

  test('a done with no words is finished with no result', async () => {
    const h = await boot();
    await done(h, 'kid');
    const body = (await read(h, 'kid')).json<FerretResultRead>();
    expect([body.finished, body.summary]).toEqual([true, undefined]);
  });

  test('a result longer than the bound is cut, and says so', async () => {
    const h = await boot();
    await done(h, 'kid', 'x'.repeat(RESULT_READ_LIMIT + 500));
    const body = (await read(h, 'kid')).json<FerretResultRead>();
    expect(body.cut).toBe(true);
    expect(body.summary?.startsWith('x'.repeat(RESULT_READ_LIMIT))).toBe(true);
    expect(body.summary).toContain('[cut: 500 more characters; ask the ferret for the rest]');
    expect(body.summary?.length).toBeLessThan(RESULT_READ_LIMIT + 200);
  });

  test('words that could not be checked for secrets are withheld: a 503 and no text', async () => {
    const h = await boot(new BrokenRedaction(new Map()));
    await done(h, 'kid', `token ${SECRET}`);
    const answer = await read(h, 'kid');
    expect(answer.status).toBe(503);
    expect(answer.body).not.toContain(SECRET);
    expect(answer.body).not.toContain('token');
  });
});
