import {
  PERSON_ORIGIN,
  RUNTIME_START_DEADLINE_MS,
  STOP_DECLINED,
  STOP_LAUNCH_MOVED,
} from '../../../../contract/index.ts';
import { expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { FerretRecord } from '../../../../contract/index.ts';
import {
  FakeHarness,
  FakeRunner,
  ferretId,
  fenced,
  T0,
  emptyChildEnvironment,
} from '../../../../contract/testing/index.ts';
import { DAEMON_ACTOR } from '../../../../daemon/lib/ferrets/causes.ts';
import { stopOnly } from '../../../../daemon/lib/ferrets/stop-only.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { buildStopPlan } from '../../../../cli/lib/stop/plan.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

function fixture() {
  const id = ferretId('fern');
  const record: FerretRecord = {
    format: 1,
    id,
    name: 'fern',
    role: 'lead',
    harness: 'claude-code',
    runner: 'tmux',
    folder: '/work',
    state: 'stopped',
    createdAt: T0,
    stateAt: T0,
  };
  const registry = new FerretRegistry([record]);
  const tokens = new FerretTokenDirectory();
  const runner = new FakeRunner();
  const harness = new FakeHarness();
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => id,
    newName: () => 'fern',
    save: async () => {},
    saveTokens: async () => {},
    harness: () => harness,
    harnessKeys: () => ['claude-code'],
    runner: () => runner,
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    stateHomeHolding: async () => undefined,
    changed: () => {},
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  };
  return { id, registry, tokens, runner, harness, ports, service: new FerretsService(registry, tokens, ports) };
}

test('R-0363 concurrent resumes share the lifecycle gate and launch once', async () => {
  const f = fixture();
  const answers = await Promise.all([
    f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN }),
    f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN }),
  ]);
  expect(answers.every(answer => answer.ok)).toBe(true);
  expect(f.runner.starts).toBe(1);
  expect(await f.runner.alive((await f.service.handle(f.id))!)).toBe(true);
});

test('R-0363 stop waits for an in-flight resume then terminates its process', async () => {
  const f = fixture();
  let release!: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered!: () => void;
  const deciding = new Promise<void>(resolve => {
    entered = resolve;
  });
  f.ports.decide = async () => {
    entered();
    await held;
    return { allow: true };
  };
  const resuming = f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await deciding;
  const stopping = f.service.stop(f.id, 'now');
  release();
  await Promise.all([resuming, stopping]);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
  expect(await f.runner.alive('%1' as never)).toBe(false);
  expect(f.tokens.holds(f.id)).toBe(false);
});

test('R-0372 unavailable stop keeps its live handle and token and answers 503', async () => {
  for (const missing of ['harness', 'runner'] as const) {
    const f = fixture();
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const handle = await f.service.handle(f.id);
    f.ports[missing] = () => undefined;
    await expect(f.service.stop(f.id, 'now')).rejects.toMatchObject({ status: 503 });
    expect(await f.service.handle(f.id)).toBe(handle);
    expect(f.registry.get(f.id)?.state).toBe('working');
    expect(f.tokens.holds(f.id)).toBe(true);
    expect(await f.runner.alive(handle!)).toBe(true);
  }
});

test('a stop says ferret.stopping before it can fail: a missing harness or runner, or a harness stop that throws', async () => {
  for (const failure of ['harness', 'runner', 'throws'] as const) {
    const f = fixture();
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const heard: string[] = [];
    f.ports.stopping = ferret => heard.push(ferret);
    if (failure === 'throws')
      f.harness.stop = async () => {
        throw new Error('the pane would not close');
      };
    else f.ports[failure] = () => undefined;
    await expect(f.service.stop(f.id, 'now')).rejects.toBeDefined();
    expect(heard).toEqual([f.id]);
  }
});

test('a stop that succeeds says ferret.stopping once, before ferret.changed; a stopped ferret says nothing', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const heard: string[] = [];
  f.ports.stopping = () => heard.push('stopping');
  f.ports.changed = payload => heard.push(payload.change);
  await f.service.stop(f.id, 'now');
  expect(heard).toEqual(['stopping', 'stopped']);
  await f.service.stop(f.id, 'now');
  expect(heard).toEqual(['stopping', 'stopped']);
});

test('R-0332 thrown launch ports revoke the token and allow a later resume', async () => {
  for (const port of ['environment', 'harness', 'save'] as const) {
    const f = fixture();
    const originalStart = f.harness.start.bind(f.harness);
    if (port === 'environment')
      f.ports.vault.childEnvironment = async () => {
        throw new Error('unavailable');
      };
    if (port === 'harness')
      f.harness.start = async () => {
        throw new Error('unavailable');
      };
    if (port === 'save')
      f.ports.save = async record => {
        if (record.state === 'working') throw new Error('unavailable');
      };
    const answer = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN }).catch(() => undefined);
    expect(answer?.ok).toBe(false);
    expect(f.registry.get(f.id)?.state).toBe('stopped');
    expect(f.tokens.holds(f.id)).toBe(false);
    expect(await f.runner.alive('%1' as never)).toBe(false);
    f.ports.vault.childEnvironment = async () => ok(emptyChildEnvironment());
    f.harness.start = originalStart;
    f.ports.save = async () => {};
    expect((await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
  }
});
test('R-0332 a harness throwing after runner.start cleans up the created process', async () => {
  const f = fixture();
  const start = f.harness.start.bind(f.harness);
  f.harness.start = async (...args) => {
    await start(...args);
    throw new Error('harness failed after spawn');
  };
  const answer = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN }).catch(() => undefined);
  expect(answer?.ok).toBe(false);
  expect(await f.runner.alive('%1' as never)).toBe(false);
  expect(f.tokens.holds(f.id)).toBe(false);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});

test('R-0332 failed token persistence cannot skip created-process cleanup or leave an active credential', async () => {
  const f = fixture();
  const start = f.harness.start.bind(f.harness);
  f.harness.start = async (...args) => {
    await start(...args);
    f.ports.saveTokens = async () => {
      throw new Error('token store unavailable');
    };
    throw new Error('harness failed after spawn');
  };
  const answer = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN }).catch(() => undefined);
  expect(answer?.ok).toBe(false);
  expect(await f.runner.alive('%1' as never)).toBe(false);
  expect(f.tokens.holds(f.id)).toBe(false);
  expect(f.tokens.isAvailable()).toBe(false);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});

test('R-0363 owner cutoff survives reload and an unconfirmed port resume cannot restore it', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await f.service.revokeToken(f.id);
  await f.service.stop(f.id, 'now');
  const tokens = new FerretTokenDirectory(f.tokens.snapshot());
  const service = new FerretsService(f.registry, tokens, f.ports);
  const answer = await service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  expect(answer.ok).toBe(false);
  expect(tokens.isCutOff(f.id)).toBe(true);
  expect(tokens.holds(f.id)).toBe(false);
  expect(f.runner.starts).toBe(1);
});

test('R-0363 confirmed restoration is checked before rotation and failed restores re-mark cutoff', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await f.service.revokeToken(f.id);
  await f.service.stop(f.id, 'now');
  let confirmed = 0;
  f.ports.decide = async () => ({ allow: false, reason: 'admission refused' });
  const refused = await f.service.resume(f.id, undefined, {
    origin: PERSON_ORIGIN,
    confirmRestore: () => {
      confirmed++;
    },
  });
  expect(refused.ok).toBe(false);
  expect(confirmed).toBe(1);
  expect(f.tokens.isCutOff(f.id)).toBe(true);
  f.ports.decide = async () => ({ allow: true });
  const resumed = await f.service.resume(f.id, undefined, {
    origin: PERSON_ORIGIN,
    confirmRestore: () => {
      expect(f.tokens.holds(f.id)).toBe(false);
      expect(f.tokens.isCutOff(f.id)).toBe(true);
      confirmed++;
    },
  });
  expect(resumed.ok).toBe(true);
  expect(confirmed).toBe(2);
  expect(f.tokens.isCutOff(f.id)).toBe(false);
  expect(f.tokens.holds(f.id)).toBe(true);
});

test('R-0363 a denied restoration or damaged credential state cannot launch or issue a token', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  await f.service.revokeToken(f.id);
  await f.service.stop(f.id, 'now');
  await expect(
    f.service.resume(f.id, undefined, {
      origin: PERSON_ORIGIN,
      confirmRestore: () => {
        throw new Error('owner only');
      },
    }),
  ).rejects.toThrow('owner only');
  expect(f.tokens.isCutOff(f.id)).toBe(true);
  f.tokens.unavailable();
  await expect(
    f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, confirmRestore: () => {} }),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.tokens.holds(f.id)).toBe(false);
  expect(f.runner.starts).toBe(1);
});

test('V-0450 start label survives summary and stop label selects it independently of pack', async () => {
  const f = fixture();
  f.registry.remove(f.id);
  const started = await f.service.start(
    {
      name: 'fern',
      folder: '/work',
      pack: 'different-pack' as never,
      by: 'owner',
      options: { label: 'mine' },
    },
    PERSON_ORIGIN,
  );
  expect(started.ok).toBe(true);
  const list = await f.service.list();
  expect(list[0]?.label).toBe('mine');
  expect(list[0]?.pack as string).toBe('different-pack');
  expect(buildStopPlan(list, { kind: 'label', label: 'mine' }).targets.map(t => t.id)).toEqual([f.id]);
  expect(buildStopPlan(list, { kind: 'label', label: 'different-pack' }).targets).toEqual([]);
});

test('Y a start bound to a harness conversation resumes it and carries it in the launch spec', async () => {
  const f = fixture();
  f.registry.remove(f.id);
  const answer = await f.service.start(
    { folder: '/work', by: 'owner', harnessConversation: 'conversation-1' },
    PERSON_ORIGIN,
  );
  expect(answer.ok).toBe(true);
  expect(f.registry.get(f.id)?.harnessConversation).toBe('conversation-1');
  expect(f.harness.launched[0]?.harnessConversation).toBe('conversation-1');
  for (const value of ['', 'x'.repeat(257)]) {
    const bad = fixture();
    bad.registry.remove(bad.id);
    expect(
      (await bad.service.start({ folder: '/work', by: 'owner', harnessConversation: value }, PERSON_ORIGIN)).ok,
    ).toBe(false);
    expect(bad.runner.starts).toBe(0);
  }
});

test('Z2 summaries carry the stored interaction mode across restart', async () => {
  for (const mode of ['auto', 'interactive'] as const) {
    const f = fixture();
    f.registry.remove(f.id);
    expect((await f.service.start({ folder: '/work', by: 'owner', options: { mode } }, PERSON_ORIGIN)).ok).toBe(true);
    const record = f.registry.get(f.id)!;
    expect(record.mode).toBe(mode);
    const loaded = new FerretRegistry([record]);
    expect(loaded.summary(f.id)?.mode).toBe(mode);
  }
});

test('Z2 a record with no stored mode cannot be selected as an automatic agent', async () => {
  const f = fixture();
  expect((await f.service.get(f.id))?.mode).toBeUndefined();
  expect((await f.service.list()).filter(summary => summary.mode === 'auto')).toEqual([]);
});

test('ferret.started (D2 #12): a start tells its takers who started, where, the brief and the card, once, after the record', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  const order: string[] = [];
  const started: unknown[] = [];
  f.ports.changed = payload => order.push(`changed:${payload.change}`);
  f.ports.started = payload => {
    order.push('started');
    started.push(payload);
  };

  const answer = await f.service.start(
    {
      folder: '/work',
      by: 'ferret',
      parent: f.id,
      prompt: 'Fix the badge colour',
      options: { card: 'F12', label: 'ui' },
    },
    PERSON_ORIGIN,
  );

  expect(answer.ok).toBe(true);
  expect(started).toEqual([
    {
      ferret: child,
      name: 'sprout',
      role: 'helper',
      parent: f.id,
      folder: '/work',
      by: 'ferret',
      brief: 'Fix the badge colour',
      label: 'ui',
      card: 'F12',
    },
  ]);
  expect(order.slice(0, 2)).toEqual(['changed:started', 'started']);
});

/** Polls until the check holds (a detached launch settles on its own time), or fails after about a second. */
async function eventually(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !check(); attempt += 1) await new Promise(resolve => setTimeout(resolve, 10));
  expect(check()).toBe(true);
}

test('fy start --detach (v4): the answer comes once the ferret is recorded `starting`, before the harness launches; the launch then finishes on its own', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  let open: () => void = () => undefined;
  const gate = new Promise<void>(resolve => {
    open = resolve;
  });
  const prepare = f.harness.prepareHome.bind(f.harness);
  f.harness.prepareHome = async spec => {
    await gate;
    return await prepare(spec);
  };

  const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN);

  expect(answer).toEqual(ok(child));
  expect(f.registry.get(child)?.state).toBe('starting');
  expect(f.harness.launched).toEqual([]);
  open();
  await eventually(() => f.harness.launched.length === 1);
  await eventually(() => f.registry.get(child)?.state !== 'starting');
});

test('fy start --detach: a launch that fails after the answer still settles the recorded ferret (it is not left `starting`)', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  f.harness.prepareHome = async () => {
    throw new Error('the harness home could not be made');
  };

  const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN);

  expect(answer).toEqual(ok(child));
  await eventually(() => f.registry.get(child)?.state !== 'starting');
  expect(f.harness.launched).toEqual([]);
});

test('a plain start still waits for the launch: the harness has launched when the answer comes', async () => {
  const f = fixture();
  f.ports.newId = () => ferretId('sprout');
  f.ports.newName = () => 'sprout';

  const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go' }, PERSON_ORIGIN);

  expect(answer.ok).toBe(true);
  expect(f.harness.launched).toHaveLength(1);
});

test('fy start --detach: a late failure whose first stopped-record write throws is settled `stopped` afterwards and said, without the port text', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  let stopWrites = 0;
  f.ports.save = async record => {
    if (record.state === 'stopped' && ++stopWrites === 1) throw new Error('transient stopped-record write failure');
  };
  const said: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  f.ports.history = async (_ferret, type, data) => {
    said.push({ type, data });
  };
  f.harness.prepareHome = async () => {
    throw new Error('home unavailable');
  };

  const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN);

  expect(answer).toEqual(ok(child));
  await eventually(() => said.some(entry => entry.type === 'start.failed'));
  expect(f.registry.get(child)?.state).toBe('stopped');
  expect(f.registry.get(child)?.cause).toEqual({
    kind: 'start_failed',
    explained: 'the launch failed after the start was answered',
  });
  expect(f.tokens.holds(child)).toBe(false);
  const failed = said.find(entry => entry.type === 'start.failed');
  expect(failed?.data).toEqual({
    code: 'failed',
    reason: 'the launch failed after the start was answered',
    settled: true,
  });
  expect(JSON.stringify(said)).not.toContain('transient');
  expect(JSON.stringify(said)).not.toContain('home unavailable');
});

test('fy start --detach: a created pane that cannot be stopped keeps its handle, is never marked stopped, and the failure is said without the port text', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  const said: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  f.ports.history = async (_ferret, type, data) => {
    said.push({ type, data });
  };
  const start = f.harness.start.bind(f.harness);
  f.harness.start = async (...args) => {
    await start(...args);
    throw new Error('harness failed after spawn');
  };
  f.runner.stop = async () => {
    throw new Error('pane could not be stopped');
  };

  const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN);

  expect(answer).toEqual(ok(child));
  await eventually(() => said.some(entry => entry.type === 'start.failed'));
  const record = f.registry.get(child);
  expect(record?.state).toBe('starting');
  expect(record?.handle).toBeDefined();
  expect(await f.runner.alive(record?.handle as never)).toBe(true);
  expect(f.tokens.holds(child)).toBe(false);
  const failed = said.find(entry => entry.type === 'start.failed');
  expect(failed?.data).toMatchObject({ code: 'runner_unavailable', settled: false });
  expect(JSON.stringify(said)).not.toContain('pane could not be stopped');
  expect(JSON.stringify(said)).not.toContain('harness failed after spawn');
});

test('fy start --detach: when the very first record write fails the caller gets the error and nothing is left unhandled or launched', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  f.ports.save = async () => {
    throw new Error('initial record write failed');
  };
  const unhandled: unknown[] = [];
  const watch = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', watch);
  try {
    await expect(
      f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN),
    ).rejects.toThrow('initial record write failed');
    // Let the event loop turn so a rejection nobody observed would surface.
    await new Promise(resolve => setTimeout(resolve, 50));
  } finally {
    process.off('unhandledRejection', watch);
  }
  expect(unhandled).toEqual([]);
  expect(f.harness.launched).toEqual([]);
});

test('fy start --detach: when no stopped record can be written at all the ferret stays `starting`, and the failure is said as not settled', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  f.ports.save = async record => {
    if (record.state === 'stopped') throw new Error('the disk is full');
  };
  const said: { type: string; data: Readonly<Record<string, unknown>> }[] = [];
  f.ports.history = async (_ferret, type, data) => {
    said.push({ type, data });
  };
  f.harness.prepareHome = async () => {
    throw new Error('home unavailable');
  };

  const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN);

  expect(answer).toEqual(ok(child));
  await eventually(() => said.some(entry => entry.type === 'start.failed'));
  expect(f.registry.get(child)?.state).toBe('starting');
  expect(said.find(entry => entry.type === 'start.failed')?.data).toEqual({
    code: 'failed',
    reason: 'the launch failed after the start was answered',
    settled: false,
  });
  expect(JSON.stringify(said)).not.toContain('disk is full');
});

test('fy start --detach: a history that cannot be written is no unhandled rejection, and the ferret is still settled', async () => {
  const f = fixture();
  const child = ferretId('sprout');
  f.ports.newId = () => child;
  f.ports.newName = () => 'sprout';
  let tried = 0;
  f.ports.history = async () => {
    tried += 1;
    throw new Error('the journal is unwritable');
  };
  f.harness.prepareHome = async () => {
    throw new Error('home unavailable');
  };
  const unhandled: unknown[] = [];
  const watch = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', watch);
  try {
    const answer = await f.service.start({ folder: '/work', by: 'owner', prompt: 'go', detach: true }, PERSON_ORIGIN);

    expect(answer).toEqual(ok(child));
    await eventually(() => tried > 0);
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    process.off('unhandledRejection', watch);
  }

  expect(unhandled).toEqual([]);
  expect(f.registry.get(child)?.state).toBe('stopped');
});

test('U0c a start that asked for fast mode hands it to the harness, and a revive hands the SAME recorded answer back', async () => {
  const f = fixture();
  const started = await f.service.start({ folder: '/work', by: 'owner', options: { fast: true } }, PERSON_ORIGIN);
  expect(started.ok).toBe(true);
  const id = started.ok ? started.value : f.id;
  expect(f.harness.launched.at(-1)?.options?.fast).toBe(true);
  await f.service.stop(id, 'now');
  await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });
  expect(f.harness.launched).toHaveLength(2);
  expect(f.harness.launched.at(-1)?.options?.fast).toBe(true);
});

test('U0c a start that said nothing about fast mode records none, so no launch carries one', async () => {
  const f = fixture();
  const started = await f.service.start({ folder: '/work', by: 'owner', options: { effort: 'high' } }, PERSON_ORIGIN);
  expect(started.ok).toBe(true);
  const id = started.ok ? started.value : f.id;
  await f.service.stop(id, 'now');
  await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });
  expect(f.harness.launched.map(spec => spec.options?.fast)).toEqual([undefined, undefined]);
});

test('U0c a revive asks for the fast mode the session is ON now (the chip’s answer: a live /fast), not the start’s', async () => {
  const f = fixture();
  let live: boolean | undefined;
  const started = await f.service.start({ folder: '/work', by: 'owner', options: { fast: true } }, PERSON_ORIGIN);
  expect(started.ok).toBe(true);
  const id = started.ok ? started.value : f.id;
  f.ports.session = {
    prepare: async () => undefined,
    carry: async () => undefined,
    launchFast: async () => live,
  } as never;
  await f.service.stop(id, 'now');

  live = false; // the owner typed /fast off after the start
  await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });
  expect(f.harness.launched.at(-1)?.options?.fast).toBe(false);

  await f.service.stop(id, 'now');
  live = undefined; // nothing newer was reported: the start's own answer stands
  await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });
  expect(f.harness.launched.at(-1)?.options?.fast).toBe(true);
});

test('a revive asks for the newest effort, tells the session what it gave, and gives none where nobody picked one', async () => {
  const f = fixture();
  let newest: string | undefined;
  const given: string[] = [];
  const started = await f.service.start({ folder: '/work', by: 'owner', options: { effort: 'high' } }, PERSON_ORIGIN);
  expect(started.ok).toBe(true);
  const id = started.ok ? started.value : f.id;
  expect(f.harness.launched.at(-1)?.effort).toBe('high');
  f.ports.session = {
    prepare: async () => undefined,
    carry: async () => undefined,
    launchEffort: async () => newest,
    effortGiven: async (_ferret: unknown, effort: string) => void given.push(effort),
  } as never;
  const again = async () => {
    await f.service.stop(id, 'now');
    await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });
    return f.harness.launched.at(-1);
  };

  newest = 'low'; // changed on the running ferret after the start
  const low = await again();
  expect(low?.effort).toBe('low');
  expect(low?.options?.effort).toBe('low');
  newest = undefined; // nothing newer on record: the start's own pick stands
  expect((await again())?.effort).toBe('high');
  expect(given).toEqual(['low', 'high']);

  const plain = fixture();
  const other = await plain.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
  expect(other.ok).toBe(true);
  expect(plain.harness.launched.at(-1)?.effort).toBeUndefined();
});

/** What each `start.decide` was asked, and a decision that refuses fast mode the way Codex's does for an unverified model. */
function fastDecisions(f: ReturnType<typeof fixture>, refuseFast: 'unservable' | 'other' | false) {
  const asked: { by: string; model?: string; fast?: boolean; login?: string }[] = [];
  f.ports.decide = async input => {
    asked.push({
      by: input.by,
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.fast === undefined ? {} : { fast: input.fast }),
      ...(input.login === undefined ? {} : { login: input.login }),
    });
    if (input.fast === true && input.by === 'resume' && refuseFast !== false)
      return {
        allow: false,
        reason: 'fast mode is not confirmed',
        ...(refuseFast === 'unservable' ? { code: 'unservable_model' } : {}),
      };
    return { allow: true };
  };
  return asked;
}

const withLive = (f: ReturnType<typeof fixture>, live: () => boolean | undefined) => {
  f.ports.session = {
    prepare: async () => undefined,
    carry: async () => undefined,
    launchFast: async () => live(),
  } as never;
};

test('U0c a revive asks start.decide about the model and fast mode it will really run, and keeps fast only when it is verified', async () => {
  const f = fixture();
  const asked = fastDecisions(f, false);
  const started = await f.service.start(
    { folder: '/work', by: 'owner', options: { fast: true, model: 'gpt-fast' } },
    PERSON_ORIGIN,
  );
  const id = started.ok ? started.value : f.id;
  await f.service.stop(id, 'now');
  asked.length = 0;

  await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });

  expect(asked).toEqual([{ by: 'resume', model: 'gpt-fast', fast: true }]);
  expect(f.harness.launched.at(-1)?.options?.fast).toBe(true);
});

test('U0c a revive whose model cannot be verified fast launches WITHOUT the paid tier instead of refusing', async () => {
  const f = fixture();
  const started = await f.service.start(
    { folder: '/work', by: 'owner', options: { fast: true, model: 'gpt-plain' } },
    PERSON_ORIGIN,
  );
  const id = started.ok ? started.value : f.id;
  await f.service.stop(id, 'now');
  const asked = fastDecisions(f, 'unservable');

  const revived = await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });

  expect(revived.ok).toBe(true);
  expect(f.harness.launched.at(-1)?.options?.fast).toBeUndefined();
  expect(f.harness.launched.at(-1)?.model).toBe('gpt-plain');
  // The fast question, then the same start asked plainly so every other taker still has its say.
  expect(asked.map(question => question.fast)).toEqual([true, undefined]);
});

test('U0c a true observation for ANOTHER model never turns a start that set no fast into a paid launch of the original model', async () => {
  const f = fixture();
  const started = await f.service.start(
    { folder: '/work', by: 'owner', options: { model: 'gpt-plain' } }, // fast unset
    PERSON_ORIGIN,
  );
  const id = started.ok ? started.value : f.id;
  await f.service.stop(id, 'now');
  withLive(f, () => true); // the harness reported fast on, for a model the owner switched to by hand
  const asked = fastDecisions(f, 'unservable');

  await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });

  expect(asked[0]).toEqual({ by: 'resume', model: 'gpt-plain', fast: true });
  expect(f.harness.launched.at(-1)?.options?.fast).toBeUndefined();
});

test('U0c a refusal that is not about fast mode still refuses the revive', async () => {
  const f = fixture();
  const started = await f.service.start({ folder: '/work', by: 'owner', options: { fast: true } }, PERSON_ORIGIN);
  const id = started.ok ? started.value : f.id;
  await f.service.stop(id, 'now');
  fastDecisions(f, 'other');

  const revived = await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });

  expect(revived.ok).toBe(false);
  expect(f.harness.launched).toHaveLength(1);
});

test('U0c a move onto another login never carries fast observations across, and asks the decision about no fast mode', async () => {
  const f = fixture();
  const started = await f.service.start({ folder: '/work', by: 'owner', options: { fast: true } }, PERSON_ORIGIN);
  const id = started.ok ? started.value : f.id;
  await f.service.stop(id, 'now');
  // The source pane reported fast on after the move stamp but before its pane was released.
  withLive(f, () => true);
  const asked = fastDecisions(f, false);

  await f.service.resume(id, undefined, {
    origin: PERSON_ORIGIN,
    target: { runtime: 'claude-two', harness: 'claude-code', conversation: 'conv-fern' },
  });

  expect(asked).toEqual([{ by: 'resume' }]);
  expect(f.harness.launched.at(-1)?.options?.fast).toBeUndefined();
});

type Heard = { readonly ferret: string; readonly intent: string; readonly launch?: string };

test('ferret.stop_intent says WHY: a stop says `stop` with the launch it is of, a replacing release says `replace`, a settle says `ended`', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = await f.service.handle(f.id);
  const heard: Heard[] = [];
  f.service.stopListeners.add((ferret, intent, launch) =>
    heard.push({ ferret, intent, ...(launch === undefined ? {} : { launch }) }),
  );
  // A restart's release says `replace`, and the same launch identity.
  const restarted = await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
  expect(restarted.ok).toBe(true);
  const next = await f.service.handle(f.id);
  expect(heard).toEqual([{ ferret: f.id, intent: 'replace', launch: handle }]);
  // A stop says `stop` with the launch it found.
  heard.length = 0;
  await f.service.stop(f.id, 'now');
  expect(heard).toEqual([{ ferret: f.id, intent: 'stop', launch: next }]);
  // A record settled over a pane that is already dead says `ended`.
  heard.length = 0;
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const third = (await f.service.handle(f.id))!;
  expect(await f.service.settleExited(f.id, third, { status: 1 }, 'running', async () => true)).toBe(true);
  expect(heard).toEqual([{ ferret: f.id, intent: 'ended', launch: third }]);
});

test('a restart whose release fails says `replace` and leaves the old ferret live: it is no stop', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = await f.service.handle(f.id);
  const heard: Heard[] = [];
  f.service.stopListeners.add((ferret, intent) => heard.push({ ferret, intent }));
  f.harness.stop = async () => {
    throw new Error('the pane would not close');
  };
  await expect(
    f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true }),
  ).rejects.toBeDefined();
  expect(heard).toEqual([{ ferret: f.id, intent: 'replace' }]);
  expect(f.registry.get(f.id)?.state).toBe('working');
  expect(await f.service.handle(f.id)).toBe(handle);
});

test('a conditional stop: the harness rejects the first stop, the retry for the same launch succeeds', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = (await f.service.handle(f.id))!;
  const stop = f.harness.stop.bind(f.harness);
  let failing = true;
  f.harness.stop = async (...args) => {
    if (failing) throw new Error('the pane would not close');
    await stop(...args);
  };
  await expect(f.service.stop(f.id, 'polite', 'the owner')).rejects.toBeDefined();
  expect(f.registry.get(f.id)?.state).toBe('working');
  failing = false;
  let asked = 0;
  await stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, {
    launch: handle,
    confirm: async () => {
      asked += 1;
      return true;
    },
  });
  expect(asked).toBe(1);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
  expect(await f.runner.alive(handle as never)).toBe(false);
});

test('a conditional stop is refused 409 when the ferret is in another launch, and nothing is stopped or written', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const old = (await f.service.handle(f.id))!;
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
  const next = (await f.service.handle(f.id))!;
  expect(next).not.toBe(old);
  const heard: string[] = [];
  f.ports.stopping = ferret => heard.push(ferret);
  let asked = false;
  await expect(
    stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, {
      launch: old,
      confirm: async () => (asked = true),
    }),
  ).rejects.toMatchObject({ status: 409, code: STOP_LAUNCH_MOVED });
  expect(asked).toBe(false);
  expect(heard).toEqual([]);
  expect(f.registry.get(f.id)?.state).toBe('working');
  expect(await f.runner.alive(next as never)).toBe(true);
});

test('a conditional stop is refused 409 when its confirm says no, throws, or is stale; the ferret is left as it was', async () => {
  for (const confirm of [
    async () => false,
    async () => Promise.reject(new Error('unreadable')),
    () => {
      throw new Error('at once');
    },
    async () => 'yes' as unknown as boolean,
  ]) {
    const f = fixture();
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const handle = (await f.service.handle(f.id))!;
    const heard: string[] = [];
    f.ports.stopping = ferret => heard.push(ferret);
    await expect(
      stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, { launch: handle, confirm }),
    ).rejects.toMatchObject({ status: 409, code: STOP_DECLINED });
    expect(heard).toEqual([]);
    expect(f.registry.get(f.id)?.state).toBe('working');
    expect(await f.runner.alive(handle as never)).toBe(true);
  }
});

test('a confirm that never answers is refused at Ferrets’ deadline, and the ferret’s queue is free again', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = (await f.service.handle(f.id))!;
  const waits: { ms: number; fire: () => void }[] = [];
  f.ports.after = (ms, fire) => {
    waits.push({ ms, fire });
    return () => {};
  };
  let answer: (yes: boolean) => void = () => {};
  const stopping = stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, {
    launch: handle,
    confirm: async () => await new Promise<boolean>(resolve => (answer = resolve)),
  });
  const refused = stopping.then(
    () => undefined,
    (error: unknown) => error,
  );
  for (let turn = 0; turn < 200 && waits.length === 0; turn += 1) await new Promise(resolve => setTimeout(resolve, 1));
  expect(waits.map(wait => wait.ms)).toEqual([RUNTIME_START_DEADLINE_MS]);
  waits[0]?.fire();
  expect(await refused).toMatchObject({ status: 409, code: STOP_DECLINED });
  delete f.ports.after;
  // A yes that comes late stops nothing, and the next act on the ferret runs.
  answer(true);
  expect(f.registry.get(f.id)?.state).toBe('working');
  expect(await f.runner.alive(handle as never)).toBe(true);
  await f.service.stop(f.id, 'now');
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});

test('a conditional stop queued behind a relaunch sees the NEW launch and stops nothing', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const old = (await f.service.handle(f.id))!;
  let asked = false;
  // Both are queued before either runs: the relaunch first, then the stop that still names the old launch.
  const relaunch = f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
  const stopping = stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, {
    launch: old,
    confirm: async () => (asked = true),
  });
  await expect(stopping).rejects.toMatchObject({ status: 409, code: STOP_LAUNCH_MOVED });
  await relaunch;
  expect(asked).toBe(false);
  expect(f.registry.get(f.id)?.state).toBe('working');
  expect(await f.runner.alive((await f.service.handle(f.id)) as never)).toBe(true);
});

test('a conditional stop of a ferret that already ended, or that is unknown, does nothing and says nothing', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = (await f.service.handle(f.id))!;
  await f.service.stop(f.id, 'now');
  const heard: string[] = [];
  f.ports.stopping = ferret => heard.push(ferret);
  let asked = false;
  const only = { launch: handle, confirm: async () => (asked = true) };
  await stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, only);
  await stopOnly(f.service, ferretId('nobody'), 'polite', 'still running', DAEMON_ACTOR, only);
  expect(asked).toBe(false);
  expect(heard).toEqual([]);
});

test('a conditional stop without a confirm stops the ferret when it is still in the launch', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const handle = (await f.service.handle(f.id))!;
  await stopOnly(f.service, f.id, 'polite', 'still running', DAEMON_ACTOR, { launch: handle });
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});

test('a stop listener that throws never breaks the stop, and the port hook and the listeners are told together, port first', async () => {
  const f = fixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const order: string[] = [];
  f.ports.stopping = () => order.push('port');
  f.service.stopListeners.add(() => {
    order.push('thrower');
    throw new Error('a listener broke');
  });
  f.service.stopListeners.add((_ferret, intent) => order.push(`heard:${intent}`));
  await f.service.stop(f.id, 'now');
  expect(order).toEqual(['port', 'thrower', 'heard:stop']);
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});
