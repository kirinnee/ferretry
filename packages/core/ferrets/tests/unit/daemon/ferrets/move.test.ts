import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { FakeHarness, ferretId } from '../../../../contract/testing/index.ts';
import { err } from '@ferretry/std';
import { serviceMove } from './service-move.ts';
import { SessionMoveError } from '../../../../daemon/lib/runtime/mounts/session-move.ts';
import { additivesFixture } from './additives-fixture.ts';

const policy = { automatic: false, dedupeSharedRecoveryScope: false, replaceLiveTerminal: true } as const;
/** Where a move onto another runtime of the same harness relaunches (what the moves module recorded). */
const target = async () => ({ runtime: 'claude-two', harness: 'claude-code' as const, conversation: 'conv-fern' });
/** Where a move onto a codex runtime relaunches: its own converted conversation and the model the move planned. */
const codexTarget = async () => ({
  runtime: 'codex-two',
  harness: 'codex' as const,
  conversation: 'codex-conv',
  model: 'gpt-9',
});

test('S42 a move relaunches through the ordinary launch: the harness names the home, prepareHome runs, a new token is issued', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const before = (await f.service.handle(f.id))!;
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), target);
  const outcome = await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(outcome.disposition).toBe('revived');
  // The OLD pane is gone and a NEW one runs: never two panes for one ferret.
  expect(await f.runner.alive(before)).toBe(false);
  const after = (await f.service.handle(f.id))!;
  expect(after).not.toBe(before);
  expect(await f.runner.alive(after)).toBe(true);
  expect(f.runner.starts).toBe(2);
  // Every launch spec is Ferrets' own: the home is the harness's answer, prepared before the runner was asked.
  expect(f.harness.prepared).toHaveLength(2);
  for (const spec of f.harness.launched) expect(spec.home).toBe(await f.harness.homeFor(f.id));
  expect(f.tokens.holds(f.id)).toBe(true);
});

test('what is seen once the old pane is gone joins the words the ferret is started with; a look that fails adds nothing', async () => {
  const relaunched = async (afterPane: (() => Promise<string | undefined>) | undefined, message?: string) => {
    const f = additivesFixture();
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const before = (await f.service.handle(f.id))!;
    let aliveAtTheLook: boolean | undefined;
    const said: unknown[] = [];
    f.ports.history = async (_ferret, type, data) => {
      if (type === 'session.resumed') said.push((data as { message?: string }).message);
    };
    const resumed = await f.service.resume(f.id, message, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      ...(afterPane === undefined
        ? {}
        : {
            afterPane: async () => {
              aliveAtTheLook = await f.runner.alive(before);
              return await afterPane();
            },
          }),
    });
    expect(resumed.ok).toBe(true);
    return { said, aliveAtTheLook };
  };
  expect(await relaunched(async () => 'one call may have been cut', 'go on')).toEqual({
    said: ['go on\n\none call may have been cut'],
    aliveAtTheLook: false,
  });
  expect((await relaunched(async () => undefined, 'go on')).said).toEqual(['go on']);
  expect((await relaunched(async () => await Promise.reject(new Error('unread')), 'go on')).said).toEqual(['go on']);
  expect((await relaunched(async () => 'one call may have been cut')).said).toEqual(['one call may have been cut']);
  expect((await relaunched(undefined, 'go on')).said).toEqual(['go on']);
});

test('S42 a move whose launch is refused (shared home) throws a refusal and leaves no second pane', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  f.harness.homeFor = async () => '/home/agent-homes/../shared' as never;
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), target);
  await expect(resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy })).rejects.toThrow();
  expect(f.runner.starts).toBe(1);
});

test('move(ferret, runtime) hands the runtime to the moves flow and answers the ferret’s summary', async () => {
  const f = additivesFixture();
  const seen: unknown[] = [];
  f.ports.move = async (ferret, runtime, options) => {
    seen.push({ ferret, runtime, options });
  };
  const moved = await f.service.move(f.id, 'codex-two', { origin: PERSON_ORIGIN, model: 'gpt', movedBy: 'owner' });
  expect(seen).toEqual([
    { ferret: f.id, runtime: 'codex-two', options: { origin: PERSON_ORIGIN, model: 'gpt', movedBy: 'owner' } },
  ]);
  expect(moved.ok && moved.value.id).toBe(f.id);
});

test('a refused move answers its own code and sentence; an unbuilt part answers plugin_unavailable', async () => {
  const f = additivesFixture();
  f.ports.move = async () => {
    throw new SessionMoveError('harness_mismatch', 'a move stays on the same kind of harness');
  };
  expect(await f.service.move(f.id, 'codex', { origin: PERSON_ORIGIN })).toEqual({
    ok: false,
    error: { code: 'harness_mismatch', reason: 'a move stays on the same kind of harness' },
  });
  f.ports.move = async () => {
    throw new ApiError(503, 'The account inventory is not built yet.', 'plugin_unavailable');
  };
  expect(await f.service.move(f.id, 'codex', { origin: PERSON_ORIGIN })).toEqual({
    ok: false,
    error: { code: 'plugin_unavailable', reason: 'The account inventory is not built yet.' },
  });
  delete f.ports.move;
  const unbound = await f.service.move(f.id, 'codex', { origin: PERSON_ORIGIN });
  expect(!unbound.ok && unbound.error.code).toBe('plugin_unavailable');
  expect(await f.service.move(ferretId('nobody'), 'codex', { origin: PERSON_ORIGIN })).toMatchObject({
    ok: false,
    error: { code: 'not_found' },
  });
});

test('a ferret moves only itself and its helpers, as stop and resume', async () => {
  const f = additivesFixture();
  f.ports.move = async () => {};
  const base = f.registry.get(f.id)!;
  const stranger = ferretId('stranger');
  f.registry.put({ ...base, id: stranger, name: 'stranger' });
  await expect(f.service.move(f.id, 'codex', { origin: PERSON_ORIGIN }, stranger)).rejects.toMatchObject({
    status: 403,
    code: 'forbidden',
  });
  expect((await f.service.move(f.id, 'codex', { origin: PERSON_ORIGIN }, f.id)).ok).toBe(true);
});

/** A service with two harnesses, as a move onto another runtime needs, and a ferret on its OLD runtime. */
function onOldRuntime() {
  const f = additivesFixture();
  const codex = new FakeHarness('codex', '/home/codex-homes');
  f.ports.harness = key => (key === 'codex' ? codex : f.harness);
  f.ports.harnessKeys = () => ['claude-code', 'codex'];
  f.registry.put({ ...f.registry.get(f.id)!, runtime: 'claude-one', login: 'first' });
  const asked: { harness: string; runtime?: string; login?: string }[] = [];
  f.ports.decide = async input => {
    asked.push({
      harness: input.harness,
      ...(input.runtime === undefined ? {} : { runtime: input.runtime }),
      ...(input.login === undefined ? {} : { login: input.login }),
    });
    return { allow: true };
  };
  return { ...f, codex, asked };
}

test('a move relaunches on the TARGET runtime and harness, not the record’s old ones; the old login does not carry', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect(f.harness.launched.at(-1)).toMatchObject({ runtime: 'claude-one', login: 'first', harness: 'claude-code' });
  const first = f.harness.launched.length;
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  // The launch spec the harness got is the move's target, through the ordinary launch.
  expect(f.codex.launched).toHaveLength(1);
  expect(f.codex.launched[0]).toMatchObject({ runtime: 'codex-two', harness: 'codex' });
  expect(f.codex.launched[0]?.login).toBeUndefined();
  expect(f.harness.launched).toHaveLength(first);
  // Ferrets' record is the one owner of it, and it is what the summary now says.
  expect(f.registry.get(f.id)).toMatchObject({ runtime: 'codex-two', harness: 'codex', state: 'working' });
  expect(f.registry.get(f.id)?.login).toBeUndefined();
});

test('a move asks the start gate about the TARGET, not the old runtime', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  f.asked.length = 0;
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(f.asked).toEqual([{ harness: 'codex', runtime: 'codex-two' }]);
});

test('a move never carries the previous login: the moves module records none, so the target has none', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const resume = serviceMove(
    f.service,
    ferret => f.registry.get(ferret),
    async () => ({
      runtime: 'codex-two',
      harness: 'codex' as const,
    }),
  );
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(f.registry.get(f.id)?.login).toBeUndefined();
  expect(f.codex.launched[0]?.login).toBeUndefined();
});

/** Runtimes' answer for the codex target: the runtime IS the account, so it names the login the relaunch spends. */
const withCodexAccount = (f: ReturnType<typeof onOldRuntime>, serving = true) => {
  f.ports.runtimeStart = async runtime => {
    if (runtime === 'claude-one') return { ok: true, harness: 'claude-code', login: 'first' };
    return serving && runtime === 'codex-two'
      ? { ok: true, harness: 'codex', login: 'codex-login' }
      : { ok: false, sentence: `runtime ${runtime} was not started: its login needs signing in` };
  };
};

test('a move resolves the TARGET runtime like a start: the relaunch spends the target’s own login, never the old one', async () => {
  const f = onOldRuntime();
  withCodexAccount(f);
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  f.asked.length = 0;
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(f.codex.launched[0]).toMatchObject({ runtime: 'codex-two', harness: 'codex', login: 'codex-login' });
  expect(f.registry.get(f.id)).toMatchObject({ runtime: 'codex-two', login: 'codex-login', state: 'working' });
  expect(f.asked).toEqual([{ harness: 'codex', runtime: 'codex-two', login: 'codex-login' }]);
});

test('a move onto a runtime that cannot serve is refused BEFORE the working pane is released', async () => {
  const f = onOldRuntime();
  withCodexAccount(f, false);
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const before = (await f.service.handle(f.id))!;
  const starts = f.runner.starts;
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await expect(resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy })).rejects.toThrow(
    /runtime codex-two was not started/u,
  );
  expect(await f.runner.alive(before)).toBe(true);
  expect(f.runner.starts).toBe(starts);
  expect(f.codex.launched).toEqual([]);
  expect(f.registry.get(f.id)).toMatchObject({ runtime: 'claude-one', login: 'first', state: 'working' });
});

test('a move onto a runtime whose login is switched off or over its budget is refused, and the working pane stays', async () => {
  for (const why of ['switched off', 'over budget'] as const) {
    const f = onOldRuntime();
    f.ports.runtimeStart = async runtime =>
      runtime === 'claude-one'
        ? { ok: true, harness: 'claude-code', login: 'first' }
        : why === 'switched off'
          ? { ok: false, sentence: 'runtime codex-two was not started: login codex-login is switched off (owner-off)' }
          : { ok: true, harness: 'codex', login: 'codex-login' };
    // Usage's `start.decide`: the login the move resolved is over its budget.
    f.ports.decide = async input =>
      why === 'over budget' && input.login === 'codex-login'
        ? { allow: false, reason: 'login "codex-login" is paused: over its daily budget on this machine' }
        : { allow: true };
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const before = (await f.service.handle(f.id))!;
    const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
    await expect(resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy })).rejects.toThrow(
      /login "?codex-login"? is (switched off|paused)/u,
    );
    expect(await f.runner.alive(before), why).toBe(true);
    expect(f.codex.launched, why).toEqual([]);
    expect(f.registry.get(f.id), why).toMatchObject({ runtime: 'claude-one', login: 'first' });
  }
});

test('a cross-harness move resumes the TARGET’s conversation, not the old harness’s', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect(f.registry.get(f.id)?.harnessConversation).toBe(`conv-${f.id}`);
  const resumed: string[] = [];
  const original = f.codex.resume.bind(f.codex);
  f.codex.resume = async (spec, runner, env, conversation) => {
    resumed.push(conversation);
    return await original(spec, runner, env, conversation);
  };
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(resumed).toEqual(['codex-conv']);
  expect(f.codex.launched[0]?.harnessConversation).toBe('codex-conv');
  expect(f.registry.get(f.id)?.harnessConversation).toBe('codex-conv');
});

test('a fresh move starts the target with no conversation and drops the old one from the record', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const resumed: string[] = [];
  const original = f.codex.resume.bind(f.codex);
  f.codex.resume = async (spec, runner, env, conversation) => {
    resumed.push(conversation);
    return await original(spec, runner, env, conversation);
  };
  const resume = serviceMove(
    f.service,
    ferret => f.registry.get(ferret),
    async () => ({
      runtime: 'codex-two',
      harness: 'codex' as const,
    }),
  );
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(resumed).toEqual([]);
  expect(f.codex.launched).toHaveLength(1);
  expect(f.codex.launched[0]?.harnessConversation).toBeUndefined();
  // The new harness's start named its own conversation; it is never the old harness's one.
  expect(f.registry.get(f.id)?.harnessConversation).toBe(`conv-${f.id}`);
});

test('the move’s model is the launch spec’s model; a same-harness move keeps the recorded effort', async () => {
  const f = onOldRuntime();
  f.registry.putDetails(f.id, { options: { model: 'old-model', effort: 'high' } });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect(f.harness.launched.at(-1)).toMatchObject({ model: 'old-model', effort: 'high' });
  const resume = serviceMove(
    f.service,
    ferret => f.registry.get(ferret),
    async () => ({
      runtime: 'claude-two',
      harness: 'claude-code' as const,
      model: 'new-model',
      effort: 'high',
    }),
  );
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(f.harness.launched.at(-1)).toMatchObject({ model: 'new-model', effort: 'high' });
  expect(f.registry.detailsOf(f.id)?.options).toEqual({ model: 'new-model', effort: 'high' });
});

test('a claude→codex move launches with no claude effort, and the start options drop it', async () => {
  const f = onOldRuntime();
  f.registry.putDetails(f.id, { options: { model: 'opus', effort: 'max' } });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(f.codex.launched[0]?.model).toBe('gpt-9');
  expect(f.codex.launched[0]).not.toHaveProperty('effort');
  expect(f.registry.detailsOf(f.id)?.options).toEqual({ model: 'gpt-9' });
});

test('a cross-harness move that recorded an effort of its own launches with that one', async () => {
  const f = onOldRuntime();
  f.registry.putDetails(f.id, { options: { model: 'opus', effort: 'max' } });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const resume = serviceMove(
    f.service,
    ferret => f.registry.get(ferret),
    async () => ({
      ...(await codexTarget()),
      effort: 'medium',
    }),
  );
  await resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy });
  expect(f.codex.launched[0]).toMatchObject({ model: 'gpt-9', effort: 'medium' });
  expect(f.registry.detailsOf(f.id)?.options).toEqual({ model: 'gpt-9', effort: 'medium' });
});

test('fast is gone after any move, same harness or not', async () => {
  const same = onOldRuntime();
  same.registry.putDetails(same.id, { options: { model: 'old-model', effort: 'high', fast: true } });
  await same.service.resume(same.id, undefined, { origin: PERSON_ORIGIN });
  expect(same.harness.launched.at(-1)?.options).toMatchObject({ fast: true });
  await serviceMove(same.service, ferret => same.registry.get(ferret), target).resume({
    origin: PERSON_ORIGIN,
    id: same.id as never,
    policy,
  });
  expect(same.harness.launched.at(-1)?.options).not.toHaveProperty('fast');
  expect(same.registry.detailsOf(same.id)?.options).not.toHaveProperty('fast');

  const across = onOldRuntime();
  across.registry.putDetails(across.id, { options: { model: 'opus', fast: true } });
  await across.service.resume(across.id, undefined, { origin: PERSON_ORIGIN });
  await serviceMove(across.service, ferret => across.registry.get(ferret), codexTarget).resume({
    origin: PERSON_ORIGIN,
    id: across.id as never,
    policy,
  });
  expect(across.codex.launched[0]?.options).not.toHaveProperty('fast');
  expect(across.registry.detailsOf(across.id)?.options).not.toHaveProperty('fast');
});

test('a failed move relaunch leaves ferret.json on the TARGET, as config.json does, and a plain resume relaunches there', async () => {
  const f = onOldRuntime();
  f.registry.putDetails(f.id, { options: { model: 'old-model' } });
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const start = f.codex.start.bind(f.codex);
  const resumeCodex = f.codex.resume.bind(f.codex);
  f.codex.start = async () => err('failed' as never);
  f.codex.resume = async () => err('failed' as never);
  const resume = serviceMove(f.service, ferret => f.registry.get(ferret), codexTarget);
  await expect(resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy })).rejects.toThrow();
  const after = f.registry.get(f.id)!;
  expect(after).toMatchObject({
    state: 'stopped',
    harness: 'codex',
    runtime: 'codex-two',
    harnessConversation: 'codex-conv',
    cause: { kind: 'start_failed' },
  });
  expect(after.login).toBeUndefined();
  expect(f.registry.detailsOf(f.id)?.options?.model).toBe('gpt-9');
  // A plain resume (or Restart) relaunches on the target runtime, never the one the move left.
  f.codex.start = start;
  f.codex.resume = resumeCodex;
  expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
  expect(f.codex.launched.at(-1)).toMatchObject({ runtime: 'codex-two', harness: 'codex', model: 'gpt-9' });
  expect(f.registry.get(f.id)).toMatchObject({ state: 'working', harness: 'codex', runtime: 'codex-two' });
});

test('a failed move launch whose new process could not be stopped keeps the TARGET harness with its handle', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const save = f.ports.save;
  f.ports.save = async record => {
    if (record.state === 'working' && record.harness === 'codex') throw new Error('disk full');
    await save(record);
  };
  const oldPane = f.registry.get(f.id)!.handle;
  const stop = f.runner.stop.bind(f.runner);
  f.runner.stop = async handle => {
    if (handle !== oldPane) throw new Error('cannot stop');
    return await stop(handle);
  };
  const resume = serviceMove(
    f.service,
    ferret => f.registry.get(ferret),
    async () => ({
      runtime: 'codex-two',
      harness: 'codex' as const,
    }),
  );
  await expect(resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy })).rejects.toThrow();
  const after = f.registry.get(f.id)!;
  expect(f.codex.launched).toHaveLength(1);
  // The live process is codex's, and the record names codex as its harness with that process's handle.
  expect(after.handle).toBeDefined();
  expect(after.handle).not.toBe(oldPane);
  expect(after.state).toBe('starting');
  expect(after.harness).toBe('codex');
  expect(after.runtime).toBe('codex-two');
});

test('a move whose recorded target cannot be read back refuses before anything is stopped', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const before = (await f.service.handle(f.id))!;
  const resume = serviceMove(
    f.service,
    ferret => f.registry.get(ferret),
    async () => {
      throw new Error('unreadable');
    },
  );
  await expect(resume.resume({ origin: PERSON_ORIGIN, id: f.id as never, policy })).rejects.toThrow();
  expect(await f.service.handle(f.id)).toBe(before);
  expect(f.registry.get(f.id)).toMatchObject({ state: 'working', runtime: 'claude-one' });
});

test('a move whose target is not a runtime Ferrets can record is refused and leaves the ferret working', async () => {
  const f = onOldRuntime();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const before = (await f.service.handle(f.id))!;
  const outcome = await f.service.resume(f.id, undefined, {
    origin: PERSON_ORIGIN,
    replaceLiveTerminal: true,
    target: { runtime: 'Not A Runtime!', harness: 'codex' },
  });
  expect(outcome.ok).toBe(false);
  expect(await f.service.handle(f.id)).toBe(before);
  expect(f.registry.get(f.id)?.state).toBe('working');
});

test('committed runs once the launch’s own refusals have passed and BEFORE the live pane is released', async () => {
  const f = onOldRuntime();
  withCodexAccount(f);
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const pane = (await f.service.handle(f.id))!;
  const seen: { alive: boolean; runtime: string | undefined; starts: number }[] = [];

  const outcome = await f.service.resume(f.id, undefined, {
    origin: PERSON_ORIGIN,
    replaceLiveTerminal: true,
    target: await codexTarget(),
    committed: async () => {
      seen.push({ alive: await f.runner.alive(pane), runtime: f.registry.get(f.id)?.runtime, starts: f.runner.starts });
    },
  });

  expect(outcome.ok).toBe(true);
  // The pane was still the old one, the record still on the old runtime, and nothing new had started.
  expect(seen).toEqual([{ alive: true, runtime: 'claude-one', starts: 1 }]);
  expect(f.registry.get(f.id)).toMatchObject({ runtime: 'codex-two', state: 'working' });
});

test('committed is never called for a resume refused before the pane is released', async () => {
  const f = onOldRuntime();
  withCodexAccount(f, false);
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const pane = (await f.service.handle(f.id))!;
  let called = 0;

  const outcome = await f.service.resume(f.id, undefined, {
    origin: PERSON_ORIGIN,
    replaceLiveTerminal: true,
    target: await codexTarget(),
    committed: async () => {
      called += 1;
    },
  });

  expect(outcome.ok).toBe(false);
  expect(called).toBe(0);
  expect(await f.runner.alive(pane)).toBe(true);
});

test('a committed step that throws refuses the resume with the pane and the record exactly as they were', async () => {
  const f = onOldRuntime();
  withCodexAccount(f);
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const pane = (await f.service.handle(f.id))!;
  const record = f.registry.get(f.id);
  const starts = f.runner.starts;

  await expect(
    f.service.resume(f.id, undefined, {
      origin: PERSON_ORIGIN,
      replaceLiveTerminal: true,
      target: await codexTarget(),
      committed: async () => {
        throw new Error('the session document could not be written');
      },
    }),
  ).rejects.toThrow('the session document could not be written');

  expect(await f.runner.alive(pane)).toBe(true);
  expect(f.runner.starts).toBe(starts);
  expect(f.registry.get(f.id)).toEqual(record);
});
