import { describe, expect, test } from 'bun:test';
import { STEP_UP_ACTS, type ClaimFreshStepUp } from '@ferretry/core-gate/contract';
import { WorkerProxyApprovals } from '../../daemon/lib/worker-approvals.ts';
import { ProxiesFileSchema } from '../../contract/index.ts';

const worker = `fy_device_id_${'a'.repeat(22)}`;
const entry = { url: 'http://proxy.test:8080', username: '${secret:PROXY_POOL_U}', password: '${secret:PROXY_POOL_P}' };
function world() {
  let file = ProxiesFileSchema.parse({ pool: { home: entry }, machine: { via: 'home' } });
  let saved: unknown;
  const subject = new WorkerProxyApprovals({
    file: () => file,
    workers: async () => [
      { id: worker, name: 'W'.repeat(64), platform: 'worker', createdAt: '2026-12-20T00:00:00.000Z' },
    ],
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () => undefined,
      put: async (_name, value) => {
        saved = value;
      },
    },
  });
  return {
    subject,
    saved: () => saved,
    set: (raw: unknown) => {
      file = ProxiesFileSchema.parse(raw);
      subject.changed();
    },
  };
}

describe('worker proxy consent', () => {
  test('host token, unlock or unbound proof cannot approve; a current exact pair can', async () => {
    // Arrange
    const { subject } = world();
    const pair = await subject.pair(worker, 'home');
    // Act + assert
    expect(pair.approved).toBe(false);
    expect(await subject.approve(worker, 'home')).toBe(pair.subject);
    expect(await subject.approve(worker, 'home', (() => false) as ClaimFreshStepUp)).toBe(pair.subject);
    const claim = ((act: unknown, bound: unknown) =>
      act === STEP_UP_ACTS.approveWorkerProxy && bound === pair.subject) as ClaimFreshStepUp;
    expect(await subject.approve(worker, 'home', claim)).toBeUndefined();
    expect((await subject.pair(worker, 'home')).approved).toBe(true);
    expect(JSON.parse(pair.subject.slice(68))).toEqual(['W'.repeat(64), 'home']);
  });
  for (const change of ['delete', 'rename', 'url', 'username', 'password'] as const)
    test(`${change} destroys approval; restoring identical values cannot revive it`, async () => {
      // Arrange
      const { subject, set } = world();
      await subject.approve(worker, 'home', (() => true) as ClaimFreshStepUp);
      const prior = await subject.pair(worker, 'home');
      // Act
      const pool =
        change === 'delete'
          ? {}
          : change === 'rename'
            ? { other: entry }
            : {
                home: {
                  ...entry,
                  [change]: change === 'url' ? 'http://other.test:8080' : '${secret:PROXY_POOL_OTHER}',
                },
              };
      set({ pool });
      set({ pool: { home: entry }, machine: { via: 'home' } });
      // Assert
      expect(prior.valid()).toBe(false);
      expect((await subject.pair(worker, 'home')).approved).toBe(false);
    });
  test('revoke is permanent; a proxy without sign-in needs no approval', async () => {
    // Arrange
    const { subject, set } = world();
    await subject.approve(worker, 'home', (() => true) as ClaimFreshStepUp);
    // Act
    await subject.remove(worker);
    // Assert
    expect((await subject.pair(worker, 'home')).approved).toBe(false);
    set({ pool: { home: { url: entry.url } } });
    expect((await subject.pair(worker, 'home')).approved).toBe(true);
    subject.removedWorker(worker);
    await expect(subject.pair(worker, 'home')).rejects.toThrow('current worker');
    await expect(subject.view()).resolves.toHaveLength(1);
  });
  test('switch edits and changes during the proof invalidate an already resolved launch', async () => {
    // Arrange
    const { subject, set, saved } = world();
    const pair = await subject.pair(worker, 'home');
    let changed = 0;
    const cancel = subject.onChange(() => {
      changed++;
    });
    // Act
    set({ pool: { home: entry }, machine: { via: 'off' } });
    // Assert
    expect(pair.valid()).toBe(false);
    expect(changed).toBe(1);
    expect(
      await subject.approve(
        worker,
        'home',
        ((act: unknown, bound: unknown) =>
          act === STEP_UP_ACTS.approveWorkerProxy && bound === pair.subject) as ClaimFreshStepUp,
      ),
    ).not.toBeUndefined();
    expect(saved()).toBeDefined();
    cancel();
  });
});

test('restored consent is read as a record; state damage refuses, and a failed save never grants in memory', async () => {
  // Arrange
  const file = ProxiesFileSchema.parse({ pool: { home: entry } });
  const ports = {
    file: () => file,
    workers: async () => [{ id: worker, name: 'worker', platform: 'worker', createdAt: '2026-12-20T00:00:00.000Z' }],
  };
  const restored = new WorkerProxyApprovals({
    ...ports,
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () =>
        JSON.stringify([
          {
            worker,
            proxy: 'home',
            entry,
            approvalId: 'a6682ae9-9975-4262-a0cc-f6ddad047b27',
            approvedAt: '2026-12-20T01:00:00.000Z',
            workerCreatedAt: '2026-12-20T00:00:00.000Z',
          },
        ]),
      put: async () => undefined,
    },
  });
  // Act + assert
  expect((await restored.pair(worker, 'home')).approved).toBe(true);
  expect((await restored.view())[0]?.approved).toEqual(['home']);
  const valid = restored.stamp();
  await restored.stop();
  expect(valid()).toBe(false);
  const damaged = new WorkerProxyApprovals({
    ...ports,
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () => {
        throw new Error('unreadable');
      },
      put: async () => undefined,
    },
  });
  expect((await damaged.pair(worker, 'home')).approved).toBe(false);
  expect(damaged.sentence()).toContain('could not be opened');
  const failing = new WorkerProxyApprovals({
    ...ports,
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () => undefined,
      put: async () => {
        throw new Error('cannot write');
      },
    },
  });
  await expect(failing.approve(worker, 'home', (() => true) as ClaimFreshStepUp)).rejects.toThrow('could not be saved');
  expect((await failing.pair(worker, 'home')).approved).toBe(false);
  await expect(restored.pair('unknown', 'home')).rejects.toThrow('current worker');
  await expect(restored.pair(worker, 'missing')).rejects.toThrow('current worker');
});

test('a config change in the claim or while the record is being saved wins over the approval', async () => {
  // Arrange
  const { subject, set } = world();
  // Act + assert
  await expect(
    subject.approve(worker, 'home', (() => {
      set({ pool: { home: entry }, machine: { via: 'off' } });
      return true;
    }) as ClaimFreshStepUp),
  ).rejects.toThrow('changed; approve it again');
  let during!: WorkerProxyApprovals;
  let fired = false;
  during = new WorkerProxyApprovals({
    file: () => ProxiesFileSchema.parse({ pool: { home: entry } }),
    workers: async () => [{ id: worker, name: 'worker', platform: 'worker', createdAt: '2026-12-20T00:00:00.000Z' }],
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () => undefined,
      put: async () => {
        if (!fired) {
          fired = true;
          during.changed(true);
        }
      },
    },
  });
  await expect(during.approve(worker, 'home', (() => true) as ClaimFreshStepUp)).rejects.toThrow(
    'changed during approval',
  );
  expect((await during.view())[0]?.approved).toEqual([]);
});

test('a delayed approval cannot overwrite a revoke on disk and revive after restart', async () => {
  // Arrange: hold the actual approval write while a revoke is requested.
  let release!: () => void;
  let started!: () => void;
  const writing = new Promise<void>(resolve => {
    started = resolve;
  });
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  let saved: unknown;
  let first = true;
  const ports = {
    file: () => ProxiesFileSchema.parse({ pool: { home: entry } }),
    workers: async () => [{ id: worker, name: 'worker', platform: 'worker', createdAt: '2026-12-20T00:00:00.000Z' }],
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () => saved as string | undefined,
      put: async (_name: unknown, value: unknown) => {
        if (first) {
          first = false;
          started();
          await pending;
        }
        saved = value;
      },
    },
  };
  const subject = new WorkerProxyApprovals(ports);
  const approving = subject.approve(worker, 'home', (() => true) as ClaimFreshStepUp);
  void approving.catch(() => undefined);
  await writing;
  // Act
  const revoking = subject.remove(worker);
  release();
  // Assert: rejection and memory are insufficient; the next process must also refuse.
  await expect(approving).rejects.toThrow('changed during approval');
  await revoking;
  expect((await new WorkerProxyApprovals(ports).pair(worker, 'home')).approved).toBe(false);
});

test('a change queued after claiming the proof cancels an approval before it can write', async () => {
  // Arrange
  const { subject, set } = world();
  // Act
  const approving = subject.approve(worker, 'home', (() => {
    queueMicrotask(() => set({ pool: { home: entry }, machine: { via: 'off' } }));
    return true;
  }) as ClaimFreshStepUp);
  // Assert
  await expect(approving).rejects.toThrow('changed during approval');
  expect((await subject.pair(worker, 'home')).approved).toBe(false);
});

test('sealed approvals retain the existing 128 KiB payload bound on load and write', async () => {
  // Arrange
  const record = {
    worker: `fy_device_id_${'b'.repeat(22)}`,
    proxy: 'home',
    entry,
    approvalId: 'a6682ae9-9975-4262-a0cc-f6ddad047b27',
    approvedAt: '2026-12-20T01:00:00.000Z',
    workerCreatedAt: '2026-12-20T00:00:00.000Z',
  };
  const records = [record];
  while (Buffer.byteLength(JSON.stringify([...records, record])) < 128 * 1024) records.push(record);
  const ports = {
    file: () => ProxiesFileSchema.parse({ pool: { home: entry } }),
    workers: async () => [{ id: worker, name: 'worker', platform: 'worker', createdAt: record.workerCreatedAt }],
    now: () => record.approvedAt,
  };
  let writes = 0;
  const full = new WorkerProxyApprovals({
    ...ports,
    document: {
      get: async () => JSON.stringify(records),
      put: async () => {
        writes++;
      },
    },
  });
  // Act + assert: adding a pair past the payload bound never reaches the sealed writer.
  await expect(full.approve(worker, 'home', (() => true) as ClaimFreshStepUp)).rejects.toThrow('could not be saved');
  expect(writes).toBe(0);
  const oversize = new WorkerProxyApprovals({
    ...ports,
    document: { get: async () => ' '.repeat(128 * 1024 + 1), put: async () => {} },
  });
  expect((await oversize.pair(worker, 'home')).approved).toBe(false);
  expect(oversize.sentence()).toContain('could not be opened');
});

/** A store that fails on demand and otherwise keeps what it was given, as a restarted daemon would read it. */
function flaky() {
  let stored: string | undefined;
  let failing = false;
  let file = ProxiesFileSchema.parse({ pool: { home: entry }, machine: { via: 'home' } });
  const ports = {
    file: () => file,
    workers: async () => [{ id: worker, name: 'worker', platform: 'worker', createdAt: '2026-12-20T00:00:00.000Z' }],
    now: () => '2026-12-20T01:00:00.000Z',
    document: {
      get: async () => stored,
      put: async (_name: unknown, value: unknown) => {
        if (failing) throw new Error('disk full');
        stored = value as string;
      },
    },
  };
  return {
    subject: new WorkerProxyApprovals(ports),
    restart: () => new WorkerProxyApprovals(ports),
    stored: () => stored,
    fail: (on: boolean) => {
      failing = on;
    },
    edit: (raw: unknown) => {
      file = ProxiesFileSchema.parse(raw);
    },
  };
}
const approveClaim = (() => true) as ClaimFreshStepUp;

test('a failed withdrawal write is retried by the next withdrawal, which reports its own result, and a restart refuses', async () => {
  // Arrange
  const { subject, restart, stored, fail } = flaky();
  await subject.approve(worker, 'home', approveClaim);
  const prior = await subject.pair(worker, 'home');
  expect((await restart().pair(worker, 'home')).approved).toBe(true);
  // Act: the withdrawal's write fails, then storage recovers and the same withdrawal is made again.
  fail(true);
  await expect(subject.remove(worker)).rejects.toThrow('could not be saved');
  // Assert: consent stays invalid while persistence is unresolved, though the record on disk still holds it.
  expect(prior.valid()).toBe(false);
  expect((await subject.pair(worker, 'home')).approved).toBe(false);
  expect(JSON.parse(stored() ?? '[]')).toHaveLength(1);
  fail(false);
  await expect(subject.remove(worker)).resolves.toBeUndefined();
  expect(JSON.parse(stored() ?? '[]')).toHaveLength(0);
  expect(subject.sentence()).toBeUndefined();
  expect((await restart().pair(worker, 'home')).approved).toBe(false);
});

test('a failed background save leaves the queue usable: a later approval and a later withdrawal both reach storage', async () => {
  // Arrange
  const { subject, restart, stored, fail, edit } = flaky();
  await subject.approve(worker, 'home', approveClaim);
  fail(true);
  // Act: a configuration change and a withdrawal each fail to save in the background.
  edit({ pool: { home: { ...entry, url: 'http://other.test:8080' } } });
  subject.changed();
  await expect(subject.remove(worker)).rejects.toThrow('could not be saved');
  expect(subject.sentence()).toContain('could not be saved');
  // Assert: nothing is approved while the record is unresolved
  expect((await subject.view())[0]?.approved).toEqual([]);
  fail(false);
  edit({ pool: { home: entry }, machine: { via: 'home' } });
  subject.changed();
  expect(await subject.approve(worker, 'home', approveClaim)).toBeUndefined();
  expect(JSON.parse(stored() ?? '[]')).toHaveLength(1);
  expect((await restart().pair(worker, 'home')).approved).toBe(true);
  await subject.remove(worker);
  expect((await restart().pair(worker, 'home')).approved).toBe(false);
});

test('a shutdown after a failed withdrawal write makes one more attempt, so a restart cannot restore the consent', async () => {
  // Arrange
  const { subject, restart, fail } = flaky();
  await subject.approve(worker, 'home', approveClaim);
  fail(true);
  void subject.removedWorker(worker).catch(() => undefined);
  await subject.view();
  // Act
  fail(false);
  await subject.stop();
  // Assert
  expect((await restart().pair(worker, 'home')).approved).toBe(false);
});

test('a failed save invalidates every launch already resolved from an approval, and tells its subscribers', async () => {
  // Arrange: a launch has resolved an approved pair and now waits for its audit or transport handoff.
  const { subject, fail, stored } = flaky();
  await subject.approve(worker, 'home', approveClaim);
  const resolved = await subject.pair(worker, 'home');
  const stamp = subject.stamp();
  let told = 0;
  const cancel = subject.onChange(() => {
    told++;
  });
  expect(resolved.approved).toBe(true);
  expect(resolved.valid()).toBe(true);
  // Act: another approval write fails, which clears every approval in memory.
  fail(true);
  await expect(subject.approve(worker, 'home', approveClaim)).rejects.toThrow('could not be saved');
  // Assert: the resolved launch is no longer authorised, its subscribers heard of it, and nothing is approved afterwards.
  expect(resolved.valid()).toBe(false);
  expect(stamp()).toBe(false);
  expect(told).toBe(1);
  expect((await subject.pair(worker, 'home')).approved).toBe(false);
  expect(JSON.parse(stored() ?? '[]')).toHaveLength(1);
  cancel();
});
