import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FerretFiles, type FerretRecord, Harnesses, Runners } from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { sessionTitleOf } from '../../../daemon/lib/board/start-on-task.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * HIS START BUTTON ON A TASK, over the REAL Ferrets half and the real Board half in one host (kolbe's repro: a task titled
 * "Badge colour" was refused with "callsign must start with a letter and contain only letters, digits, or hyphens", because the
 * title went to the start as the wanted CALLSIGN). The ferret gets a free name like any other start; the task's title becomes the
 * session's TITLE; two tasks with one title both start.
 */
const FOLDER = mkdtempSync(join(tmpdir(), 'fy-start-title-folder-'));

/** A stopped ferret that owns the tasks: his Start puts a NEW ferret on a task whose old one is gone. */
const gone: FerretRecord = {
  format: 1,
  id: ferretId('g0'),
  name: 'g0',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: FOLDER,
  state: 'stopped',
  createdAt: T0,
  stateAt: T0,
};
const fakePlugin = (id: string, hook: typeof Harnesses | typeof Runners, key: string, value: unknown) =>
  implementDaemon(
    definePlugin({
      id,
      title: `${id} (fake)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook, key }] },
    } as never),
    { build: () => ({ hooks: { [`${key === 'claude-code' ? 'harnesses' : 'runners'}:${key}`]: value } }) } as never,
  );
/**
 * The one thing the Vault does for a launch: an environment with no secrets in it. A start asks for nothing else of it, and the
 * board package does not depend on the Vault's own fake.
 */
const standInVault = {
  childEnvironment: async () => ({ ok: true, value: Object.freeze({ names: [], toJSON: () => ({ names: [] }) }) }),
  stillAdmitted: async () => undefined,
} as never;

let world: Awaited<ReturnType<typeof setup>> | undefined;

async function setup() {
  const projects = fakeProjects({ folders: [FOLDER] } as never);
  const booted = await boot({
    uses: { projects, conversation: fakeConversation() },
    // The folder is a real directory the project is filed under: the start launches there.
    directories: { [FOLDER]: FOLDER },
    realFerrets: {
      plugins: [
        ferrets,
        fakePlugin('claude-code', Harnesses, 'claude-code', new FakeHarness()),
        fakePlugin('terminals', Runners, 'tmux', new FakeRunner()),
      ] as never,
      fakes: { gate: new FakeGate(), vault: standInVault },
    },
  });
  booted.host.state('ferrets').plant(FerretFiles, JSON.stringify(gone), gone.id);
  const host = await booted.host.restart();
  const registered = await projects.register({ kind: 'existing-folder', path: FOLDER });
  if (!registered.ok) throw new Error(registered.error.message);
  await host.request('PUT', `/v1/board/projects/${registered.value.id}/switch`, {
    body: { on: true },
    headers: as('owner'),
  });
  await host.request('POST', `/v1/board/projects/${registered.value.id}/lanes`, {
    body: { action: 'propose', template: 'pr', renames: {} },
    headers: { ...as('owner'), 'x-fy-request-id': crypto.randomUUID() },
  });
  return { host, projectId: registered.value.id };
}

beforeAll(async () => {
  world = await setup();
});
afterAll(async () => {
  await world?.host.stop?.();
});

/** His Start on a new task titled `title`: the answer, the ferret that holds the task and what that ferret's title reads. */
async function startedOn(title: string) {
  const host = world!.host;
  const task = await makeTask(host, { projectId: world!.projectId, title, assignee: 'g0' });
  const started = await host.request('POST', `/v1/board/tasks/${task.id}/start`, {
    body: {},
    headers: { ...as('owner'), 'x-fy-request-id': crypto.randomUUID() },
  });
  const read = await host.request('GET', `/v1/board/tasks/${task.id}`, { headers: as('owner') });
  const held = read.json<{ task: { assignee?: string } }>().task.assignee;
  const ferret =
    held === undefined || held === 'g0'
      ? undefined
      : await host.request('GET', `/v1/ferrets/${held}`, { headers: as('owner') });
  return { started, held, ferret, task };
}

const TITLES: readonly (readonly [string, string])[] = [
  ['spaces', 'Badge colour'],
  ['an emoji', 'Ship the badge 🚀 today'],
  ['Chinese', '修复徽章颜色'],
  ['a colon, quotes and &', `Fix: "badge" & 'footer'`],
  ['signs only', '!!! ???'],
  ['a long word and an emoji past the cut', `${'a'.repeat(119)}🚀tail`],
  ['70 emoji', '🚀'.repeat(70)],
  ['200 characters', Array.from({ length: 5 }, (_, index) => `${'abcdefghij'.repeat(4)}${String(index)}`).join(' ')],
];

describe('his Start on a task', () => {
  for (const [what, title] of TITLES) {
    test(`starts a ferret on a title with ${what}, and the title stays the title`, async () => {
      const { started, held, ferret } = await startedOn(title);

      expect(started.body).not.toContain('callsign must start with a letter');
      expect(started.status).toBe(200);
      expect(held).not.toBe('g0');
      expect(held).toBeDefined();
      // The ferret has its normal name (a callsign), not the sentence.
      expect(held).toMatch(/^[a-z][a-z0-9-]*$/u);
      expect(ferret?.body).toContain(sessionTitleOf(title) as string);
    });
  }

  test('two tasks with one title both start, on two different ferrets', async () => {
    const one = await startedOn('Same title');
    const two = await startedOn('Same title');

    expect(one.started.status).toBe(200);
    expect(two.started.status).toBe(200);
    expect(one.held).toBeDefined();
    expect(two.held).toBeDefined();
    expect(one.held).not.toBe(two.held);
  });

  test('the ferret and its title are still there after the daemon restarts', async () => {
    const { held, ferret } = await startedOn('Badge colour 🚲 page');
    expect(held).toBeDefined();
    expect(ferret?.body).toContain('Badge colour 🚲 page');

    world = { ...world!, host: await world!.host.restart() };
    const again = await world.host.request('GET', `/v1/ferrets/${held}`, { headers: as('owner') });

    expect(again.status).toBe(200);
    expect(again.body).toContain('Badge colour 🚲 page');
  });

  test('his Start pressed twice holds ONE ferret, not two', async () => {
    const host = world!.host;
    const task = await makeTask(host, { projectId: world!.projectId, title: 'Pressed twice', assignee: 'g0' });
    const press = async () =>
      await host.request('POST', `/v1/board/tasks/${task.id}/start`, {
        body: {},
        headers: { ...as('owner'), 'x-fy-request-id': crypto.randomUUID() },
      });

    const first = await press();
    const second = await press();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.json<{ ferret: string }>().ferret).toBe(first.json<{ ferret: string }>().ferret);
  });

  test('a refused start reads as a sentence, not a code', async () => {
    const host = world!.host;
    const task = await makeTask(host, { projectId: world!.projectId, title: 'Nowhere', assignee: 'g0' });
    await host.request('PUT', `/v1/board/projects/${world!.projectId}/switch`, {
      body: { on: false },
      headers: as('owner'),
    });
    const refused = await host.request('POST', `/v1/board/tasks/${task.id}/start`, {
      body: {},
      headers: { ...as('owner'), 'x-fy-request-id': crypto.randomUUID() },
    });
    await host.request('PUT', `/v1/board/projects/${world!.projectId}/switch`, {
      body: { on: true },
      headers: as('owner'),
    });

    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body).toMatch(/[a-z]{3,} [a-z]{2,} [a-z]{2,}/u);
  });
});
