import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeProjects } from '@ferretry/plugin-projects/contract/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import {
  FerretDone,
  type FerretDonePayload,
  FerretCauseFiles,
  FerretHistoryFiles,
  FerretFiles,
  type FerretRecord,
  FerretsPort,
  Harnesses,
  PERSON_ORIGIN,
  Runners,
  type StartRequest,
} from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { FerretTasks } from '../../../daemon/lib/board/ferret-tasks.ts';
import { BORDER_PART } from '../../../daemon/lib/work/borders.ts';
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

const harnessPluginOf = (harness: FakeHarness) =>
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
const harnessPlugin = harnessPluginOf(new FakeHarness());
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

/**
 * The owner's own ask, given to `lead`, that nobody triaged: its helper `helper` is refused its claim with the triage command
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

/** A task nobody triaged whose ask is a ferret's own, not the owner's, given to `lead`; its helper `helper` claims it, which starts it on the quick path. */
async function claimed(extra: unknown[] = []) {
  const host = await twoFerrets(extra);
  const made = await host.request('POST', '/v1/board/tasks', {
    body: { ...NEW_TASK, assignee: 'lead', ask: { text: 'Make the badge green.', source: 'session:lead' } },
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
    // The hook is an observe: Board hears it a tick later, never inside the signal's own answer.
    await new Promise(resolve => setTimeout(resolve, 50));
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
      await new Promise(resolve => setTimeout(resolve, 50));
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

    const after = await task();
    expect(after.work.stage).toBe('work');
    expect(after.laneId).not.toBe('done');
    expect(after.work.doneSignalledAt).toBeDefined();
  });
});

describe('the owner’s own ask is triaged before a helper claims it (real daemon)', () => {
  test('a helper’s claim is refused with the one sentence that names the command, and the task is left as it was', async () => {
    const { id, claim, task } = await hisAskClaimed();

    expect(claim.status).not.toBe(200);
    expect(claim.body).toContain(
      `fy task triage ${id} --kind <find-out|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high>`,
    );
    expect(claim.body).toContain('a `--no <question>` answer needs `--discovery <inquiry>`');
    expect(task.work.stage).toBe('triage');
    expect(task.work.triage).toBeUndefined();
    expect(task.assignee).toBe('lead');
  });

  test('its triage as tiny, low risk and clear then puts it to work, marked quick', async () => {
    const { host, id } = await hisAskClaimed();
    const triaged = await host.request('POST', `/v1/board/tasks/${id}/triage`, {
      body: {
        triage: {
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
        },
      },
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

/*
 * THE FIRST START, over the same real Ferrets half. The task becomes the ferret's own only after its launch, so what other plugins tell it
 * (`border` of the general places) must reach the launch by the task the start names.
 */
/** A vault with nothing in it (Board does not depend on the Vault's own fake): a launch asks it for the environment, and that is all. */
const NO_SECRETS = {
  names: async () => [],
  childEnvironment: async () => ({ ok: true, value: { names: [], toJSON: () => ({ names: [] }) } }),
  stillAdmitted: async () => undefined,
};

test('a ferret started on a task carries what another plugin says about that task from its first launch', async () => {
  const harness = new FakeHarness();
  const asked: unknown[] = [];
  const world = await boot({
    directories: { '/work/a': '/work/a', '/work/b': '/work/b' },
    uses: {
      places: {
        says: async () => [],
        planLines: async () => [],
        border: async (...args: unknown[]) => {
          asked.push(args);
          return 'Stay on the shelf Tea.';
        },
      },
    },
    realFerrets: {
      plugins: [ferrets, harnessPluginOf(harness), runnerPlugin] as never,
      fakes: { gate: new FakeGate(), vault: NO_SECRETS },
    },
  });
  const { host } = world;
  try {
    const made = await host.request('POST', '/v1/board/tasks', { body: NEW_TASK, headers: as('owner') });
    const id = made.json<{ task: { id: string } }>().task.id;
    /** A start as the Board makes it: through Ferrets' port, on a person's word. */
    const start = async (folder: string, card?: string) => {
      let done = false;
      const answer = host
        .provided(FerretsPort, 'board')
        .start(
          {
            folder,
            prompt: 'Work.',
            by: 'board',
            ...(card === undefined ? {} : { options: { card } }),
          } as StartRequest,
          PERSON_ORIGIN,
        )
        .finally(() => {
          done = true;
        });
      for (let turn = 0; turn < 2_000 && !done; turn += 1) {
        await host.clock.advance(50);
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(await answer).toMatchObject({ ok: true });
      return harness.launched.at(-1)?.parts.filter(part => 'id' in part && part.id === BORDER_PART);
    };
    expect(await start('/work/a', id)).toEqual([
      { kind: 'instruction', id: BORDER_PART, text: 'Stay on the shelf Tea.' },
    ]);
    expect(asked[0]).toMatchObject([{ kind: 'task', id }, 'work']);
    expect(asked).toHaveLength(1);
    // A start that names no task has none at its launch: nobody is asked, and no such part is there.
    expect(await start('/work/b')).toEqual([]);
    expect(asked).toHaveLength(1);
  } finally {
    await host.stop();
  }
}, 60_000);
