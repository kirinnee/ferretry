import { afterAll, afterEach, beforeAll, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import {
  FerretDone,
  type FerretDonePayload,
  FerretCauseFiles,
  FerretHistoryFiles,
  FerretFiles,
  FerretWaitFiles,
  type FerretRecord,
  Harnesses,
  Runners,
} from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock } from '@ferretry/kernel/testing';
import { FerretTasks } from '../../../daemon/lib/board/ferret-tasks.ts';
import { HeldReady } from '../../../daemon/lib/board/held-ready.ts';
import { as, boot, makeTask, NEW_TASK } from './harness.ts';

/**
 * `fy signal done` reaching the Board, over the REAL Ferrets signal route and the real Board half in one host (D1 of the
 * Work walk: Ferrets said nothing after a completion, so a quick task never reached Done by its helper's done).
 */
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
  createdAt: T0,
  stateAt: T0,
});

const harnessPlugin = implementDaemon(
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
);
const runnerPlugin = implementDaemon(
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
);

/**
 * Ferrets needs a Vault to boot, and a signal never touches one (Board has no dependency on the Vault's own fake): a vault that
 * fails the test loudly if anything ever does.
 */
const unusedVault = new Proxy(
  {},
  {
    get: (_target, name) => {
      throw new Error(`the signal route must not use the vault (${String(name)})`);
    },
  },
);

/** A host with two real ferrets planted: `lead` and its helper `helper`. */
async function twoFerrets(extra: unknown[] = []) {
  const world = await boot({
    realFerrets: {
      plugins: [ferrets, harnessPlugin, runnerPlugin, ...extra] as never,
      fakes: { gate: new FakeGate(), vault: unusedVault },
    },
  });
  for (const each of [record('lead'), record('helper', 'lead')])
    world.host.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await world.host.restart();
}

/** Tiny, low risk and clear: at work at once. */
const TINY = {
  kind: 'make',
  size: 'tiny',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
};

/**
 * The owner's own ask, given to `lead`, that nobody triaged: its helper `helper` is refused its claim and sent to its lead
 * (it would have been started on the quick path before), and nothing is written.
 */
async function hisAskClaimed(extra: unknown[] = []) {
  const host = await twoFerrets(extra);
  const made = await host.request('POST', '/v1/board/tasks', {
    body: { ...NEW_TASK, assignee: 'lead' },
    headers: as('owner'),
  });
  const id = made.json<{ task: { id: string } }>().task.id;
  const claim = await host.request('POST', `/v1/board/tasks/${id}`, {
    body: { action: 'claim' },
    headers: as('ferret:helper'),
  });
  const task = (await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
    task: { assignee: string | null; work: { stage: string; triage?: unknown } };
  }>().task;
  return { host, id, claim, task };
}

/**
 * Until Board has written what a done moves. The hook is an observe: Board hears the done after the signal has answered, and on a busy
 * computer it writes later than any fixed wait. It ends: what never comes fails, by its name.
 */
async function written(what: string, there: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 10_000;
  while (!(await there())) {
    if (Date.now() > end) throw new Error(`Board never wrote ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** A part of a task of `lead` that is triaged and at work; its helper `helper` claims it, which starts it on the quick path. */
async function claimed(extra: unknown[] = []) {
  const host = await twoFerrets(extra);
  const above = await host.request('POST', '/v1/board/tasks', {
    body: { ...NEW_TASK, title: 'All badges', assignee: 'lead' },
    headers: as('owner'),
  });
  const over = above.json<{ task: { id: string } }>().task.id;
  const begun = await host.request('POST', `/v1/board/tasks/${over}/triage`, {
    body: { triage: TINY },
    headers: as('owner'),
  });
  expect(begun.status === 200 ? 'ok' : begun.body).toBe('ok');
  const made = await host.request('POST', '/v1/board/tasks', {
    body: {
      ...NEW_TASK,
      assignee: 'lead',
      ask: { text: 'Make the badge green.', source: 'session:lead' },
      parent: { id: over },
    },
    headers: as('owner'),
  });
  expect(made.status === 200 ? 'ok' : made.body).toBe('ok');
  const id = made.json<{ task: { id: string } }>().task.id;
  const claim = await host.request('POST', `/v1/board/tasks/${id}`, {
    body: { action: 'claim' },
    headers: as('ferret:helper'),
  });
  expect(claim.status === 200 ? 'ok' : claim.body).toBe('ok');
  const task = async () =>
    (await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: { laneId: string; work: { stage: string; doneSignalledAt?: string; triage?: { quick?: boolean } } };
    }>().task;
  const signalDone = async (message: string) => {
    const signalled = await host.request('POST', '/v1/ferrets/helper/signal', {
      body: { kind: 'done', message },
      headers: as('ferret:helper'),
    });
    expect(signalled.status === 200 ? 'ok' : signalled.body).toBe('ok');
  };
  return { host, id, task, signalDone };
}

describe('a helper’s `fy signal done` reaches the board over the real signal route', () => {
  test('a late done after the owner stopped the helper leaves its focused quick task untouched', async () => {
    const { host, task } = await claimed();
    const signalled = spyOn(FerretTasks.prototype, 'signalled');
    try {
      expect((await host.request('POST', '/v1/ferrets/helper/stop', { body: {}, headers: as('owner') })).status).toBe(
        200,
      );
      // What Board derives from the roster (who touched the task last) moves when a ferret stops. The stop settles first, then
      // `before` is read: the late done is the only thing the comparison below judges.
      const stopped = async () =>
        (await host.request('GET', '/v1/ferrets/helper', { headers: as('owner') })).json<{ state: string }>().state;
      for (let waited = 0; (await stopped()) !== 'stopped'; waited += 25) {
        if (waited > 5_000) throw new Error('the helper never read as stopped');
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const before = await task();
      const doneCount = () => host.published.filter(event => event.event === FerretDone.name).length;
      const beforeDone = doneCount();
      expect(
        (
          await host.request('POST', '/v1/ferrets/helper/signal', {
            body: { kind: 'done', message: 'too late' },
            headers: as('ferret:helper'),
          })
        ).status,
      ).toBe(200);
      await new Promise(resolve => setTimeout(resolve, 50));
      const summary = (await host.request('GET', '/v1/ferrets/helper', { headers: as('owner') })).json<{
        finishedAt?: string;
      }>();
      expect(summary.finishedAt).toBeUndefined();
      const history = (host.state('ferrets').raw(FerretHistoryFiles, 'helper') ?? '')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { type: string });
      expect(history.filter(event => event.type === 'session.completed')).toHaveLength(0);
      expect(doneCount()).toBe(beforeDone);
      expect(signalled.mock.calls).toEqual([]);
      expect(await task()).toEqual(before);
    } finally {
      signalled.mockRestore();
      await host.stop();
    }
  });

  test('a stopped pane whose finishedAt write failed completes on retry and tells Board exactly once', async () => {
    const heard: FerretDonePayload[] = [];
    const listener = implementDaemon(
      definePlugin({
        id: 'done-listener',
        title: 'Done listener',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: { takes: [{ hook: FerretDone }] },
      }),
      { build: () => ({ hooks: { 'ferret.done': (payload: FerretDonePayload) => void heard.push(payload) } }) },
    );
    const { host, task } = await claimed([listener]);
    const signalled = spyOn(FerretTasks.prototype, 'signalled');
    const files = host.state('ferrets').files;
    const set = files.set.bind(files);
    let failed = false;
    const write = spyOn(files, 'set').mockImplementation((path, value) => {
      if (!failed && path === 'helper/waiting.json' && JSON.parse(value).finishedAt !== undefined) {
        failed = true;
        throw new Error('finishedAt failed');
      }
      return set(path, value);
    });
    const say = async (message: string) =>
      await host.request('POST', '/v1/ferrets/helper/signal', {
        body: { kind: 'done', message },
        headers: as('ferret:helper'),
      });
    try {
      expect((await say('built and tested')).status).toBe(500);
      expect(failed).toBe(true);
      expect((await task()).work.stage).toBe('work');
      expect((await say('built and tested')).status).toBe(200);
      expect((await say('duplicate')).status).toBe(200);
      await written('the task as done', async () => (await task()).work.stage === 'done');
      expect((await task()).work.stage).toBe('done');
      const history = (host.state('ferrets').raw(FerretHistoryFiles, 'helper') ?? '')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { type: string });
      expect(history.filter(event => event.type === 'session.completed')).toHaveLength(1);
      expect(heard).toEqual([{ ferret: ferretId('helper'), message: 'built and tested' }]);
      expect(signalled.mock.calls).toEqual([[ferretId('helper'), 'built and tested']]);
    } finally {
      write.mockRestore();
      signalled.mockRestore();
      await host.stop();
    }
  });

  test('a quick task with no PR reaches Done by its helper’s done', async () => {
    const { task, signalDone } = await claimed();
    expect((await task()).work.triage?.quick).toBe(true);
    expect((await task()).work.stage).toBe('work');

    await signalDone('built and tested');
    await written('the task as done', async () => (await task()).work.stage === 'done');

    const after = await task();
    expect(after.work.stage).toBe('done');
    expect(after.laneId).toBe('done');
  });
});

describe('a done while the task’s PR is still open', () => {
  test('is recorded and the task stays at work: only the PR’s end may finish it', async () => {
    const { host, id, task, signalDone } = await claimed();
    const linked = await host.request('POST', `/v1/board/tasks/${id}`, {
      body: { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' },
      headers: as('ferret:helper'),
    });
    expect(linked.status === 200 ? 'ok' : linked.body).toBe('ok');

    await signalDone('PR is up');
    await written('the done on the task', async () => (await task()).work.doneSignalledAt !== undefined);

    const after = await task();
    expect(after.work.stage).toBe('work');
    expect(after.laneId).not.toBe('done');
    expect(after.work.doneSignalledAt).toBeDefined();
  });
});

describe('the owner’s own ask is triaged before a helper claims it (real daemon)', () => {
  test('a helper’s claim is refused with the one sentence that sends it to its lead, and the task is left as it was', async () => {
    const { id, claim, task } = await hisAskClaimed();

    expect(claim.status).not.toBe(200);
    expect(claim.body).toContain(`&${id} is not triaged yet: ask your lead to triage it. Your own work goes on.`);
    expect(task.work.stage).toBe('triage');
    expect(task.work.triage).toBeUndefined();
    expect(task.assignee).toBe('lead');
  });

  test('its triage as tiny, low risk and clear then puts it to work, marked quick', async () => {
    const { host, id } = await hisAskClaimed();
    const triaged = await host.request('POST', `/v1/board/tasks/${id}/triage`, {
      body: { triage: TINY },
      headers: as('owner'),
    });
    expect(triaged.status === 200 ? 'ok' : triaged.body).toBe('ok');

    const after = (await host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
      task: { laneId: string; work: { stage: string; triage?: { quick?: boolean } } };
    }>().task;
    expect(after.work.stage).toBe('work');
    expect(after.work.triage?.quick).toBe(true);
  });
});

/**
 * The notice for a task still in New, followed WORD BY WORD with the REAL `fy` (a separate process) against the real daemon halves in
 * this host: the ferret that said done itself, and its lead reading about its helper. (The owner's own Start is the route test in
 * `unit/parity/jobs.test.ts`: it needs a launch this host cannot make.) The process talks to a loopback forwarder that hands every
 * request to the host as the caller its token names.
 */
const REPO_ROOT = join(import.meta.dir, '../../../../../..');
const CLI_DIR = join(REPO_ROOT, 'packages/cli');
const COMMAND: readonly string[] =
  (process.env.CLI_BIN ?? '') !== '' ? [process.env.CLI_BIN as string] : ['bun', join(CLI_DIR, 'bin/fy.ts')];
const generated = readFileSync(join(CLI_DIR, 'src/generated/commands.ts'), 'utf8');
const kernelContract = /^\s*kernel: \{ contract: "([0-9a-f]+)"/mu.exec(generated)?.[1] ?? '';
const PLUGINS = {
  protocol: 1,
  plugins: [
    { id: 'kernel', on: true, contract: kernelContract },
    ...[...generated.matchAll(/\{ id: "([^"]+)", contract: "([0-9a-f]+)"/gu)].map(([, id, contract]) => ({
      id,
      on: true,
      contract,
    })),
  ],
};

const CALLERS: Readonly<Record<string, string>> = {
  'owner-token': 'owner',
  fys_lead: 'ferret:lead',
  fys_helper: 'ferret:helper',
};

let home = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let world: Awaited<ReturnType<typeof setup>> | undefined;
const conversation = fakeConversation();

async function setup(extra: FerretRecord[] = [], causes: { ferret: string; lines: string }[] = []) {
  const FOLDER = mkdtempSync(join(tmpdir(), 'fy-real-notice-folder-'));
  const projects = fakeProjects({ folders: [FOLDER] } as never);
  const booted = await boot({
    uses: { projects, conversation },
    realFerrets: {
      plugins: [ferrets, harnessPlugin, runnerPlugin] as never,
      fakes: { gate: new FakeGate(), vault: unusedVault },
    },
  });
  for (const each of [record('lead'), record('helper', 'lead'), ...extra])
    booted.host.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  for (const each of causes) booted.host.state('ferrets').plant(FerretCauseFiles, each.lines, each.ferret);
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

/** Runs the real `fy` as `who` (the owner, or a ferret with its own session credential) and returns what it printed. */
const fy = async (who: 'owner' | 'lead' | 'helper', ...args: string[]) => {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([name, value]) => value !== undefined && !name.startsWith('FY_')),
  ) as Record<string, string>;
  const identity =
    who === 'owner' ? { FY_TOKEN: 'owner-token' } : { FY_SESSION_TOKEN: `fys_${who}`, FY_SESSION_ID: who };
  const proc = Bun.spawn([...COMMAND, ...args], {
    env: {
      ...base,
      NO_COLOR: '1',
      HOME: home,
      FY_HOME: join(home, 'fy-home'),
      FY_URL: `http://127.0.0.1:${String(server?.port)}`,
      ...identity,
    },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  console.log(
    `$ fy ${args.join(' ')}  [as ${who}] -> exit ${String(code)}\n${out.trim()}${err.trim() === '' ? '' : `\n(stderr) ${err.trim()}`}`,
  );
  return { code, out, err };
};

const stageOf = async (id: string): Promise<string> => {
  const read = await world?.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') });
  return read?.json<{ task: { work: { stage: string } } }>().task.work.stage ?? 'unknown';
};
/** Every note a task carries, whoever wrote it: the Board writes the words it could not hand to an ended ferret on the task. */
const notesOf = async (): Promise<string[]> => {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return void value.forEach(walk);
    if (typeof value !== 'object' || value === null) return;
    const row = value as { type?: unknown; text?: unknown };
    if (row.type === 'note' && typeof row.text === 'string') found.push(row.text);
    for (const each of Object.values(value)) walk(each);
  };
  const listed = await world!.host.request('GET', '/v1/board/tasks');
  walk(JSON.parse(listed.body as string));
  return found;
};

/**
 * The words the Board told a ferret about a task: those that reached its chat, else — this host has no launch to start an ENDED
 * ferret again (its `done` ended its launch), so the Board writes the same words as a note on the task, "Not delivered: …" — those.
 */
const heardBy = async (ferret: string, about: string): Promise<string[]> => {
  // The notice is told by the done hook, after the signal route has answered: wait for it (up to five seconds).
  for (let tries = 0; tries < 50; tries += 1) {
    const heard = ((await conversation.sends(ferretId(ferret) as never)) as { sends: { message: string }[] }).sends
      .map(send => send.message)
      .filter(message => message.includes(about));
    const noted = (await notesOf()).filter(text => text.startsWith('Not delivered:') && text.includes(about));
    if (heard.length > 0 || noted.length > 0) return [...heard, ...noted];
    await Bun.sleep(100);
  }
  return [];
};

describe('the notice for a task still in New, followed with the real fy', () => {
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'fy-real-notice-'));
    world = await setup();
    const host = world.host;
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async request => {
        const url = new URL(request.url);
        if (url.pathname === '/v1/health') return Response.json({ protocol: 1, version: '5.0.0' });
        if (url.pathname === '/v1/plugins') return Response.json(PLUGINS);
        const token = (request.headers.get('authorization') ?? '').replace(/^Bearer /u, '');
        const caller = CALLERS[token];
        if (caller === undefined) return Response.json({ error: 'unknown token' }, { status: 401 });
        const text = request.method === 'GET' ? '' : await request.text();
        const answer = await host.request(request.method, `${url.pathname}${url.search}`, {
          ...(text === '' ? {} : { body: JSON.parse(text) }),
          headers: { ...as(caller), 'x-fy-request-id': request.headers.get('x-fy-request-id') ?? crypto.randomUUID() },
        });
        return new Response(answer.body, { status: answer.status, headers: { 'content-type': 'application/json' } });
      },
    });
  });
  afterAll(async () => {
    server?.stop(true);
    await rm(home, { recursive: true, force: true });
  });

  test('the ferret that said done itself reads the notice, then triages the task', async () => {
    const task = await makeTask(world!.host, { projectId: world!.projectId, assignee: 'lead' });
    await fy('lead', 'task', 'focus', `&${task.id}`);

    const first = await fy('lead', 'signal', 'done', 'shipped it');
    const heard = (await heardBy('lead', `&${task.id} is still in New`)).join('\n');
    console.log(`lead heard:\n${heard}`);
    expect(first.code).toBe(0);
    expect(heard).toContain(`fy task triage ${task.id} --kind`);
    expect(await stageOf(task.id)).toBe('triage');

    await fy('lead', 'task', 'triage', `&${task.id}`, '--kind', 'make', '--size', 'tiny', '--risk', 'low');
    expect(await stageOf(task.id)).toBe('work');
    // The done said above ended this launch ("once per launch", Ferrets): the notice that wakes the ferret opens a new launch, whose done
    // is told again. This host has no launch to revive, so the finishing act is the unit test's (`ferret-tasks.test.ts`); here the
    // real `fy` shows the first done, the notice and the triage.
  });

  test('its lead reading about its helper: triage, then the named stage commands finish the child, not the ask', async () => {
    const his = await makeTask(world!.host, { projectId: world!.projectId, assignee: 'lead' });
    // The lead hands its helper a task under his ask, as a lead does: the task is the lead's own.
    const made = await world!.host.request('POST', '/v1/board/tasks', {
      body: {
        kind: 'feature',
        title: 'Helper part',
        projectId: world!.projectId,
        parent: { id: his.id },
        assignee: 'helper',
        ask: { text: 'Make the badge green.', source: 'session:lead' },
      },
      headers: as('ferret:lead'),
    });
    expect(made.status).toBe(200);
    const child = made.json<{ task: { id: string } }>().task;
    await fy('helper', 'task', 'focus', `&${child.id}`);
    await fy('helper', 'signal', 'done', 'shipped it');
    const heard = (await heardBy('lead', `&${child.id} is still in New`)).join('\n');
    console.log(`lead heard about the helper:\n${heard}`);
    expect(heard).toContain(`fy task stage ${child.id} built`);
    expect(heard).toContain(`fy task stage ${child.id} done`);
    expect(heard).toContain('Do not run `fy signal done`');
    expect(await stageOf(child.id)).toBe('triage');

    await fy('lead', 'task', 'triage', `&${his.id}`, '--kind', 'make', '--size', 'tiny', '--risk', 'low');
    expect(await stageOf(child.id)).toBe('work');
    await fy('lead', 'task', 'stage', `&${child.id}`, 'built');
    await fy('lead', 'task', 'stage', `&${child.id}`, 'done');

    expect(await stageOf(child.id)).toBe('done');
    expect(await stageOf(his.id)).toBe('work');
  });
});

/**
 * The Board's words to an ENDED lead, over the REAL Ferrets plugin and the real cause reader (the cause lines are planted in the
 * ferret's own `causes.jsonl`; nothing is faked between the Board and the record): a lead the owner or the Warden stopped, whose
 * record is damaged, or that a round or a money limit stopped, is never started by the Board's "still in New" words; they become
 * one note on the task. One that ended by itself is tried (this host has no launch, so the note then says the start failed).
 */
describe('the Board’s words to an ended lead, through the real cause record', () => {
  const T = '2026-11-06T09:00:00.000Z';
  const stopBy = (actor: unknown) =>
    `${JSON.stringify({ format: 1, at: T, act: 'stop', actor, reason: 'because', bootId: 'b1' })}\n`;
  const ROWS = [
    { name: 'owner', causes: stopBy({ kind: 'owner' }), says: 'stopped on purpose' },
    { name: 'warden', causes: stopBy({ kind: 'warden' }), says: 'stopped on purpose' },
    { name: 'damaged', causes: 'this line is no cause record\n', says: 'stopped on purpose' },
    {
      name: 'loops',
      causes: stopBy({ kind: 'plugin', id: 'loops' }),
      says: 'stopped by its limit or its round; not started again',
    },
    {
      name: 'usage',
      causes: stopBy({ kind: 'plugin', id: 'usage' }),
      says: 'stopped by its limit or its round; not started again',
    },
    { name: 'crashed', causes: '', says: 'was not started again (' },
  ] as const;
  let leads: Awaited<ReturnType<typeof setup>> | undefined;

  beforeAll(async () => {
    const records: FerretRecord[] = [];
    for (const row of ROWS) {
      const lead = {
        ...record(`lead-${row.name}`),
        state: 'stopped',
        ...(row.name === 'crashed' ? { cause: { kind: 'agent_crashed', exitCode: 1 } } : {}),
      } as FerretRecord;
      records.push(lead, record(`help-${row.name}`, `lead-${row.name}`));
    }
    leads = await setup(
      records,
      ROWS.filter(row => row.causes !== '').map(row => ({ ferret: `lead-${row.name}`, lines: row.causes })),
    );
  });

  for (const row of ROWS) {
    test(`a ${row.name} lead: ${row.says}`, async () => {
      const host = leads!.host;
      const lead = `lead-${row.name}`;
      const helper = `help-${row.name}`;
      const his = await makeTask(host, { projectId: leads!.projectId, assignee: lead });
      const made = await host.request('POST', '/v1/board/tasks', {
        body: {
          kind: 'feature',
          title: `Helper part ${row.name}`,
          projectId: leads!.projectId,
          parent: { id: his.id },
          assignee: helper,
          ask: { text: 'Make the badge green.', source: `session:${lead}` },
        },
        headers: as(`ferret:${lead}`),
      });
      expect(made.status === 200 ? 'ok' : made.body).toBe('ok');
      const child = made.json<{ task: { id: string } }>().task;
      await host.request('POST', `/v1/board/tasks/${child.id}`, {
        body: { action: 'focus' },
        headers: as(`ferret:${helper}`),
      });
      await host.request('POST', `/v1/ferrets/${helper}/signal`, {
        body: { kind: 'done', message: 'shipped it' },
        headers: as(`ferret:${helper}`),
      });

      let note: string | undefined;
      for (let tries = 0; tries < 50 && note === undefined; tries += 1) {
        const listed = await host.request('GET', '/v1/board/tasks', { headers: as('owner') });
        const found: string[] = [];
        const walk = (value: unknown): void => {
          if (Array.isArray(value)) return void value.forEach(walk);
          if (typeof value !== 'object' || value === null) return;
          const entry = value as { type?: unknown; text?: unknown };
          if (entry.type === 'note' && typeof entry.text === 'string') found.push(entry.text);
          for (const each of Object.values(value)) walk(each);
        };
        walk(JSON.parse(listed.body as string));
        note = found.find(text => text.startsWith('Not delivered:') && text.includes(`&${child.id} is still in New`));
        if (note === undefined) await Bun.sleep(100);
      }

      expect(note).toContain(row.says);
      // Nothing reached its chat, and a ferret the Board refused to start is the ferret it found.
      expect(((await conversation.sends(ferretId(lead) as never)) as { sends: unknown[] }).sends).toEqual([]);
      if (row.name !== 'crashed') {
        const kept = JSON.parse(host.state('ferrets').raw(FerretFiles, lead) ?? '{}') as { state?: string };
        expect(kept.state).toBe('stopped');
      }
    });
  }
});

/**
 * A DONE THE BOARD MISSED (`daemon/lib/board/missed-done.ts`): the daemon stopped right after it had answered, or the Board's write failed. The same real signal
 * route and real Board half, a real restart, and everything read back through the routes, as a person's page reads it.
 */
const SECOND = 1_000;
const HOUR = 3_600 * SECOND;

interface Seen {
  readonly laneId: string;
  readonly assignee: string | null;
  readonly work: {
    readonly stage: string;
    readonly doneSignalledAt?: string;
    readonly answer?: { readonly text: string };
  };
  readonly parent: { readonly id: string };
  readonly history: readonly { readonly type: string; readonly text?: string }[];
}

const deaf: (Mock<FerretTasks['signalled']> | Mock<HeldReady['turnEnded']>)[] = [];
afterEach(() => {
  for (const each of deaf.splice(0)) each.mockRestore();
});

/** `lead` has a task at work; its helper `helper` holds a part of it, on the quick path. `full`: no project may run anything, with dispatch on or off. */
async function missedWorld(full?: 'on' | 'off') {
  const clock = fixedClock(T0);
  const projects = fakeProjects();
  const find = projects.find.bind(projects);
  /** The project is archived, so its board is read-only; the conversation of a ferret is there, or cannot be read. */
  const now = { archived: false, readable: true, said: [] as object[] };
  const booted = await boot({
    clock,
    store: new StubAsksV2Store(),
    through: withAgendas,
    ...(full === undefined
      ? {}
      : { config: { 'board.yaml': { work: { dispatch: full, capacity: { defaultProject: { maxRunning: 0 } } } } } }),
    uses: {
      projects: Object.assign(projects, {
        find: async (id: never) => (now.archived ? { id, name: 'Shop', archivedAt: T0 } : await find(id)),
      }),
      conversation: Object.assign(fakeConversation(), {
        transcriptEvents: async () =>
          now.readable
            ? { ok: true, value: { events: now.said } }
            : { ok: false, error: { code: 'unavailable', message: 'the journal is busy' } },
      }),
    },
    realFerrets: {
      plugins: [ferrets, harnessPlugin, runnerPlugin] as never,
      fakes: { gate: new FakeGate(), vault: unusedVault },
    },
  });
  for (const each of [
    record('lead'),
    record('helper', 'lead'),
    { ...record('gone', 'lead'), state: 'stopped' as const },
  ])
    booted.host.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  let host = await booted.host.restart();
  const post = async (path: string, body: object, who = 'owner') => {
    const answer = await host.request('POST', path, { body, headers: as(who) });
    expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
    return answer;
  };
  const above = (await post('/v1/board/tasks', { ...NEW_TASK, title: 'All badges', assignee: 'lead' })).json<{
    task: { id: string };
  }>().task.id;
  await post(`/v1/board/tasks/${above}/triage`, { triage: TINY });
  const id = (
    await post('/v1/board/tasks', {
      ...NEW_TASK,
      assignee: 'lead',
      ask: { text: 'Make the badge green.', source: 'session:lead' },
      parent: { id: above },
    })
  ).json<{ task: { id: string } }>().task.id;
  await clock.advance(SECOND);
  await post(`/v1/board/tasks/${id}`, { action: 'claim' }, 'ferret:helper');
  await clock.advance(SECOND);
  const task = async (of = id): Promise<Seen> =>
    (await host.request('GET', `/v1/board/tasks/${of}`, { headers: as('owner') })).json<{ task: Seen }>().task;
  const ferret = async () =>
    (await host.request('GET', '/v1/ferrets/helper', { headers: as('owner') })).json<{
      state: string;
      finishedAt?: string;
    }>();
  const signalDone = async (message?: string, by = 'helper') =>
    await post(
      `/v1/ferrets/${by}/signal`,
      { kind: 'done', ...(message === undefined ? {} : { message }) },
      `ferret:${by}`,
    );
  /** Real turns of the loop until `is` holds: the Board writes on a worker, and the clock here never moves by itself. */
  const until = async (what: string, is: () => Promise<boolean>) => {
    for (let tries = 0; tries < 400; tries += 1) {
      if (await is()) return;
      await Bun.sleep(25);
    }
    throw new Error(`never came: ${what}`);
  };
  return {
    ...booted,
    clock,
    id,
    post,
    task,
    ferret,
    signalDone,
    until,
    notes: async (of = id) =>
      (await task(of)).history.flatMap(event => (event.type === 'note' ? [event.text ?? ''] : [])),
    /** The ferret's done is answered, and the daemon stops before the Board has heard it, or has looked at its last turn. */
    lost: async (message?: string, by = 'helper') => {
      const ear = spyOn(FerretTasks.prototype, 'signalled').mockImplementation(async () => null);
      const eye = spyOn(HeldReady.prototype, 'turnEnded').mockImplementation(async () => undefined);
      deaf.push(ear, eye);
      await signalDone(message, by);
      await until('the hook of the done', async () => ear.mock.calls.length === 1);
      ear.mockRestore();
      eye.mockRestore();
      expect((await task()).work.stage).toBe('work');
      await clock.advance(SECOND);
    },
    /**
     * The daemon starts again; `job` is the first of its jobs that runs. The clock goes on meanwhile, about as fast as a real one: a read of the Board that ran
     * out while the clock was moved rests half a second before it asks again, and on a clock that stands still that rest never ends.
     */
    start: async (job = 'board-missed-done') => {
      let over = false;
      const work = (async () => {
        host = await host.restart();
        await host.runJob(job);
      })().finally(() => {
        over = true;
      });
      while (!over) {
        await Bun.sleep(20);
        if (!over) await clock.advance(20);
      }
      await work;
    },
    /** The planner looks once: in a full project what nobody works on waits for a slot. */
    plan: async () => {
      await host.runJob('board-work-plan');
    },
    sweep: async () => {
      await host.runJob('board-sweep');
    },
    state: () => host.state('ferrets'),
    now,
    stop: async () => await host.stop(),
  };
}

const LINK = { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' };

describe('the daemon stopped right after it had answered a done', () => {
  test('the next start makes it up with the ferret’s own words, once, and starts nobody', async () => {
    const w = await missedWorld();
    await w.lost('built and tested');
    expect(await w.notes()).toEqual([]);

    await w.start();
    const after = await w.task();
    expect(after.work.stage).toBe('done');
    expect(after.laneId).toBe('done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    expect((await w.ferret()).state).toBe('stopped');

    await w.start();
    expect((await w.task()).history).toEqual(after.history);
    await w.stop();
  });

  for (const job of ['board-work-plan', 'board-sweep'])
    test(`${job} is the first to run: it waits for the made-up done, so nobody else gets the task`, async () => {
      const w = await missedWorld();
      await w.lost('built and tested');
      await w.clock.advance(HOUR);
      await w.start(job);
      const after = await w.task();
      expect(after.work.stage).toBe('done');
      expect(after.assignee).toBe('helper');
      await w.stop();
    });

  test('a pull request is still open: the done is recorded, and the task stays at work', async () => {
    const w = await missedWorld();
    await w.post(`/v1/board/tasks/${w.id}`, LINK, 'ferret:helper');
    await w.clock.advance(SECOND);
    await w.lost('PR is up');
    await w.start();
    const after = await w.task();
    expect(after.work.stage).toBe('work');
    expect(after.work.doneSignalledAt).toBeDefined();
    await w.stop();
  });

  test('the ferret gave no words: the stock sentence of its summary is not taken for its own', async () => {
    const w = await missedWorld();
    await w.lost();
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['signalled done']);
    await w.stop();
  });

  test('it stopped even before the finish was written: the cause of the ferret’s end says it', async () => {
    const w = await missedWorld();
    await w.lost('built and tested');
    w.state().plant(FerretWaitFiles, JSON.stringify({ format: 1 }), 'helper');
    await w.start();
    expect((await w.ferret()).finishedAt).toBeUndefined();
    expect((await w.task()).work.stage).toBe('done');
    await w.stop();
  });
});

describe('a missed done leaves the task alone', () => {
  const untouched = async (between: (w: Awaited<ReturnType<typeof missedWorld>>) => Promise<void>) => {
    const w = await missedWorld();
    await w.lost('built and tested');
    await between(w);
    const before = await w.task();
    await w.start();
    const after = await w.task();
    expect(after.history).toEqual(before.history);
    expect(after.work.stage).toBe('work');
    await w.stop();
  };

  test('its lead put it back to work since, because the owner wants it so', async () => {
    await untouched(async w => {
      await w.post(`/v1/board/tasks/${w.id}/stage`, { stage: 'built', reason: 'it looks right' }, 'ferret:lead');
      await w.clock.advance(SECOND);
      const back = { stage: 'work', reason: 'the colour is still wrong' };
      await w.post(`/v1/board/tasks/${w.id}/stage`, back, 'ferret:lead');
    });
  });

  test('it was given to another ferret since', async () => {
    await untouched(async w => void (await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'lead' })));
  });

  test('its lead took it back since and gave it to the same ferret again: a new round', async () => {
    await untouched(async w => {
      const give = async (to: string) => await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: to });
      await give('lead');
      await w.clock.advance(SECOND);
      await give('helper');
    });
  });

  test('it finished more than 24 hours ago, and nobody knows when the daemon last ran', async () => {
    await untouched(async w => await w.clock.advance(25 * HOUR));
  });
});

test('a computer that was off for three days: the done from just before is made up', async () => {
  const w = await missedWorld();
  await w.start('board-sweep');
  await w.lost('built and tested');
  await w.clock.advance(72 * HOUR);
  await w.start();
  expect((await w.task()).work.stage).toBe('done');
  await w.stop();
});

describe('the Board’s write of a done fails', () => {
  test('once: it is there after the next try, with one note', async () => {
    const w = await missedWorld();
    w.refuseWrites();
    await w.signalDone('built and tested');
    await w.until('the first pause', async () => w.clock.pending() > 0);
    w.refuseWrites(null);
    await w.clock.advance(SECOND);
    await w.until('the done', async () => (await w.task()).work.stage === 'done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });

  test('every time: the tries end, and the next start makes it up', async () => {
    const w = await missedWorld();
    w.refuseWrites();
    await w.signalDone('built and tested');
    for (const pause of [1, 5, 30]) {
      await Bun.sleep(300);
      await w.clock.advance(pause * SECOND);
    }
    await Bun.sleep(300);
    w.refuseWrites(null);
    await w.clock.advance(HOUR);
    await Bun.sleep(300);
    expect((await w.task()).work.stage).toBe('work');
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });

  test('it landed and only its answer was lost: it is not written a second time', async () => {
    const w = await missedWorld();
    w.failReadsAfterNextCommit();
    await w.signalDone('built and tested');
    await w.until('the first pause', async () => w.clock.pending() > 0);
    w.restoreReads();
    await w.clock.advance(SECOND);
    await Bun.sleep(300);
    expect((await w.task()).work.stage).toBe('done');
    expect(await w.notes()).toEqual(['done: built and tested']);
    await w.stop();
  });
});

describe('a done that wrote nothing on purpose is not a missed one', () => {
  test('its board is archived: nothing at two starts; unarchived, the next start makes it up', async () => {
    const w = await missedWorld();
    await w.lost('built and tested');
    const before = await w.task();
    w.now.archived = true;
    await w.start();
    await w.start();
    expect((await w.task()).history).toEqual(before.history);
    w.now.archived = false;
    await w.start();
    expect((await w.task()).work.stage).toBe('done');
    await w.stop();
  });

  /** `lead` works on the task the daemon made for the owner's first message, and nothing else ever happened to it. */
  const asked = async (w: Awaited<ReturnType<typeof missedWorld>>) => {
    const made = await w.post('/v1/board/tasks', {
      ...NEW_TASK,
      assignee: 'lead',
      ask: { text: 'On which day do we get new fruit?', source: 'owner (first message)' },
    });
    const id = made.json<{ task: { id: string } }>().task.id;
    await w.post(`/v1/board/tasks/${id}`, { action: 'focus' }, 'ferret:lead');
    await w.clock.advance(SECOND);
    return id;
  };
  const at = new Date(Date.parse(T0) + 2.5 * SECOND).toISOString();
  const question = { kind: 'message', role: 'user', text: 'On which day do we get new fruit?', timestamp: at };
  const answer = { kind: 'message', role: 'assistant', text: 'On Tuesdays.', timestamp: at };
  const change = {
    kind: 'tool-call',
    role: 'assistant',
    call: { id: '1', name: 'Edit', input: { file_path: '/shop/a.ts' } },
    timestamp: at,
  };

  test('it only answered a question: nothing at two starts', async () => {
    const w = await missedWorld();
    const id = await asked(w);
    w.now.said = [question, answer];
    await w.lost('told you', 'lead');
    const before = (await w.task(id)).history;
    await w.start();
    await w.start();
    expect((await w.task(id)).history).toEqual(before);
    await w.stop();
  });

  test('its conversation cannot be read yet: nothing, and right as soon as it can be', async () => {
    const w = await missedWorld();
    const id = await asked(w);
    w.now.said = [question, change, answer];
    w.now.readable = false;
    await w.lost('changed the day', 'lead');
    const before = (await w.task(id)).history;
    await w.start();
    expect((await w.task(id)).history).toEqual(before);
    w.now.readable = true;
    await w.until('the pause', async () => w.clock.pending() > 0);
    await w.clock.advance(60 * SECOND);
    await w.until('the note', async () => (await w.notes(id)).includes('done: changed the day'));
    await w.stop();
  });
});

/** The owner's own question, a Discovery at work with `lead`. */
const discovery = async (w: Awaited<ReturnType<typeof missedWorld>>): Promise<string> => {
  const made = await w.post('/v1/board/tasks', {
    ...NEW_TASK,
    title: 'Gate opening time',
    assignee: 'lead',
    ask: { text: 'When does the gate open?', source: 'owner' },
  });
  const id = made.json<{ task: { id: string } }>().task.id;
  await w.post(`/v1/board/tasks/${id}/triage`, { triage: { ...TINY, kind: 'find-out' } }, 'ferret:lead');
  await w.store.write(id as never, async current => ({
    task: { ...(current as object), work: { ...(current as Seen).work, topic: { ferret: 'lead', id: 'A7' } } } as never,
    result: undefined,
  }));
  await w.post(`/v1/board/tasks/${id}`, { action: 'focus' }, 'ferret:lead');
  await w.clock.advance(SECOND);
  expect((await w.task(id)).work.stage).toBe('work');
  return id;
};
const WORDS = 'The gate opens at seven.';
const answersTold = (w: Awaited<ReturnType<typeof missedWorld>>) =>
  w.everyAsk().filter(ask => JSON.stringify(ask).includes(WORDS) && ask.state === 'open');

for (const dispatch of ['off', 'on'] as const)
  describe(`a done while the task waits for a slot, dispatch ${dispatch}`, () => {
    /** Its ferret said done and ended, the Board did not hear it, and the planner lets the task wait. */
    const waiting = async () => {
      const w = await missedWorld(dispatch);
      const id = await discovery(w);
      await w.lost(WORDS, 'lead');
      await w.plan();
      expect((await w.task(id)).work.stage).toBe('stalled');
      return { ...w, id };
    };
    const ended = async (w: Awaited<ReturnType<typeof waiting>>) => {
      const after = await w.task(w.id);
      expect({ stage: after.work.stage, lane: after.laneId, answer: after.work.answer?.text }).toEqual({
        ...{ stage: 'done', lane: 'done', answer: WORDS },
      });
      expect((await w.notes(w.id)).filter(note => note.startsWith('done'))).toEqual([`done: ${WORDS}`]);
      await w.sweep();
      expect(answersTold(w)).toHaveLength(1);
    };

    /** Its ferret said done, and the planner lets the task wait before the Board hears it: `hears` lets it. */
    const early = async () => {
      const w = await missedWorld(dispatch);
      const id = await discovery(w);
      const real = FerretTasks.prototype.signalled;
      let hears = (): void => undefined;
      const heard = new Promise<void>(resolve => {
        hears = resolve;
      });
      const ear = spyOn(FerretTasks.prototype, 'signalled').mockImplementation(async function (
        this: FerretTasks,
        ...said: Parameters<FerretTasks['signalled']>
      ) {
        await heard;
        return await real.apply(this, said);
      });
      deaf.push(ear);
      await w.signalDone(WORDS, 'lead');
      await w.until('the done', async () => ear.mock.calls.length === 1);
      await w.plan();
      expect((await w.task(id)).work.stage).toBe('stalled');
      return { ...w, id, hears };
    };

    test('the planner was faster than the done: the task ends, and its answer stands on the agenda once', async () => {
      const w = await early();
      w.hears();
      await w.until('the end', async () => (await w.task(w.id)).work.stage === 'done');
      await ended(w);
      await w.stop();
    });

    test('the task went to another ferret before the done was heard: it is a word on it, and it goes on waiting', async () => {
      const w = await early();
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'helper' });
      w.hears();
      await w.until('the word', async () => (await w.notes(w.id)).includes(`done: ${WORDS}`));
      const after = await w.task(w.id);
      expect([after.assignee, after.work.stage, after.work.answer]).toEqual(['helper', 'stalled', undefined]);
      await w.stop();
    });

    test('the done was missed and is made up at the next start: the same', async () => {
      const w = await waiting();
      await w.start();
      await ended(w);
      await w.stop();
    });

    test('an older Board only noted the done: the next start ends the task and writes no second note', async () => {
      const w = await waiting();
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'note', text: `done: ${WORDS}` }, 'ferret:lead');
      await w.start();
      await ended(w);
      const { history } = await w.task(w.id);
      await w.start();
      expect((await w.task(w.id)).history).toEqual(history);
      await w.stop();
    });

    test('it was only noted, and the owner gave the task to another ferret since: it stays', async () => {
      const w = await waiting();
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'note', text: `done: ${WORDS}` }, 'ferret:lead');
      await w.clock.advance(SECOND);
      await w.post(`/v1/board/tasks/${w.id}`, { action: 'assign', assignee: 'helper' });
      await w.start();
      const after = await w.task(w.id);
      expect([after.assignee, after.work.stage, after.work.answer]).toEqual(['helper', 'stalled', undefined]);
      await w.stop();
    });

    test('a done without a word ends no Discovery there either, and the wait is over', async () => {
      const w = await missedWorld(dispatch);
      const id = await discovery(w);
      await w.lost(undefined, 'lead');
      await w.plan();
      await w.start();
      const after = await w.task(id);
      expect([after.work.stage, after.work.answer]).toEqual(['work', undefined]);
      expect(await w.notes(id)).toContain('signalled done');
      await w.stop();
    });

    test('a task that waits and was never done goes on waiting', async () => {
      const w = await waiting();
      const made = await w.post('/v1/board/tasks', {
        ...NEW_TASK,
        title: 'Second badge',
        assignee: 'lead',
        ask: { text: 'Make the second badge green.', source: 'session:lead' },
        parent: { id: (await w.task()).parent.id },
      });
      const other = made.json<{ task: { id: string } }>().task.id;
      await w.post(`/v1/board/tasks/${other}`, { action: 'claim' }, 'ferret:gone');
      await w.plan();
      const before = await w.task(other);
      expect(before.work.stage).toBe('stalled');
      await w.start();
      await w.plan();
      await ended(w);
      expect(await w.task(other)).toMatchObject({
        assignee: 'gone',
        work: { stage: 'stalled' },
        history: before.history,
      });
      await w.stop();
    });
  });
