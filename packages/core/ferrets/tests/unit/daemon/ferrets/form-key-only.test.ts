import { expect, test } from 'bun:test';
import { PERSON_ORIGIN, type FormKey, type Runner } from '../../../../contract/index.ts';
import { FakeRunnerFailure } from '../../../../contract/testing/index.ts';
import { additivesFixture } from './additives-fixture.ts';
import { openHarness } from '../../../../daemon/lib/ferrets/harness-facade.ts';
import { StopFirst } from '../../../../daemon/lib/ferrets/stop-first.ts';

async function fixture() {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const launch = (await f.service.handle(f.id))!;
  const form = (await f.service.harness(f.id))!.form!;
  const deadlines = new Set<() => void>();
  f.ports.after = (ms, fire) => {
    expect(ms).toBe(2_000);
    deadlines.add(fire);
    return () => {
      deadlines.delete(fire);
    };
  };
  const call = (confirm: () => Promise<boolean> = async () => true, key: FormKey = 'Enter') =>
    form.keyOnly!(key, { launch, confirm });
  return { ...f, launch, form, deadlines, call };
}

test('one key uses the captured launch and final frame check, then releases its deadline', async () => {
  const f = await fixture();
  let checked = false;
  const press = f.runner.formKey.bind(f.runner);
  f.runner.formKey = async (...args) => {
    expect(checked).toBe(true);
    await press(...args);
  };
  expect(
    await f.call(async () => {
      await f.form.capture();
      checked = true;
      return true;
    }),
  ).toEqual({ ok: true, value: undefined });
  expect(f.runner.formKeys).toEqual([{ handle: f.launch, key: 'Enter' }]);
  expect(f.deadlines.size).toBe(0);
});

for (const changed of ['gone', 'stopped', 'no handle', 'restarted'] as const) {
  test(`a ${changed} launch receives no key and does not ask confirm`, async () => {
    const f = await fixture();
    const row = f.registry.get(f.id)!;
    if (changed === 'gone') f.registry.remove(f.id);
    else
      f.registry.put({
        ...row,
        ...(changed === 'stopped'
          ? { state: 'stopped' }
          : { handle: changed === 'no handle' ? undefined : 'new-launch' }),
      });
    let asks = 0;
    expect(
      await f.call(async () => {
        asks++;
        return true;
      }),
    ).toEqual({
      ok: false,
      error: { refused: 'launch_changed', reason: 'this ferret is no longer in that live launch' },
    });
    expect(asks).toBe(0);
    expect(f.runner.formKeys).toEqual([]);
  });
}

for (const answer of ['false', 'not true', 'throw'] as const) {
  test(`confirm ${answer} refuses without a key`, async () => {
    const f = await fixture();
    const result = await f.call(async () => {
      if (answer === 'throw') throw new Error('FIXTURE_PRIVATE');
      return answer === 'false' ? false : (undefined as unknown as boolean);
    });
    expect(result).toEqual({
      ok: false,
      error: { refused: 'confirmation_declined', reason: 'the key was called off when it was checked again' },
    });
    expect(f.runner.formKeys).toEqual([]);
    expect(f.deadlines.size).toBe(0);
  });
}

test('a late confirm cannot press a key or hold the queue after its fixed deadline', async () => {
  const f = await fixture();
  let finish!: (value: boolean) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const result = f.call(() => {
    entered();
    return new Promise(resolve => {
      finish = resolve;
    });
  });
  await started;
  for (const fire of f.deadlines) fire();
  expect((await result).ok).toBe(false);
  expect(await f.service.exclusive(f.id, async () => 'released')).toBe('released');
  finish(true);
  await Promise.resolve();
  expect(f.runner.formKeys).toEqual([]);
});

test('a mutation queued ahead is observed before confirm and refuses the old launch', async () => {
  const f = await fixture();
  let entered!: () => void;
  let finish!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const move = f.service.exclusive(f.id, async () => {
    entered();
    await new Promise<void>(resolve => {
      finish = resolve;
    });
    f.registry.put({ ...f.registry.get(f.id)!, handle: 'new-launch' });
  });
  await started;
  const key = f.call();
  finish();
  await move;
  expect((await key).ok).toBe(false);
  expect(f.runner.formKeys).toEqual([]);
});

test('a lifecycle mutation queued behind waits until the single guarded key finishes', async () => {
  const f = await fixture();
  const order: string[] = [];
  let finish!: (value: boolean) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const key = f.call(() => {
    order.push('confirm');
    entered();
    return new Promise(resolve => {
      finish = resolve;
    });
  });
  await started;
  const move = f.service.exclusive(f.id, async () => {
    order.push('move');
    expect(f.runner.formKeys).toHaveLength(1);
  });
  expect(order).toEqual(['confirm']);
  finish(true);
  expect((await key).ok).toBe(true);
  await move;
  expect(order).toEqual(['confirm', 'move']);
});

test('even a registry change during confirm is checked again before the key', async () => {
  const f = await fixture();
  const result = await f.call(async () => {
    f.registry.put({ ...f.registry.get(f.id)!, handle: 'other' });
    return true;
  });
  expect(!result.ok && 'refused' in result.error && result.error.refused).toBe('launch_changed');
  expect(f.runner.formKeys).toEqual([]);
});

for (const missing of ['runner', 'key', 'clock'] as const) {
  test(`no ${missing} refuses without calling confirm`, async () => {
    const f = await fixture();
    if (missing === 'runner') f.ports.runner = () => undefined;
    if (missing === 'key') (f.runner as Runner).formKey = undefined;
    if (missing === 'clock') f.ports.after = undefined;
    let asks = 0;
    expect(
      await f.call(async () => {
        asks++;
        return true;
      }),
    ).toEqual({ ok: false, error: { refused: 'plugin_unavailable' } });
    expect(asks).toBe(0);
    expect(f.runner.formKeys).toEqual([]);
  });
}

test('a sequence or arbitrary string cannot be smuggled through the one-key contract', async () => {
  const f = await fixture();
  expect((await f.call(async () => true, 'Enter Enter' as FormKey)).ok).toBe(false);
  expect(f.runner.formKeys).toEqual([]);
});

test('a runner hold stays a refusal and no key is retried', async () => {
  const f = await fixture();
  let calls = 0;
  f.runner.formKey = async () => {
    calls++;
    throw new FakeRunnerFailure({ kind: 'held', code: 'held' });
  };
  expect(await f.call()).toEqual({ ok: false, error: { refused: 'held' } });
  expect(calls).toBe(1);
  expect(f.runner.formKeys).toEqual([]);
});

test('a host without the conditional lifecycle guard exposes no keyOnly capability', async () => {
  const f = await fixture();
  expect(f.form.keyOnly).toBeFunction();
  const old = await openHarness(
    { registry: f.registry, ports: f.ports, requireMayTouch: () => {}, stopFirst: new StopFirst() },
    f.id,
  );
  expect(old?.form?.keyOnly).toBeUndefined();
  expect(await old?.form?.key('Escape')).toEqual({ ok: true, value: undefined });
  expect(f.runner.formKeys).toEqual([{ handle: f.launch, key: 'Escape' }]);
});

test('launch and confirm are copied before waiting for the lifecycle lane', async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const began = new Promise<void>(resolve => {
    entered = resolve;
  });
  const earlier = f.service.exclusive(f.id, async () => {
    entered();
    await new Promise<void>(resolve => {
      release = resolve;
    });
    f.registry.put({ ...f.registry.get(f.id)!, handle: 'new-launch' });
  });
  await began;
  let forged = 0;
  const only = { launch: f.launch as string, confirm: async () => true };
  const key = f.form.keyOnly!('Enter', only);
  only.launch = 'new-launch';
  only.confirm = async () => {
    forged++;
    return true;
  };
  release();
  await earlier;
  expect(await key).toMatchObject({ ok: false, error: { refused: 'launch_changed' } });
  expect(forged).toBe(0);
  expect(f.runner.formKeys).toEqual([]);
});

test('a caller cannot replace the captured confirmation while it waits for the lane', async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const began = new Promise<void>(resolve => {
    entered = resolve;
  });
  const earlier = f.service.exclusive(f.id, async () => {
    entered();
    await new Promise<void>(resolve => {
      release = resolve;
    });
  });
  await began;
  const only = { launch: f.launch as string, confirm: async () => false };
  const key = f.form.keyOnly!('Enter', only);
  only.confirm = async () => true;
  release();
  await earlier;
  expect(await key).toMatchObject({ ok: false, error: { refused: 'confirmation_declined' } });
  expect(f.runner.formKeys).toEqual([]);
});

for (const elapsed of [2_000, 2_001, -1, Number.NaN])
  test(
    'a confirmation at an invalid monotonic elapsed time refuses even if its timer was not delivered: ' + elapsed,
    async () => {
      const f = await fixture();
      let now = 100;
      const harness = await openHarness(
        {
          registry: f.registry,
          ports: f.ports,
          requireMayTouch: () => {},
          stopFirst: new StopFirst(),
          keyGuard: {
            exclusive: (id, work) => f.service.exclusive(id, work),
            withinDeadline: (answer, late) => f.service.withinDeadline(answer, late, 2_000),
            monotonicMs: () => now,
          },
        },
        f.id,
      );
      const result = await harness!.form!.keyOnly!('Enter', {
        launch: f.launch,
        confirm: async () => {
          now = 100 + elapsed;
          return true;
        },
      });
      expect(result).toMatchObject({ ok: false, error: { refused: 'confirmation_declined' } });
      expect(f.runner.formKeys).toEqual([]);
      expect(f.deadlines.size).toBe(0);
    },
  );

test('a confirm that wrongly waits for the same queue times out and frees that lane', async () => {
  const f = await fixture();
  let entered!: () => void;
  const began = new Promise<void>(resolve => {
    entered = resolve;
  });
  let read: Promise<string> | undefined;
  const key = f.call(async () => {
    entered();
    read = f.service.exclusive(f.id, async () => 'released');
    await read;
    return true;
  });
  await began;
  for (const fire of f.deadlines) fire();
  expect(await key).toMatchObject({ ok: false, error: { refused: 'confirmation_declined' } });
  expect(await read).toBe('released');
  expect(f.runner.formKeys).toEqual([]);
});

test('a malformed confirmation is refused without invoking it', async () => {
  const f = await fixture();
  expect(await f.form.keyOnly!('Enter', { launch: f.launch, confirm: undefined as never })).toMatchObject({
    ok: false,
    error: { refused: 'confirmation_declined' },
  });
  expect(f.runner.formKeys).toEqual([]);
});

test('R5: the prompt-refusal flag is forwarded unchanged to the captured runner key', async () => {
  const f = await fixture();
  const seen: unknown[] = [];
  f.runner.formKey = async (...args) => {
    seen.push(args[3]);
  };
  expect(
    await f.form.keyOnly!('Escape', { launch: f.launch, confirm: async () => true, refuseOverPrompt: true }),
  ).toEqual({ ok: true, value: undefined });
  expect(seen).toEqual([{ refuseOverPrompt: true }]);
});
test('R5: a runner unable to honor prompt refusal fails closed instead of ignoring the flag', async () => {
  const f = await fixture();
  expect(
    await f.form.keyOnly!('Escape', { launch: f.launch, confirm: async () => true, refuseOverPrompt: true }),
  ).toMatchObject({ ok: false, error: { refused: 'not_ready' } });
  expect(f.runner.formKeys).toEqual([]);
});
test('R5: mutating the queued caller object cannot remove its prompt-refusal flag', async () => {
  const f = await fixture();
  let release!: () => void, entered!: () => void;
  const began = new Promise<void>(resolve => {
    entered = resolve;
  });
  const earlier = f.service.exclusive(f.id, async () => {
    entered();
    await new Promise<void>(resolve => {
      release = resolve;
    });
  });
  await began;
  const seen: unknown[] = [];
  f.runner.formKey = async (...args) => {
    seen.push(args[3]);
  };
  const only = { launch: f.launch, confirm: async () => true, refuseOverPrompt: true as const };
  const result = f.form.keyOnly!('Escape', only);
  Object.assign(only, { refuseOverPrompt: false });
  release();
  await earlier;
  expect((await result).ok).toBe(true);
  expect(seen).toEqual([{ refuseOverPrompt: true }]);
});

test('the caller’s synchronous last look reaches the runner, and a no from it presses nothing', async () => {
  const f = await fixture();
  let looked = 0;
  const refused = await f.form.keyOnly!('Enter', {
    launch: f.launch,
    confirm: async () => true,
    last: () => {
      looked++;
      return false;
    },
  });
  expect(refused.ok).toBe(false);
  expect(looked).toBe(1);
  expect(f.runner.formKeys).toEqual([]);
  const pressed = await f.form.keyOnly!('Enter', { launch: f.launch, confirm: async () => true, last: () => true });
  expect(pressed).toEqual({ ok: true, value: undefined });
  expect(f.runner.formKeys).toEqual([{ handle: f.launch, key: 'Enter' }]);
});
