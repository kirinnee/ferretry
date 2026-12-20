import { expect, test } from 'bun:test';
import { PERSON_ORIGIN, type FormKey, type Runner } from '../../../../contract/index.ts';
import { FakeRunnerFailure } from '../../../../contract/testing/index.ts';
import { additivesFixture } from './additives-fixture.ts';
import { ConfirmationQueue } from '../../../../daemon/lib/ferrets/confirmation-queue.ts';
import { KeyedSerialExecutor } from '../../../../daemon/lib/ferrets/serial.ts';
import { openHarness } from '../../../../daemon/lib/ferrets/harness-facade.ts';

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

for (const method of ['exclusive', 'stop'] as const) {
  test(`a confirm cannot re-enter this ferret's ${method} queue or lock later work`, async () => {
    const f = await fixture();
    const result = await f.call(async () => {
      if (method === 'stop') await f.service.stop(f.id, 'now');
      else
        await f.service.exclusive(f.id, async () => {
          throw new Error('must not run');
        });
      return true;
    });
    expect(!result.ok && 'refused' in result.error && result.error.refused).toBe('confirmation_declined');
    expect(f.runner.formKeys).toEqual([]);
    expect(await f.service.exclusive(f.id, async () => 'free')).toBe('free');
  });
}

test('async descendants of a timed-out confirmation still cannot mutate the held ferret', async () => {
  const f = await fixture();
  let resume!: () => void;
  let entered!: () => void;
  let refusal!: Promise<unknown>;
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const result = f.call(async () => {
    entered();
    await new Promise<void>(resolve => {
      resume = resolve;
    });
    refusal = f.service.exclusive(f.id, async () => 'must not run').catch(error => error.code);
    await refusal;
    return true;
  });
  await started;
  for (const fire of f.deadlines) fire();
  expect((await result).ok).toBe(false);
  resume();
  await Promise.resolve();
  await Promise.resolve();
  expect(await refusal).toBe('form_key_reentry');
  expect(f.runner.formKeys).toEqual([]);
});

test('nested checks for different ferrets retain all held queue guards and do not block unrelated work', async () => {
  const queue = new ConfirmationQueue(new KeyedSerialExecutor());
  const refusal = async (key: string) => {
    let timer!: ReturnType<typeof setTimeout>;
    try {
      const answer = await Promise.race([
        queue.run(key, async () => 'unexpected mutation').catch(error => error.message),
        new Promise<string>(resolve => {
          timer = setTimeout(() => resolve('queue locked'), 500);
        }),
      ]);
      expect(answer).toContain('cannot mutate');
    } finally {
      clearTimeout(timer);
    }
  };
  await queue.run('a', () =>
    queue.confirm('a', async () => {
      expect(await queue.run('b', async () => 'read b')).toBe('read b');
      await queue.confirm('b', async () => {
        await refusal('a');
        await refusal('b');
      });
    }),
  );
  expect(await queue.run('a', async () => 'free')).toBe('free');
});

test('a host without the conditional lifecycle queue exposes no keyOnly capability', async () => {
  const f = await fixture();
  expect(f.form.keyOnly).toBeFunction();
  const old = await openHarness({ registry: f.registry, ports: f.ports, requireMayTouch: () => {} }, f.id);
  expect(old?.form?.keyOnly).toBeUndefined();
  expect(await old?.form?.key('Escape')).toEqual({ ok: true, value: undefined });
  expect(f.runner.formKeys).toEqual([{ handle: f.launch, key: 'Escape' }]);
});
