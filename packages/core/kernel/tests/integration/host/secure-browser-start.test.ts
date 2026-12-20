import { expect, test } from 'bun:test';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import {
  FerretDetailsFile,
  type FerretId,
  Harnesses,
  Runners,
  StartDecide,
  type StartDecideInput,
} from '../../../../ferrets/contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import type { ApiRequest, CallStanding, HookDecision } from '../../../contract/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

/**
 * Secure browser mode is DECIDED BY THE DAEMON at a start (docs/browser-mode.md, "Secure mode"), through the real Ferrets
 * and the real Projects halves: a helper inherits it from the ferret that starts it, a project's default applies to every
 * ferret started in that project, an agent can never start below either, and the owner can. What the start persists is
 * what a Restart or revive repeats. Fixture values only.
 */

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};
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
/** Packs' own yes on `start.decide`, which is a helper's admission. */
const packs = implementDaemon(
  definePlugin({
    id: 'packs',
    title: 'Packs (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: StartDecide }] },
  }),
  {
    build: () => ({
      hooks: { 'start.decide': async (_input: StartDecideInput): Promise<HookDecision> => ({ allow: true }) },
    }),
  },
);

const SECURE_PROJECT = '00000000-0000-4000-8000-000000000001';
const PLAIN_PROJECT = '00000000-0000-4000-8000-000000000002';
const project = (id: string, name: string) => ({
  id,
  name,
  path: `/work/${name}`,
  source: 'existing-folder',
  createdAt: '2026-11-11T00:00:00.000Z',
});

const callerHeader = 'x-test-caller';
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader);
  return raw?.startsWith('ferret:') === true ? ferretStanding(raw.slice(7) as FerretId) : ownerStanding();
};

const world = async () => {
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      real('ferrets'),
      real('projects'),
      harnessPlugin(new FakeHarness()),
      runnerPlugin(new FakeRunner()),
      packs,
    ],
    gate: new StandInAdmission(standingFor),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    config: { projects: { [SECURE_PROJECT]: { browser: { secure: true } } } },
  });
  host
    .state('projects')
    .files.set(
      'projects.json',
      JSON.stringify({ format: 1, projects: [project(SECURE_PROJECT, 'vault'), project(PLAIN_PROJECT, 'docs')] }),
    );
  let next = 0;
  /** Starts a ferret and answers what the daemon persisted as its start options. */
  const start = async (
    folder: string,
    options: Record<string, unknown> | undefined,
    by?: { readonly ferret: string },
  ) => {
    next += 1;
    const answer = await host.request('POST', '/v1/ferrets', {
      headers: {
        'x-fy-request-id': `start-${String(next)}`,
        ...(by === undefined ? {} : { [callerHeader]: `ferret:${by.ferret}` }),
      },
      body: { folder, ...(options ?? {}) },
    });
    expect(answer.status).toBe(201);
    const { id } = answer.json<{ id: string }>();
    await host.settle();
    // A start that stored no option at all leaves no details file.
    const raw = host.state('ferrets').raw(FerretDetailsFile, id) as string | undefined;
    const details = raw === undefined ? {} : (JSON.parse(raw) as { options?: { secureBrowser?: boolean } });
    return { id, secureBrowser: details.options?.secureBrowser };
  };
  return { host, start };
};

test('a start that names the flag is secure, and one that names nothing in a plain project says nothing', async () => {
  const { start } = await world();
  expect((await start('/work/docs', { secureBrowser: true })).secureBrowser).toBe(true);
  expect((await start('/work/docs', undefined)).secureBrowser).toBeUndefined();
});

test("a project's default makes the owner's start secure, in the project's folders and under them", async () => {
  const { start } = await world();
  expect((await start('/work/vault', undefined)).secureBrowser).toBe(true);
  expect((await start('/work/vault/packages/x', {})).secureBrowser).toBe(true);
  expect((await start('/work/docs', undefined)).secureBrowser).toBeUndefined();
});

test('the owner may start below a project default by saying so, and that is what is kept', async () => {
  const { start } = await world();
  expect((await start('/work/vault', { secureBrowser: false })).secureBrowser).toBe(false);
});

test("an agent's helper inherits the lead's secure mode; omitting it or naming false cannot weaken it", async () => {
  const { start } = await world();
  const lead = await start('/work/docs', { secureBrowser: true });
  const omitted = await start('/work/docs', undefined, { ferret: lead.id });
  const denied = await start('/work/docs', { secureBrowser: false }, { ferret: lead.id });
  expect([omitted.secureBrowser, denied.secureBrowser]).toEqual([true, true]);
});

test('an ordinary lead gives its helper no secure mode of its own accord, and the helper may ask for it', async () => {
  const { start } = await world();
  const lead = await start('/work/docs', undefined);
  expect((await start('/work/docs', undefined, { ferret: lead.id })).secureBrowser).toBeUndefined();
  expect((await start('/work/docs', { secureBrowser: true }, { ferret: lead.id })).secureBrowser).toBe(true);
});

test("an agent's start inside a project with the default is secure however it asks", async () => {
  const { start } = await world();
  const lead = await start('/work/docs', undefined);
  expect((await start('/work/vault', undefined, { ferret: lead.id })).secureBrowser).toBe(true);
  expect((await start('/work/vault', { secureBrowser: false }, { ferret: lead.id })).secureBrowser).toBe(true);
});
