/**
 * c58-37 PR6: MOVE A FERRET ONTO ANOTHER LOGIN of the same harness (`POST /v1/ferrets/:ferretId/move` naming another runtime),
 * through the real moves module over the registry's record, the runner's pane and the ferret's own session documents.
 *
 * The v4 contracts these hold are `boot-lifecycle.test.ts`' migrate half (the same-family refusal and its ordering, the
 * smaller-window refusal, the gate, "a clean pane migrates", the bound conversation going WITH the session) and
 * `session-migrate.test.ts`' refusal taxonomy, now with the ferret's own harness home (the conversation never leaves it)
 * and Runtimes' `runtime.start` (`resolve` + `catalog?`) deciding what the target serves.
 *
 * Every refusal is held to the same bar as the v4 ones: it leaves `ferret.json`, `config.json` and `state.json`
 * byte-identical, and the live pane untouched.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import type { TestHost } from '@ferretry/kernel/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { err, ok } from '@ferretry/std';
import {
  type FerretId,
  FerretsPort,
  PERSON_ORIGIN,
  FerretConfigFile,
  FerretFiles,
  FerretStateFile,
  RUNTIME_START_KEY,
  RuntimeStart,
  type RuntimeStartResolution,
  type RuntimeStartSource,
} from '../../../../contract/index.ts';
import type { RuntimeModelCatalog } from '../../../../contract/view/runtime-control.ts';
import { FakeHarness, FakeRunner, FakeRunnerFailure } from '../../../../contract/testing/index.ts';
import { INTERRUPTED_LAUNCH_JOB } from '../../../../daemon/modules/interrupted-launches.ts';
import { ferretId } from '../../../../contract/testing/index.ts';
import { loginTimeline } from '../../../../daemon/lib/ferrets/launch-evidence.ts';
import type { FerretRecord } from '../../../../contract/ids.ts';
import { fakeLogins, host, portConsumer } from './route-fixture.ts';

const MAIN = 'claude-main';
const TWO = 'claude-two';
const CODEX = 'codex-main';
const OPUS = 'claude-opus-5';
const SONNET = 'claude-sonnet-5';

const choice = (value: string, context: number, isDefault = false, efforts = ['low', 'high']) => ({
  value,
  label: value,
  context,
  ...(isDefault ? { isDefault: true as const } : {}),
  reasoningEfforts: efforts.map(effort => ({ value: effort })),
});
const catalog = (
  harness: 'claude' | 'codex',
  choices: RuntimeModelCatalog['choices'],
  customIds = false,
): RuntimeModelCatalog => ({
  harness,
  source: 'wrapper-inventory',
  choices,
  catalog: { id: 'models', label: 'Models', customIds },
});

/** What each published runtime serves; a runtime NOT here does not exist. `claude-two` has a SMALLER window for opus. */
const CATALOGS: Record<string, RuntimeModelCatalog> = {
  [MAIN]: catalog('claude', [choice(OPUS, 1_000_000), choice(SONNET, 200_000, true)]),
  [TWO]: catalog('claude', [choice(OPUS, 200_000), choice(SONNET, 200_000, true)]),
  'claude-big': catalog('claude', [choice(OPUS, 1_000_000, true), choice(SONNET, 1_000_000)]),
  'claude-twin': catalog('claude', [choice(OPUS, 1_000_000), choice(SONNET, 200_000, true)]),
  'claude-bare': { harness: 'claude', source: 'wrapper-inventory', choices: [] },
  [CODEX]: catalog('codex', [choice('gpt-9', 400_000, true)]),
};
const LOGINS: Record<string, string> = {
  [MAIN]: 'login-main',
  [TWO]: 'login-two',
  'claude-big': 'login-big',
  'claude-twin': 'login-main',
};

/** The name `claude-two`'s owner gave it: a move takes it, the record keeps the stored one. */
const NAMED = 'The second one';

interface Source extends RuntimeStartSource {
  resolved: string[];
}

const runtimeSource = (options: { readonly catalog?: boolean } = {}): Source => {
  const source: Source = {
    resolved: [],
    login: async () => ({ ok: true }),
    resolve: async (asked): Promise<RuntimeStartResolution> => {
      const runtime = asked === NAMED ? TWO : asked;
      source.resolved.push(runtime);
      const found = CATALOGS[runtime];
      if (found === undefined) return { ok: false, sentence: `there is no runtime named ${runtime}` };
      return {
        ok: true,
        harness: found.harness === 'codex' ? 'codex' : 'claude-code',
        login: LOGINS[runtime] ?? 'login-other',
        ...(asked === runtime ? {} : { runtime }),
      };
    },
    ...(options.catalog === false ? {} : { catalog: async (runtime: string) => CATALOGS[runtime] }),
  };
  return source;
};

const runtimesPlugin = (source: RuntimeStartSource) =>
  implementDaemon(
    definePlugin({
      id: 'runtimes',
      title: 'Runtimes (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RuntimeStart, key: RUNTIME_START_KEY }] },
    }),
    { build: () => ({ hooks: { 'runtime.start:runtimes': source } }) },
  );

/** The agent is at its prompt: a ferret that says it is WORKING with nothing visible is refused, as in v4. */
function atPrompt(h: TestHost, id: string): void {
  const state = h.state('ferrets');
  state.plant(
    FerretStateFile,
    (state.raw(FerretStateFile, id) ?? '').replace(/"status":"[a-z_]+"/u, '"status":"awaiting_user"'),
    id,
  );
}

interface Base {
  readonly h: TestHost;
  readonly runner: FakeRunner;
  readonly harness: FakeHarness;
  readonly source: Source;
}

async function build(options: {
  readonly runner?: FakeRunner;
  readonly harness?: FakeHarness;
  readonly source?: Source;
  readonly warden?: boolean;
}): Promise<Base> {
  const runner = options.runner ?? new FakeRunner();
  const harness = options.harness ?? new FakeHarness();
  const source = options.source ?? runtimeSource();
  // `ps` answers an empty table: the pane's process tree holds nothing, so the gate has no work to protect.
  const spawn = async () => ({ exitCode: 0, signal: null, stdout: 'PID PPID ELAPSED ARGS\n', stderr: '' });
  const h = await host([], {
    harness,
    runner,
    spawn,
    plugins: [runtimesPlugin(source), fakeLogins(), ...(options.warden === true ? [portConsumer('warden')] : [])],
  });
  return { h, runner, harness, source };
}

/**
 * One booted host that several tests start their own ferret on: a host costs a boot and its first start, a later start
 * on it almost nothing, and a test that only reads and moves ITS ferret leaves the others as they were. A test that
 * changes the runner, the harness or the source gets a host of its own instead.
 */
function shared(options: { readonly warden?: boolean } = {}) {
  let base: Promise<Base> | undefined;
  afterAll(async () => await (await base)?.h.stop());
  return {
    get: async () => {
      base ??= build(options);
      return await base;
    },
  };
}
const lane = shared();
const warden = shared({ warden: true });
let ferrets = 0;

/** A ferret STARTED on `MAIN` (so its record, its session documents and its pane are the ones a start makes), at its prompt. */
async function boot(
  options: {
    readonly runner?: FakeRunner;
    readonly harness?: FakeHarness;
    readonly source?: Source;
    readonly start?: Record<string, unknown>;
    /** Also load a `warden` plugin, so a test can reach the composed Ferrets port with its own move options. */
    readonly warden?: boolean;
  } = {},
  on?: ReturnType<typeof shared>,
) {
  const { h, runner, harness, source } = await (on?.get() ?? build(options));
  ferrets += 1;
  const started = await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': `start-${ferrets}` },
    body: { folder: '/work/lead', name: `lead${ferrets}`, runtime: MAIN, ...options.start },
  });
  expect(started.status).toBe(201);
  const id = started.json<{ id: FerretId }>().id;
  await h.settle();
  atPrompt(h, id);
  runner.starts = 0;
  const handle = await runner.paneOf(ferretId(id));
  return { h, runner, harness, source, id, handle: handle as string, launches: harness.launched.length };
}

const move = async (h: TestHost, id: string, body: Record<string, unknown>) =>
  await h.request('POST', `/v1/ferrets/${id}/move`, {
    headers: { 'x-fy-request-id': `move-${Math.random()}` },
    body: { agent: TWO, ...body },
  });

/** Every document a refused move must leave exactly as it was. */
const documents = (h: TestHost, id: string) => [
  h.state('ferrets').raw(FerretFiles, id),
  h.state('ferrets').raw(FerretConfigFile, id),
  h.state('ferrets').raw(FerretStateFile, id),
];
const configOf = (h: TestHost, id: string) =>
  JSON.parse(h.state('ferrets').raw(FerretConfigFile, id) ?? '{}') as Record<string, unknown>;
const recordOf = (h: TestHost, id: string) =>
  JSON.parse(h.state('ferrets').raw(FerretFiles, id) ?? '{}') as Record<string, unknown>;

describe('moving a ferret onto another login of its harness', () => {
  test('a clean pane moves: the old pane is replaced by one on the other runtime and login, resuming the SAME conversation', async () => {
    const { h, runner, harness, id, handle, launches } = await boot({}, lane);
    const conversation = recordOf(h, id).harnessConversation;
    expect(conversation).toBe(`conv-${id}`);

    const answer = await move(h, id, {});

    expect(answer.status).toBe(200);
    expect(await runner.alive(handle as never)).toBe(false);
    expect(runner.starts).toBe(1);
    expect(harness.launched).toHaveLength(launches + 1);
    const spec = harness.launched.at(-1);
    expect(spec?.runtime).toBe(TWO);
    expect(spec?.login).toBe('login-two');
    // The ferret's conversation went with it: resumed by the id it was bound to, never a fresh one.
    expect(spec?.harnessConversation).toBe(conversation as string);
    expect(recordOf(h, id)).toMatchObject({ runtime: TWO, login: 'login-two', harnessConversation: conversation });
    expect(configOf(h, id)).toMatchObject({ agent: TWO, harness: 'claude', runtimeGeneration: 2 });
    expect(configOf(h, id).moves).toMatchObject([{ from: MAIN, to: TWO }]);
  });

  test('a move onto a runtime by the name its owner gave it is planned and recorded under its stored name', async () => {
    const { h, id } = await boot({}, lane);

    const answer = await move(h, id, { agent: NAMED });

    expect(answer.status).toBe(200);
    expect(recordOf(h, id)).toMatchObject({ runtime: TWO, login: 'login-two' });
    expect(configOf(h, id)).toMatchObject({ agent: TWO });
  });

  test('the model it is on goes with it when the target serves it, and the window it runs in is the target’s', async () => {
    const { h, harness, id } = await boot({ start: { model: SONNET } }, lane);

    const answer = await move(h, id, {});

    expect(answer.status).toBe(200);
    expect(harness.launched.at(-1)?.model).toBe(SONNET);
    expect(configOf(h, id)).toMatchObject({ model: SONNET, launchModelSource: 'requested' });
  });

  test('a ferret on the source runtime’s DEFAULT lands on the target’s own default (the default does not follow it)', async () => {
    const { h, harness, id } = await boot({}, lane);

    const answer = await move(h, id, { agent: 'claude-big' });

    expect(answer.status).toBe(200);
    expect(harness.launched.at(-1)?.model).toBe(OPUS);
    expect(configOf(h, id)).toMatchObject({ model: OPUS, launchModelSource: 'account-default' });
  });

  test('a model the request names is the one the target runs, and the person picked it', async () => {
    const { h, harness, id } = await boot({}, lane);

    const answer = await move(h, id, { model: OPUS, allowContextDowngrade: true });

    expect(answer.status).toBe(200);
    expect(harness.launched.at(-1)?.model).toBe(OPUS);
    expect(configOf(h, id)).toMatchObject({ model: OPUS, launchModelSource: 'requested' });
  });

  test('the effort carries over when the target model takes it, and is dropped (the login’s own) when it does not', async () => {
    const kept = await boot({ start: { model: SONNET, effort: 'high' } }, lane);
    expect((await move(kept.h, kept.id, {})).status).toBe(200);
    expect(kept.harness.launched.at(-1)?.effort).toBe('high');

    const dropped = await boot({ start: { model: SONNET, effort: 'xhigh' } }, lane);
    expect((await move(dropped.h, dropped.id, {})).status).toBe(200);
    expect(dropped.harness.launched.at(-1)?.effort).toBeUndefined();
  });

  test('a ferret can move onward and back: the conversation is still the one it started with', async () => {
    const { h, harness, id } = await boot({}, lane);
    const conversation = recordOf(h, id).harnessConversation;

    expect((await move(h, id, {})).status).toBe(200);
    // The relaunched agent is mid-turn until it settles; back at its prompt, it moves again.
    atPrompt(h, id);
    expect((await move(h, id, { agent: MAIN, allowContextDowngrade: true })).status).toBe(200);

    expect(harness.launched.at(-1)?.runtime).toBe(MAIN);
    expect(harness.launched.at(-1)?.harnessConversation).toBe(conversation as string);
    expect(configOf(h, id).moves).toMatchObject([
      { from: MAIN, to: TWO },
      { from: TWO, to: MAIN },
    ]);
  });
});

describe('the launch records every launch leaves for the spend meter', () => {
  const record = (h: TestHost, id: string) => recordOf(h, id) as unknown as FerretRecord;
  const launchesOf = (h: TestHost, id: string) => record(h, id).launches ?? [];

  test('a start records one launch: the login it spends, opening a new conversation', async () => {
    const { h, id } = await boot({}, lane);

    expect(launchesOf(h, id)).toMatchObject([{ login: 'login-main', fresh: true }]);
    expect(loginTimeline(record(h, id))).toEqual({ first: 'login-main', changes: [], transcripts: 1, launches: 1 });
  });

  test('the evidence is part of the ferret record itself, never a second document: config.json carries none', async () => {
    const { h, id } = await boot({}, lane);
    expect((await move(h, id, { agent: MAIN, conversation: 'fresh' })).status).toBe(200);

    expect(configOf(h, id)).not.toHaveProperty('launches');
    expect(record(h, id).earlierConversation).toBe(true);
  });

  test('two runtimes on one login are one sign-in: a move and a Restart onto it change nothing', async () => {
    const { h, id } = await boot({}, lane);

    expect((await move(h, id, { agent: 'claude-twin' })).status).toBe(200);
    atPrompt(h, id);
    expect((await move(h, id, { agent: 'claude-twin' })).status).toBe(200);

    // Neither launch says anything the first did not (same login, same conversation), so neither is kept.
    expect(launchesOf(h, id)).toMatchObject([{ fresh: true }]);
    // ...but every successful launch advances the launch count the cost cache is checked against
    expect(record(h, id).launchCount).toBe(3);
    expect(loginTimeline(record(h, id))).toEqual({ first: 'login-main', changes: [], transcripts: 1, launches: 3 });
  });

  test('a Restart after the runtime was repointed to another login records the login the LAUNCH used, so calls on both sides split', async () => {
    const { h, harness, id } = await boot({}, lane);
    LOGINS[MAIN] = 'login-main-b';
    try {
      expect((await move(h, id, { agent: MAIN })).status).toBe(200);
    } finally {
      LOGINS[MAIN] = 'login-main';
    }

    expect(harness.launched.at(-1)?.login).toBe('login-main-b');
    const timeline = loginTimeline(record(h, id));
    expect(timeline?.first).toBe('login-main');
    expect(timeline?.changes.map(change => change.login)).toEqual(['login-main-b']);
  });

  test('a move onto a runtime of another login is one change, at the move, to that login (never to the runtime)', async () => {
    const { h, id } = await boot({}, lane);

    expect((await move(h, id, {})).status).toBe(200);

    const timeline = loginTimeline(record(h, id));
    expect(timeline?.first).toBe('login-main');
    expect(timeline?.changes.map(change => change.login)).toEqual(['login-two']);
  });

  test('a fresh conversation in place opens a second transcript, which the timeline says', async () => {
    const { h, id } = await boot({}, lane);

    expect((await move(h, id, { agent: MAIN, conversation: 'fresh' })).status).toBe(200);

    expect(launchesOf(h, id)).toMatchObject([{ fresh: true }, { fresh: true }]);
    expect(loginTimeline(record(h, id)).transcripts).toBe(2);
  });
});

describe('every refusal leaves both documents byte-identical and the pane untouched', () => {
  const refused = async (
    shape: Parameters<typeof boot>[0],
    body: Record<string, unknown>,
    expected: { readonly status: number; readonly code: string; readonly says?: string },
  ) => {
    const { h, runner, harness, id, handle, launches } = await boot(shape, shape === undefined ? lane : undefined);
    const before = documents(h, id);
    const answer = await move(h, id, body);
    expect(answer.status).toBe(expected.status);
    expect(answer.json<{ code: string }>().code).toBe(expected.code);
    if (expected.says !== undefined) expect(answer.json<{ error: string }>().error).toContain(expected.says);
    expect(documents(h, id)).toEqual(before);
    expect(await runner.alive(handle as never)).toBe(true);
    expect(runner.starts).toBe(0);
    expect(harness.launched).toHaveLength(launches);
    if (shape !== undefined) await h.stop();
  };

  test('a runtime of ANOTHER harness is not built yet', async () => {
    await refused(undefined, { agent: CODEX }, { status: 503, code: 'agent_unavailable', says: 'another harness' });
  });

  test('a runtime Runtimes cannot resolve is refused in the sentence Runtimes gave', async () => {
    await refused(
      undefined,
      { agent: 'nowhere' },
      { status: 503, code: 'agent_unavailable', says: 'there is no runtime named nowhere' },
    );
  });

  test('a runtime that cannot say what it serves is refused (no catalogue, nothing to plan on)', async () => {
    await refused(
      { source: runtimeSource({ catalog: false }) },
      {},
      { status: 503, code: 'agent_unavailable', says: 'what models' },
    );
  });

  test('a model the target does not serve is refused (unservable_model)', async () => {
    await refused(undefined, { model: 'gpt-none' }, { status: 409, code: 'unservable_model', says: 'gpt-none' });
  });

  test('a smaller window is refused unless it is accepted (context_downgrade), with both windows as data', async () => {
    const { h, runner, harness, id, handle } = await boot({ start: { model: OPUS } }, lane);
    const before = documents(h, id);

    const answer = await move(h, id, {});

    expect(answer.status).toBe(409);
    expect(answer.json<{ code: string }>().code).toBe('context_downgrade_refused');
    expect(answer.json<{ downgrade?: unknown }>().downgrade).toEqual({
      model: OPUS,
      targetWindow: 200_000,
      currentWindow: 1_000_000,
    });
    expect(documents(h, id)).toEqual(before);
    expect(await runner.alive(handle as never)).toBe(true);
    expect(runner.starts).toBe(0);

    // The same request, once accepted, is the move.
    expect((await move(h, id, { allowContextDowngrade: true })).status).toBe(200);
    expect(harness.launched.at(-1)?.model).toBe(OPUS);
  });

  test('converting the conversation onto another harness is not built yet', async () => {
    await refused(
      undefined,
      { conversation: 'convert' },
      { status: 503, code: 'agent_unavailable', says: 'not built yet' },
    );
  });

  test('going back to an earlier conversation is not built yet and never lists the OWNER’s own history', async () => {
    const { h, runner, harness, id, handle } = await boot();
    let listed = 0;
    harness.conversations.list = async () => {
      listed += 1;
      return [{ id: 'owner-newest', updatedAt: '2099-01-01T00:00:00.000Z' }] as never;
    };
    const before = documents(h, id);

    const answer = await move(h, id, { conversation: 'previous' });

    expect(answer.status).toBe(503);
    expect(answer.json<{ error: string }>().error).toContain('not built yet');
    expect(documents(h, id)).toEqual(before);
    expect(await runner.alive(handle as never)).toBe(true);
    expect(listed).toBe(0);
    await h.stop();
  });

  test('a conversation the harness PROVES is not in the ferret’s home is refused, never a silent fresh one (unresumable)', async () => {
    const runner = new FakeRunner();
    const { h, harness, id, handle } = await boot({ runner });
    harness.hasConversation = async () => false;
    const before = documents(h, id);

    const answer = await move(h, id, {});

    expect(answer.status).toBe(409);
    expect(answer.json<{ code: string }>().code).toBe('conversation_unresumable');
    expect(documents(h, id)).toEqual(before);
    expect(await runner.alive(handle as never)).toBe(true);
    expect(runner.starts).toBe(0);

    // Start fresh is the person's explicit choice, and it goes through.
    expect((await move(h, id, { conversation: 'fresh' })).status).toBe(200);
    expect(harness.launched.at(-1)?.harnessConversation).toBeUndefined();
    await h.stop();
  });

  describe('the harness is asked whether the conversation can go BEFORE the pane is stopped', () => {
    const SUBAGENT =
      'this conversation ran a subagent whose separate transcript cannot be copied to the other Claude account';

    test('a conversation the harness would refuse on the target login (a subagent, no account file, over the copy bound) is refused with the pane alive and nothing written', async () => {
      const runner = new FakeRunner();
      const { h, harness, id, handle, launches } = await boot({ runner });
      const asked: Array<{ login: string | undefined; account: unknown; conversation: string }> = [];
      harness.resumeRefusal = async (spec, conversation) => {
        asked.push({ login: spec.login, account: spec.account, conversation });
        return SUBAGENT;
      };
      const before = documents(h, id);

      const answer = await move(h, id, {});

      expect(answer.status).toBe(409);
      expect(answer.json<{ code: string }>().code).toBe('conversation_unresumable');
      expect(answer.json<{ error: string }>().error).toBe(`${SUBAGENT}. Nothing was changed.`);
      // The question named the TARGET's login and the conversation the ferret is bound to.
      expect(asked).toEqual([{ login: 'login-two', account: undefined, conversation: `conv-${id}` }]);
      // Nothing was touched: the same pane lives, no start, no second launch, the documents are byte-identical.
      expect(documents(h, id)).toEqual(before);
      expect(await runner.alive(handle as never)).toBe(true);
      expect(await runner.paneOf(ferretId(id))).toBe(handle as never);
      expect(runner.starts).toBe(0);
      expect(harness.launched).toHaveLength(launches);
      expect(recordOf(h, id)).toMatchObject({ runtime: MAIN });
      await h.stop();
    });

    test('a question that breaks is a refusal too, never a yes', async () => {
      const runner = new FakeRunner();
      const { h, harness, id, handle } = await boot({ runner });
      harness.resumeRefusal = async () => {
        throw new Error('the transcript could not be read');
      };
      const before = documents(h, id);

      const answer = await move(h, id, {});

      expect(answer.status).toBe(409);
      expect(answer.json<{ code: string }>().code).toBe('conversation_unresumable');
      expect(answer.json<{ error: string }>().error).toContain('Nothing was changed.');
      expect(documents(h, id)).toEqual(before);
      expect(await runner.alive(handle as never)).toBe(true);
      expect(runner.starts).toBe(0);
      await h.stop();
    });

    test('a conversation that may go still goes, and it is asked twice: once before anything, once right before the pane is let go', async () => {
      const runner = new FakeRunner();
      const { h, harness, id, handle } = await boot({ runner });
      let asks = 0;
      harness.resumeRefusal = async () => {
        asks += 1;
        return undefined;
      };

      const answer = await move(h, id, {});

      expect(answer.status).toBe(200);
      expect(asks).toBe(2);
      expect(await runner.alive(handle as never)).toBe(false);
      expect(runner.starts).toBe(1);
      expect(recordOf(h, id)).toMatchObject({ runtime: TWO, login: 'login-two' });
      await h.stop();
    });

    test('a ferret that writes between the two questions still moves; one that runs a subagent between them is refused before the pane is let go', async () => {
      const runner = new FakeRunner();
      const writing = await boot({ runner });
      let asks = 0;
      // The answer is asked anew each time: a conversation that only grew is no refusal.
      writing.harness.resumeRefusal = async () => {
        asks += 1;
        return undefined;
      };
      expect((await move(writing.h, writing.id, {})).status).toBe(200);
      expect(asks).toBe(2);
      await writing.h.stop();

      const subagentRunner = new FakeRunner();
      const { h, harness, id, handle, launches } = await boot({ runner: subagentRunner });
      let times = 0;
      harness.resumeRefusal = async () => {
        times += 1;
        return times === 1 ? undefined : SUBAGENT;
      };

      const answer = await move(h, id, {});

      expect(answer.status).toBe(409);
      // The chain a caller reads: the FIRST no is 'unresumable'; the second, right before the stop, is a plain refusal (try later), never another login.
      expect(answer.json<{ code: string }>().code).toBe('move_refused');
      expect(answer.json<{ error: string }>().error).toContain('subagent');
      expect(times).toBe(2);
      // The second question was the last act before the stop: the pane was never let go.
      expect(await subagentRunner.alive(handle as never)).toBe(true);
      expect(subagentRunner.starts).toBe(0);
      expect(harness.launched).toHaveLength(launches);
      expect(recordOf(h, id)).toMatchObject({ runtime: MAIN });
      await h.stop();
    });

    test('the Warden asks beforehand and hears the very sentence the move is refused with: nothing is touched by the question', async () => {
      const runner = new FakeRunner();
      const ctx = await boot({ runner, warden: true, start: { model: SONNET } });
      const port = ctx.h.provided(FerretsPort, 'warden');
      const keep = { model: SONNET };
      const moved = async () =>
        await port.move?.(ferretId(ctx.id), TWO, { origin: PERSON_ORIGIN, movedBy: 'warden', model: SONNET, keep });
      const before = documents(ctx.h, ctx.id);
      const untouched = async () => {
        expect(documents(ctx.h, ctx.id)).toEqual(before);
        expect(await runner.alive(ctx.handle as never)).toBe(true);
        expect(runner.starts).toBe(0);
      };

      ctx.harness.resumeRefusal = async () => SUBAGENT;
      const asked = await port.moveRefusal?.(ferretId(ctx.id), TWO, keep);
      await untouched();
      expect(asked).toBe(`${SUBAGENT}. Nothing was changed.`);
      expect(await moved()).toMatchObject({ ok: false, error: { code: 'unresumable', reason: asked } });

      // Every other refusal from reads alone is known beforehand too: a model the move would not keep, a runtime that is not there.
      expect(await port.moveRefusal?.(ferretId(ctx.id), TWO, { model: OPUS })).toContain('would not keep the model');
      expect(await port.moveRefusal?.(ferretId(ctx.id), 'claude-gone', keep)).toContain('no runtime named claude-gone');
      await untouched();

      // Nothing stands against it: no sentence, and the move goes.
      ctx.harness.resumeRefusal = async () => undefined;
      expect(await port.moveRefusal?.(ferretId(ctx.id), TWO, keep)).toBeUndefined();
      await untouched();
      expect((await moved())?.ok).toBe(true);
      await ctx.h.stop();
    });

    test('a question that cannot be decided is no answer: it rejects, as the move itself would fail', async () => {
      const ctx = await boot({ warden: true });
      await expect(
        ctx.h.provided(FerretsPort, 'warden').moveRefusal!(ferretId('nobody'), TWO, { model: OPUS }),
      ).rejects.toThrow(/no session nobody/u);
      await ctx.h.stop();
    });

    test('a fresh conversation is never judged, and a harness with no such question moves as before', async () => {
      const { h, harness, id } = await boot({});
      let asks = 0;
      harness.resumeRefusal = async () => {
        asks += 1;
        return SUBAGENT;
      };
      // Start fresh is the person's own choice: there is no conversation to carry, so nothing is asked.
      expect((await move(h, id, { conversation: 'fresh' })).status).toBe(200);
      expect(asks).toBe(0);
      await h.stop();

      // A harness that has no such question at all (Codex, the others) is moved as it always was.
      const plain = await boot({});
      expect(plain.harness.resumeRefusal).toBeUndefined();
      expect((await move(plain.h, plain.id, {})).status).toBe(200);
      await plain.h.stop();
    });
  });

  test('a ferret with no recorded conversation cannot resume one (unresumable)', async () => {
    // A harness that never names its conversation (Codex before its first rollout): the record holds none.
    const harness = new FakeHarness();
    const started = harness.start.bind(harness);
    harness.start = async (...args) => {
      const result = await started(...args);
      return result.ok ? ok({ running: result.value.running }) : result;
    };
    const { h, id } = await boot({ harness });
    expect(recordOf(h, id).harnessConversation).toBeUndefined();
    const before = documents(h, id);

    const answer = await move(h, id, {});

    expect(answer.status).toBe(409);
    expect(answer.json<{ code: string }>().code).toBe('conversation_unresumable');
    expect(documents(h, id)).toEqual(before);
    await h.stop();
  });

  test('a pane the runner cannot identify is a blind spot: refused (move_refused), and Move anyway goes through', async () => {
    const runner = new FakeRunner();
    runner.identity = undefined;
    const { h, harness, id, launches } = await boot({ runner });
    const before = documents(h, id);

    const refusedAnswer = await move(h, id, {});

    expect(refusedAnswer.status).toBe(409);
    expect(refusedAnswer.json<{ code: string }>().code).toBe('move_refused');
    // The gate's refusal is journalled; the documents are not touched.
    expect(documents(h, id)).toEqual(before);
    expect(runner.starts).toBe(0);
    expect(harness.launched).toHaveLength(launches);

    expect((await move(h, id, { forceInflight: true })).status).toBe(200);
    expect(runner.starts).toBe(1);
    await h.stop();
  });

  test('a runtime that stops serving between the plan and the launch refuses before the pane is released: nothing was written, to either document', async () => {
    const source = runtimeSource();
    // The plan's own resolve passes; the launch's (the SAME resolution a start uses) finds the runtime off.
    let asked = 0;
    const original = source.resolve.bind(source);
    source.resolve = async runtime => {
      asked += 1;
      return runtime === TWO && asked > 1
        ? { ok: false, sentence: `runtime ${TWO} was switched off` }
        : await original(runtime);
    };
    const { h, runner, harness, id, handle, launches } = await boot({
      source,
      start: { model: SONNET, effort: 'high', fast: true },
    });
    asked = 0;
    const before = documents(h, id);
    const record = recordOf(h, id);

    const answer = await move(h, id, {});

    expect(answer.status).toBe(409);
    expect(answer.json<{ error: string }>().error).toContain('switched off');
    // The pane was never released and the record was never retargeted, and config.json is restamped only once the launch's own
    // refusals have passed (`committed`), so it is untouched byte for byte: the effort and fast mode a move drops are still there.
    expect(await runner.alive(handle as never)).toBe(true);
    expect(runner.starts).toBe(0);
    expect(harness.launched).toHaveLength(launches);
    expect(recordOf(h, id)).toEqual(record);
    expect(documents(h, id).slice(0, 2)).toEqual(before.slice(0, 2));
    await h.stop();
  });
});

describe('a launch that fails AFTER the pane was released starts the ferret again on the login it came from', () => {
  test('the first launch does not come up: it is started once more on the old login and conversation, and the failure says so', async () => {
    const { h, runner, harness, id, launches } = await boot();
    const conversation = recordOf(h, id).harnessConversation;
    let resumes = 0;
    const resume = runner.resume.bind(runner);
    runner.resume = async (...args) => (++resumes === 1 ? err('unavailable' as never) : await resume(...args));

    const answer = await move(h, id, {});

    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.json<{ error: string }>().error).toContain(`started again on ${MAIN}`);
    // The record, the config and the live launch all name the login it came from, on the very conversation it was bound to.
    expect(recordOf(h, id)).toMatchObject({ runtime: MAIN, login: 'login-main', harnessConversation: conversation });
    expect(configOf(h, id)).toMatchObject({ agent: MAIN });
    expect(resumes).toBe(2);
    expect(harness.launched.at(-1)).toMatchObject({
      runtime: MAIN,
      login: 'login-main',
      harnessConversation: conversation,
    });
    expect(harness.launched.length).toBeGreaterThan(launches);
    await h.stop();
  });

  test('both launches fail: the ferret stays stopped on the login it came from, and the failure says so', async () => {
    const { h, runner, id } = await boot();
    runner.resume = async () => err('unavailable' as never);

    const answer = await move(h, id, {});

    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.json<{ error: string }>().error).toContain('could not be started again');
    expect(recordOf(h, id)).toMatchObject({ runtime: MAIN, login: 'login-main' });
    expect(configOf(h, id)).toMatchObject({ agent: MAIN });
    await h.stop();
  });
});

describe('the conversion preview', () => {
  test('answers refused, in a sentence: conversion is not built yet', async () => {
    const { h, id } = await boot({}, lane);

    const answer = await h.request('POST', `/v1/ferrets/${id}/conversion-preview`, { body: { agent: CODEX } });

    expect(answer.status).toBe(200);
    expect(answer.json<{ kind: string; reason: string }>()).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('not built yet'),
    });
  });
});

describe('a crash between the config.json restamp and the record being retargeted', () => {
  /** A move whose pane is released and the process then dies: config.json is restamped, the record is still the source's. */
  async function crashedMove(start: Record<string, unknown> = { model: SONNET, effort: 'high' }) {
    const world = await boot({ start });
    const { h, runner, id } = world;
    const sourceConfig = configOf(h, id);
    const stop = runner.stop.bind(runner);
    // The pane is stopped under the ferret's own queue right after the restamp and before the relaunch retargets the record:
    // the next write (the record's `stopped`) lands and the process dies.
    runner.stop = async handle => {
      h.crashAfterNextWrite();
      await stop(handle);
    };
    await move(h, id, {}).catch(() => undefined);
    // The runner outlives the "process": the daemon that boots next stops panes as an ordinary one does.
    runner.stop = stop;
    return { ...world, sourceConfig };
  }

  test('the crash leaves config.json on the target while the record is on the source (the state the boot has to settle)', async () => {
    const { h, id } = await crashedMove();

    expect(configOf(h, id)).toMatchObject({ agent: TWO });
    expect(recordOf(h, id)).toMatchObject({ runtime: MAIN });
    await h.stop();
  });

  test('after the boot both files agree on the SOURCE: the runtime, the model and the move history are the pane’s truth', async () => {
    const { h, id, sourceConfig } = await crashedMove();

    await h.clock.advance(60_000);
    const again = await h.restart();
    await again.runJob(INTERRUPTED_LAUNCH_JOB);

    const config = configOf(again, id);
    expect(recordOf(again, id)).toMatchObject({ runtime: MAIN, login: 'login-main' });
    expect(config).toMatchObject({ agent: MAIN, model: SONNET, launchReasoningEffort: 'high' });
    for (const key of ['agent', 'model', 'modelHint', 'launchModelSource', 'incarnation', 'runtimeGeneration', 'moves'])
      expect(config[key]).toEqual(sourceConfig[key]);
    expect(config.move).toBeUndefined();
    expect(config.pendingMove).toBeUndefined();
    await again.stop();
  });

  test('a Restart after the boot relaunches on the source account and keeps config.json on it', async () => {
    const { h, id, harness } = await crashedMove();
    await h.clock.advance(60_000);
    const again = await h.restart();
    await again.runJob(INTERRUPTED_LAUNCH_JOB);
    atPrompt(again, id);

    const answer = await move(again, id, { agent: MAIN });

    expect(answer.status).toBe(200);
    expect(harness.launched.at(-1)).toMatchObject({ runtime: MAIN, login: 'login-main' });
    expect(configOf(again, id)).toMatchObject({ agent: MAIN, model: SONNET });
    expect(recordOf(again, id)).toMatchObject({ runtime: MAIN });
    await again.stop();
  });

  test('a move that finished is left on the target by the boot: only its intent is dropped', async () => {
    const { h, id } = await boot();
    expect((await move(h, id, {})).status).toBe(200);
    expect(configOf(h, id).pendingMove).toMatchObject({ from: MAIN, to: TWO });

    await h.clock.advance(60_000);
    const again = await h.restart();
    await again.runJob(INTERRUPTED_LAUNCH_JOB);

    expect(configOf(again, id)).toMatchObject({ agent: TWO });
    expect(configOf(again, id).pendingMove).toBeUndefined();
    expect(recordOf(again, id)).toMatchObject({ runtime: TWO });
    await again.stop();
  });
});

describe('a relaunch that throws something other than a refusal', () => {
  test('answers a fixed sentence, never the raw message of the fault', async () => {
    const { h, runner, id } = await boot();
    // The pane cannot be stopped: the fault escapes the resume as an ordinary Error, which is not a refusal.
    runner.stop = async () => {
      throw new Error('kill failed at /home/someone/.secret/path');
    };

    const answer = await move(h, id, {});

    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(answer.json())).not.toContain('/home/someone');
    expect(answer.json<{ error: string }>().error).toContain('the move report and the journal say why');
    await h.stop();
  });
});

describe('a move that must keep the model and the effort (MoveOptions.keep), over the real planner', () => {
  const via = async (
    ctx: Awaited<ReturnType<typeof boot>>,
    keep: { readonly model: string; readonly effort?: string },
    extra: { readonly model?: string; readonly agent?: string; readonly allowContextDowngrade?: boolean } = {},
  ) =>
    await ctx.h.provided(FerretsPort, 'warden').move?.(ferretId(ctx.id), extra.agent ?? TWO, {
      origin: PERSON_ORIGIN,
      movedBy: 'warden',
      keep,
      ...(extra.model === undefined ? {} : { model: extra.model }),
      ...(extra.allowContextDowngrade === true ? { allowContextDowngrade: true } : {}),
    });

  test('moves, on exactly that model and effort, when the plan lands on them', async () => {
    const ctx = await boot({ warden: true, start: { model: SONNET, effort: 'high' } }, warden);
    const result = await via(ctx, { model: SONNET, effort: 'high' });
    expect(result?.ok).toBe(true);
    expect(ctx.harness.launched.at(-1)).toMatchObject({ runtime: TWO, model: SONNET, effort: 'high' });
  });

  test('refuses before anything is stopped when the plan would land on the target’s DEFAULT model', async () => {
    const ctx = await boot({ warden: true, start: { model: SONNET } }, warden);
    // The model is on record, but only as the source runtime's own default: a move that names none lands on the target's default.
    ctx.h
      .state('ferrets')
      .plant(
        FerretConfigFile,
        JSON.stringify({ ...configOf(ctx.h, ctx.id), model: SONNET, launchModelSource: 'account-default' }),
        ctx.id,
      );
    const before = documents(ctx.h, ctx.id);
    const result = await via(ctx, { model: SONNET }, { agent: 'claude-big' });
    expect(result).toMatchObject({ ok: false, error: { code: 'keep_changed' } });
    expect(documents(ctx.h, ctx.id)).toEqual(before);
    expect(ctx.runner.starts).toBe(0);
    expect(await ctx.runner.alive(ctx.handle as never)).toBe(true);
    // Naming the model (what the Warden does) keeps it, and the move happens.
    const named = await via(ctx, { model: SONNET }, { agent: 'claude-big', model: SONNET });
    expect(named?.ok).toBe(true);
    expect(ctx.harness.launched.at(-1)?.model).toBe(SONNET);
  });

  test('refuses when the target would drop the effort', async () => {
    const ctx = await boot({ warden: true, start: { model: SONNET, effort: 'xhigh' } }, warden);
    const before = documents(ctx.h, ctx.id);
    const result = await via(ctx, { model: SONNET, effort: 'xhigh' });
    expect(result).toMatchObject({ ok: false, error: { code: 'keep_changed' } });
    expect(documents(ctx.h, ctx.id)).toEqual(before);
    expect(ctx.runner.starts).toBe(0);
  });

  test('refuses when the ferret is no longer on the model or effort the caller read (stale), selector included', async () => {
    const ctx = await boot({ warden: true, start: { model: SONNET, effort: 'high' } }, warden);
    const before = documents(ctx.h, ctx.id);
    for (const keep of [
      { model: OPUS, effort: 'high' },
      { model: `${SONNET}[1m]`, effort: 'high' },
      { model: SONNET, effort: 'low' },
    ])
      expect(await via(ctx, keep)).toMatchObject({ ok: false, error: { code: 'keep_changed' } });
    expect(documents(ctx.h, ctx.id)).toEqual(before);
    expect(ctx.runner.starts).toBe(0);
  });

  test('refuses a ferret whose model was switched in the pane after the caller read it', async () => {
    const ctx = await boot({ warden: true, start: { model: SONNET, effort: 'high' } }, warden);
    const state = JSON.parse(ctx.h.state('ferrets').raw(FerretStateFile, ctx.id) ?? '{}') as Record<string, unknown>;
    ctx.h
      .state('ferrets')
      .plant(
        FerretStateFile,
        JSON.stringify({ ...state, observedModel: OPUS, observedModelAt: new Date(Date.now() + 60_000).toISOString() }),
        ctx.id,
      );
    // The window would shrink too, which the caller accepts here, so the refusal is the keep's and nothing else's.
    expect(await via(ctx, { model: SONNET, effort: 'high' }, { allowContextDowngrade: true })).toMatchObject({
      ok: false,
      error: { code: 'keep_changed' },
    });
    expect(ctx.runner.starts).toBe(0);
  });

  describe('a ferret started with no model named that has not answered yet: its first turn met a full login', () => {
    const port = (ctx: Awaited<ReturnType<typeof boot>>) => ctx.h.provided(FerretsPort, 'warden');

    test('is kept on the model its runtime launched it with, also where the other login has another default', async () => {
      const ctx = await boot({ warden: true }, warden);
      expect(await port(ctx).launchFacts(ferretId(ctx.id))).toBeUndefined();
      const keep = await port(ctx).moveKeep?.(ferretId(ctx.id));
      expect(keep).toEqual({ model: SONNET });
      const moved = await via(ctx, { model: SONNET }, { agent: 'claude-big', model: SONNET });
      expect(moved?.ok).toBe(true);
      expect(ctx.harness.launched.at(-1)).toMatchObject({ runtime: 'claude-big', model: SONNET });
    });

    test('is not moved when its runtime launches another model by then: nothing is stopped', async () => {
      const ctx = await boot({ warden: true }, warden);
      const before = documents(ctx.h, ctx.id);
      const result = await via(ctx, { model: OPUS }, { model: OPUS });
      expect(result).toMatchObject({ ok: false, error: { code: 'keep_changed' } });
      expect(documents(ctx.h, ctx.id)).toEqual(before);
      expect(ctx.runner.starts).toBe(0);
    });

    test('is not known where no list says what its runtime launches, or the list cannot be read', async () => {
      const silent = await boot({ warden: true, source: runtimeSource({ catalog: false }) });
      expect(await port(silent).moveKeep?.(ferretId(silent.id))).toBeUndefined();
      await silent.h.stop();
      const broken = await boot({
        warden: true,
        source: { ...runtimeSource(), catalog: async () => await Promise.reject(new Error('unreadable')) },
      });
      expect(await port(broken).moveKeep?.(ferretId(broken.id))).toBeUndefined();
      await broken.h.stop();
    });
  });

  test('what a move has to keep is what the ferret was started on where that was named, with its effort', async () => {
    const ctx = await boot({ warden: true, start: { model: OPUS, effort: 'high' } }, warden);
    const keep = await ctx.h.provided(FerretsPort, 'warden').moveKeep?.(ferretId(ctx.id));
    expect(keep).toEqual({ model: OPUS, effort: 'high' });
  });

  test('a keep without a reported effort compares only the exact model', async () => {
    const ctx = await boot({ warden: true, start: { model: SONNET, effort: 'high' } }, warden);
    const moved = await via(ctx, { model: SONNET }, { model: SONNET });
    expect(moved?.ok).toBe(true);
  });
});

describe('a move whose new program does not take its turn: only an END at its start has its own code', () => {
  const codeOf = async (
    arrange: (runner: FakeRunner) => void,
  ): Promise<{ status: number; code: string; error: string }> => {
    const { h, runner, id } = await boot();
    arrange(runner);
    // The typing tries again after 2 s on the kernel clock (a busy pane): the clock is moved on while the move is under way.
    let over = false;
    const pending = move(h, id, {}).finally(() => {
      over = true;
    });
    while (!over) {
      await h.clock.advance(2_000);
      await Bun.sleep(2);
    }
    const answer = await pending;
    const body = answer.json<{ code: string; error: string }>();
    await h.stop();
    return { status: answer.status, code: body.code, error: body.error };
  };
  /** The new pane takes no turn: the runner says `why` at every try, and the program ends before the last one (or not). */
  const refusing = (why: 'busy' | 'exited', ending: boolean) => (runner: FakeRunner) => {
    runner.deliver = async handle => {
      if (ending) await runner.stop(handle);
      throw new FakeRunnerFailure({ kind: 'not_ready', why });
    };
  };

  test('a program that ended after 3 s (the runner said busy at the last try) and one the runner called exited: the code is ended_at_start', async () => {
    const late = await codeOf(refusing('busy', true));
    const gone = await codeOf(refusing('exited', true));

    expect(late.code).toBe('session_move_ended_at_start');
    expect(gone.code).toBe('session_move_ended_at_start');
  });

  test('a program that lives and is only slow (busy at every try) keeps the ordinary code: nothing says it ended', async () => {
    const slow = await codeOf(refusing('busy', false));

    expect(slow.code).not.toBe('session_move_ended_at_start');
    expect(slow.error).toContain('could not be typed into its pane');
  });

  test('the runner\'s word "exited" over a pane that LIVES (a shell still on its way to claude) is no end: nothing says so but the pane itself', async () => {
    const shell = await codeOf(refusing('exited', false));

    expect(shell.code).not.toBe('session_move_ended_at_start');
  });

  test('a runner that cannot tell whether the pane is there proves nothing: not known is not ended', async () => {
    const unknown = await codeOf(runner => {
      runner.canTell = false;
      refusing('busy', true)(runner);
    });

    expect(unknown.code).not.toBe('session_move_ended_at_start');
  });
});

describe("an older end at a plain resume is nobody's to read: a later move that fails before its pane is let go keeps its own code", () => {
  test('the program ended once at a plain resume, then it was resumed well; a move that cannot open a pane answers an ordinary code', async () => {
    const { h, runner, id } = await boot({ warden: true });
    const port = h.provided(FerretsPort, 'warden');
    const good = runner.deliver.bind(runner);
    await port.stop(ferretId(id), 'now');
    runner.deliver = async handle => {
      await runner.stop(handle);
      throw new FakeRunnerFailure({ kind: 'not_ready', why: 'exited' });
    };
    await port.resume(ferretId(id), 'go on', { origin: PERSON_ORIGIN });
    runner.deliver = good;
    await port.stop(ferretId(id), 'now');
    await port.resume(ferretId(id), 'go on', { origin: PERSON_ORIGIN });
    await h.settle();
    atPrompt(h, id);
    const refuse = async () => err('failed' as never);
    runner.start = refuse as never;
    runner.resume = refuse as never;

    const answer = await move(h, id, {});

    expect(answer.json<{ code: string }>().code).not.toBe('session_move_ended_at_start');
    await h.stop();
  });
});
