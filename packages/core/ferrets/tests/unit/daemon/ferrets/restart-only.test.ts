import { expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { PERSON_ORIGIN, type RestartOnlyOptions, type RunnerHandle } from '../../../../contract/index.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { additivesFixture } from './additives-fixture.ts';
import { restartOnly, RestartAttempt } from '../../../../daemon/lib/ferrets/restart-only.ts';

async function fixture() {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const launch = (await f.service.handle(f.id))!;
  const deadlines = new Map<() => void, number>();
  f.ports.after = (ms, fire) => {
    deadlines.set(fire, ms);
    return () => {
      deadlines.delete(fire);
    };
  };
  const stopping: string[] = [];
  f.ports.stopping = id => {
    stopping.push(id);
  };
  const port = ferretsPort(f.service, 'warden');
  const call = (confirm: () => Promise<boolean> = async () => true, extra: Partial<RestartOnlyOptions> = {}) =>
    port.restartOnly!(f.id, undefined, { origin: PERSON_ORIGIN, launch, confirm, ...extra });
  return { ...f, launch, deadlines, stopping, port, call };
}

test('the one guarded restart returns its recorded new launch and stops the old pane once', async () => {
  const f = await fixture();
  const order: string[] = [];
  f.ports.lastSnapshot = async () => {
    order.push('snapshot');
  };
  const stop = f.harness.stop.bind(f.harness);
  f.harness.stop = async (...args) => {
    order.push('stop');
    await stop(...args);
  };
  const result = await f.call(async () => {
    order.push('confirm');
    expect([...f.deadlines.values()]).toContain(2_000);
    return true;
  });
  const launch = await f.service.handle(f.id);
  expect(result).toEqual({ ok: true, value: { ferret: f.id, launch: launch! } });
  expect(launch).not.toBe(f.launch);
  expect(await f.runner.alive(f.launch)).toBe(false);
  expect(f.runner.starts).toBe(2);
  expect(order).toEqual(['snapshot', 'confirm', 'stop']);
  expect(f.stopping).toEqual([f.id]);
});

for (const answer of ['false', 'throw', 'not true'] as const)
  test(`a ${answer} final check stops and starts nothing and emits no stopping notice`, async () => {
    const f = await fixture();
    const before = f.registry.get(f.id);
    const result = await f.call(async () => {
      if (answer === 'throw') throw new Error('PRIVATE');
      return answer === 'false' ? false : (undefined as unknown as boolean);
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'restart_declined' } });
    expect(f.registry.get(f.id)).toEqual(before);
    expect(await f.runner.alive(f.launch)).toBe(true);
    expect(f.runner.starts).toBe(1);
    expect(f.stopping).toEqual([]);
  });

for (const changed of ['stopped', 'different', 'gone', 'remote'] as const)
  test(`a ${changed} observed launch is refused before asking confirm`, async () => {
    const f = await fixture();
    if (changed === 'gone') f.registry.remove(f.id);
    else
      f.registry.put({
        ...f.registry.get(f.id)!,
        ...(changed === 'stopped'
          ? { state: 'stopped' }
          : changed === 'remote'
            ? { machine: 'other' }
            : { handle: 'other' }),
      });
    let asks = 0;
    const result = await f.call(async () => {
      asks++;
      return true;
    });
    expect(result.ok).toBe(false);
    if (changed !== 'gone') expect(result).toMatchObject({ error: { code: 'restart_launch_moved' } });
    expect(asks).toBe(0);
    expect(f.runner.starts).toBe(1);
    expect(f.stopping).toEqual([]);
  });

test('a launch changed during the final callback is checked once more before stop', async () => {
  const f = await fixture();
  const result = await f.call(async () => {
    f.registry.put({ ...f.registry.get(f.id)!, handle: 'changed' });
    return true;
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'restart_launch_moved' } });
  expect(await f.runner.alive(f.launch)).toBe(true);
  expect(f.stopping).toEqual([]);
});

test('a pane already proved gone receives no stop or replacement', async () => {
  const f = await fixture();
  f.runner.gone = async () => true;
  expect(await f.call()).toMatchObject({ ok: false, error: { code: 'restart_launch_moved' } });
  expect(f.runner.starts).toBe(1);
});

test('confirmation runs after preflight: a refused start gate leaves the old pane untouched', async () => {
  const f = await fixture();
  f.ports.decide = async () => ({ allow: false, reason: 'over its limit' });
  let asks = 0;
  expect(
    await f.call(async () => {
      asks++;
      return true;
    }),
  ).toEqual({ ok: false, error: { code: 'refused', reason: 'over its limit' } });
  expect(asks).toBe(0);
  expect(await f.runner.alive(f.launch)).toBe(true);
  expect(f.runner.starts).toBe(1);
});

test('a snapshot awaited by replacement cannot hide a person taking the screen before confirmation', async () => {
  const f = await fixture();
  let held = false;
  f.ports.lastSnapshot = async () => {
    held = true;
  };
  expect(await f.call(async () => !held)).toMatchObject({ ok: false, error: { code: 'restart_declined' } });
  expect(await f.runner.alive(f.launch)).toBe(true);
  expect(f.stopping).toEqual([]);
});

test('the fixed two-second deadline releases the queue; late confirmation cannot restart it', async () => {
  const f = await fixture();
  let entered!: () => void;
  let finish!: (value: boolean) => void;
  const began = new Promise<void>(resolve => {
    entered = resolve;
  });
  const result = f.call(() => {
    entered();
    return new Promise(resolve => {
      finish = resolve;
    });
  });
  await began;
  for (const [fire, ms] of f.deadlines) if (ms === 2_000) fire();
  expect(await result).toMatchObject({ ok: false, error: { code: 'restart_declined' } });
  expect(await f.service.exclusive(f.id, async () => 'free')).toBe('free');
  finish(true);
  await Promise.resolve();
  expect(f.runner.starts).toBe(1);
  expect(await f.runner.alive(f.launch)).toBe(true);
});

test('a confirmation cannot call stop back into its own queue', async () => {
  const f = await fixture();
  expect(
    await f.call(async () => {
      await f.service.stop(f.id, 'now');
      return true;
    }),
  ).toMatchObject({ ok: false, error: { code: 'restart_declined' } });
  expect(await f.runner.alive(f.launch)).toBe(true);
  expect(await f.service.exclusive(f.id, async () => 'free')).toBe('free');
});

test('an unavailable confirmation clock refuses without stopping the pane', async () => {
  const f = await fixture();
  f.ports.after = undefined;
  expect(await f.call()).toMatchObject({ ok: false, error: { code: 'restart_declined' } });
  expect(await f.runner.alive(f.launch)).toBe(true);
});

test('a restart that stopped the old pane but failed to launch has its own typed outcome', async () => {
  const f = await fixture();
  f.runner.start = async () => err('failed');
  expect(await f.call()).toMatchObject({ ok: false, error: { code: 'stopped_not_restarted' } });
  expect(await f.runner.alive(f.launch)).toBe(false);
});

test('an unconfirmed stop cannot be reported as a no-effect refusal', async () => {
  const f = await fixture();
  f.harness.stop = async () => {
    throw new Error('stop outcome unreadable');
  };
  expect(await f.call()).toMatchObject({ ok: false, error: { code: 'restart_uncertain' } });
  expect(f.runner.starts).toBe(1);
});

test('a history error after a recorded new launch still answers that exact launch', async () => {
  const f = await fixture();
  f.ports.history = async () => {
    throw new Error('history failed');
  };
  const result = await f.call();
  expect(result).toEqual({ ok: true, value: { ferret: f.id, launch: (await f.service.handle(f.id))! } });
  expect(f.runner.starts).toBe(2);
});

test('a queued second replacement cannot lend its handle to the first restart receipt', async () => {
  const f = await fixture();
  let entered!: () => void;
  let finish!: (value: boolean) => void;
  const began = new Promise<void>(resolve => {
    entered = resolve;
  });
  const first = f.call(() => {
    entered();
    return new Promise(resolve => {
      finish = resolve;
    });
  });
  await began;
  const second = f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
  finish(true);
  const receipt = await first;
  await second;
  expect(receipt.ok).toBe(true);
  if (receipt.ok) {
    expect(receipt.value.launch).not.toBe(f.launch);
    expect(receipt.value.launch).not.toBe(await f.service.handle(f.id));
  }
  expect(f.runner.starts).toBe(3);
});

test('only Warden can use the new door; invalid origin and malformed binding refuse', async () => {
  const f = await fixture();
  const options = { origin: PERSON_ORIGIN, launch: f.launch, confirm: async () => true };
  for (const consumer of ['board', 'conversation', 'mailbox'])
    expect((await ferretsPort(f.service, consumer).restartOnly!(f.id, undefined, options)).ok).toBe(false);
  expect((await f.port.restartOnly!(f.id, undefined, { ...options, origin: undefined } as never)).ok).toBe(false);
  for (const extra of [{ launch: '' }, { launch: undefined }, { confirm: undefined }])
    expect((await f.call(undefined, extra as Partial<RestartOnlyOptions>)).ok).toBe(false);
  expect(f.runner.starts).toBe(1);
});

test('the public door forwards only its declared replacement fields', async () => {
  const f = await fixture();
  const result = await f.call(async () => true, {
    automatic: true,
    actor: 'warden',
    target: { harness: 'missing' },
    noTurn: true,
  } as never);
  expect(result.ok).toBe(true);
  expect(f.history.at(-1)?.data).toMatchObject({ automatic: true, replacedLiveTerminal: true });
});

test('an unrecorded replacement and an early host exception are never successful receipts', async () => {
  const f = await fixture();
  expect(
    await restartOnly(f.id, { origin: PERSON_ORIGIN, launch: f.launch, confirm: async () => true }, async () =>
      ok(f.id),
    ),
  ).toMatchObject({ ok: false, error: { code: 'failed' } });
  expect(
    await restartOnly(f.id, { origin: PERSON_ORIGIN, launch: f.launch, confirm: async () => true }, async () => {
      throw new Error('private host error');
    }),
  ).toMatchObject({ ok: false, error: { code: 'failed' } });
  const attempt = new RestartAttempt(f.id, f.launch, async () => true);
  attempt.stopped();
  attempt.launched(undefined);
  attempt.launched(f.launch as RunnerHandle);
  expect(attempt.answer(ok(f.id))).toMatchObject({ ok: false, error: { code: 'stopped_not_restarted' } });
});
