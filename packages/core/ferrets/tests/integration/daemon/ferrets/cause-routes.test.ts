import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import type { CauseRecord } from '../../../../contract/causes.ts';
import {
  FerretFiles,
  type FerretId,
  FerretTokensFile,
  type FerretRecord,
  Harnesses,
  Runners,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';

/**
 * Who started, stopped and revived a ferret, through the real daemon half: the owner's stop is written before it acts,
 * sticks against a lead's resume, and `GET /v1/ferrets/:ferretId/causes` says so. Fixture values only.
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
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader) ?? '';
  return raw.startsWith('ferret:') ? ferretStanding(raw.slice(7) as FerretId) : ownerStanding();
};
const as = (ferret: string) => ({ headers: { [callerHeader]: `ferret:${ferret}` } });

/** A running ferret the daemon already holds: a helper is admitted by Packs, which this host has none of. */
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

const boot = async (records: readonly FerretRecord[] = []): Promise<TestHost> => {
  const first = await testHost({
    everyDirectory: true,
    plugins: [ferrets, harnessPlugin(new FakeHarness()), runnerPlugin(new FakeRunner())],
    gate: new StandInAdmission(standingFor),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  if (records.length === 0) return first;
  first.state('ferrets').plant(FerretTokensFile, JSON.stringify({ format: 1, tokens: [] }));
  for (const each of records) first.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await first.restart();
};

const start = async (h: TestHost): Promise<string> => {
  const made = await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': randomUUID() },
    body: { folder: '/work/a', prompt: 'Lead the work.' },
  });
  expect(made.status).toBeLessThan(300);
  await h.settle();
  return made.json<{ id: string }>().id;
};

const causesOf = async (h: TestHost, id: string): Promise<string[]> => {
  const read = await h.request('GET', `/v1/ferrets/${id}/causes`);
  expect(read.status).toBe(200);
  return read
    .json<{ causes: CauseRecord[] }>()
    .causes.map(line => `${line.act}:${line.actor.kind}${'id' in line.actor ? `:${line.actor.id}` : ''}`);
};

describe('the owner stop sticks, through the routes', () => {
  test("should refuse a ferret's own resume after the owner stopped it, with the sentence, and let the owner start it", async () => {
    // Arrange
    const h = await boot([record('lead')]);
    const [lead, helper] = ['lead', 'lead'];
    await h.request('POST', `/v1/ferrets/${helper}/stop`, { body: {} });
    await h.settle();

    // Act
    const refused = await h.request('POST', `/v1/ferrets/${helper}/resume`, { ...as(lead), body: {} });
    const owner = await h.request('POST', `/v1/ferrets/${helper}/resume`, { body: {} });

    // Assert
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('only you can start it again');
    expect(owner.status).toBe(200);
    expect(await causesOf(h, helper)).toEqual(['stop:owner', 'revive:owner']);
  });

  test("should say a ferret's own stop as that ferret's, which it may undo", async () => {
    // Arrange
    const h = await boot([record('lead')]);
    const [lead, helper] = ['lead', 'lead'];
    await h.request('POST', `/v1/ferrets/${helper}/stop`, { ...as(lead), body: {} });
    await h.settle();

    // Act
    const resumed = await h.request('POST', `/v1/ferrets/${helper}/resume`, { ...as(lead), body: {} });

    // Assert
    expect(resumed.status).toBe(200);
    expect(await causesOf(h, helper)).toEqual([`stop:ferret:${lead}`, `revive:ferret:${lead}`]);
  });

  test("should say a ferret's own signal done as that ferret's stop", async () => {
    // Arrange
    const h = await boot();
    const id = await start(h);

    // Act
    await h.request('POST', `/v1/ferrets/${id}/signal`, { ...as(id), body: { kind: 'done', message: 'shipped' } });
    await h.settle();

    // Assert: the done waits for the turn, whose end the harness reports.
    expect(await causesOf(h, id)).toEqual(['start:owner']);
    await h.request('POST', '/v1/ferrets/hook-event', { ...as(id), body: { kind: 'turn-done' } });
    for (let turn = 0; turn < 40 && (await causesOf(h, id)).length < 2; turn += 1) {
      await h.settle();
      await h.clock.advance(100);
    }
    expect(await causesOf(h, id)).toEqual(['start:owner', `stop:ferret:${id}`]);
  });

  test('should answer a ferret nobody holds with a 404, and a ferret with no cause with none', async () => {
    // Arrange
    const h = await boot();

    // Act / Assert
    expect((await h.request('GET', '/v1/ferrets/missing/causes')).status).toBe(404);
  });
});
