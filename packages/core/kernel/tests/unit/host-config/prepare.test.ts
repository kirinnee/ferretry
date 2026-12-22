import { expect, test } from 'bun:test';
import { configHarness, updatesDef } from './support.ts';

test.each(['success', 'fingerprint-rejected', 'load-failed'] as const)(
  'the first explicit reload after an effective write begins before fingerprint IO and always ends (%s)',
  async mode => {
    const h = configHarness();
    await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const seen: string[] = [];
    h.files.port('updates').prepare(updatesDef, {
      begin: () => void seen.push('begin'),
      change: () => void seen.push('change'),
      end: () => void seen.push('end'),
      unconfirmed: () => void seen.push('unconfirmed'),
    });
    const info = h.fs.info;
    let firstInfo = true;
    h.fs.info = async path => {
      if (firstInfo) {
        firstInfo = false;
        seen.push('info');
        entered.resolve();
        await release.promise;
        if (mode === 'fingerprint-rejected') throw new Error('fingerprint unavailable');
      }
      return await info(path);
    };
    if (mode === 'load-failed') {
      h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
      h.fs.writeAtomic = async () => {
        throw new Error('disk write failed');
      };
    }
    const reload = h.files.reload().catch(() => undefined);
    await entered.promise;
    try {
      expect(seen).toEqual(['begin', 'info']);
    } finally {
      release.resolve();
      await reload;
    }
    expect(seen.filter(step => step !== 'info')).toEqual(['begin', 'end']);
    expect(h.files.port('updates').file(updatesDef)?.limit).toBe(5);
  },
);

test('prepare holds publication, starts before IO, and serializes two quick reloads', async () => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  const port = h.files.port('updates');
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const seen: string[] = [];
  port.prepare(updatesDef, {
    begin: () => void seen.push('begin'),
    change: async next => {
      seen.push(`prepare:${String(next?.limit)}`);
      if (next?.limit === 4) {
        entered.resolve();
        await release.promise;
      }
    },
    end: () => void seen.push('end'),
    unconfirmed: () => void seen.push('unconfirmed'),
  });
  port.watch(updatesDef, () => seen.push(`published:${String(port.file(updatesDef)?.limit)}`));
  h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
  const first = h.files.reload();
  await entered.promise;
  expect(port.file(updatesDef)?.limit).toBe(5);
  h.fs.seed(h.path('updates.yaml'), 'limit: 3\n');
  const second = h.files.reload();
  release.resolve();
  await Promise.all([first, second]);
  expect(seen).toEqual(['begin', 'prepare:4', 'published:4', 'end', 'begin', 'prepare:3', 'published:3', 'end']);
});

test.each(['timeout', 'failed'] as const)('a %s preparation cannot retain the looser snapshot', async why => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  const port = h.files.port('updates');
  const entered = Promise.withResolvers<void>();
  const failures: unknown[] = [];
  let ended = false;
  port.prepare(updatesDef, {
    begin: () => undefined,
    change: () => {
      entered.resolve();
      return why === 'timeout' ? new Promise<void>(() => undefined) : Promise.reject(new Error('private text'));
    },
    end: () => {
      ended = true;
    },
    unconfirmed: (next, reason) => void failures.push([next?.limit, reason]),
  });
  h.fs.seed(h.path('updates.yaml'), 'limit: 2\n');
  const reload = h.files.reload();
  await entered.promise;
  if (why === 'timeout') {
    h.clock.advance(1_999);
    expect(port.file(updatesDef)?.limit).toBe(5);
    h.clock.advance(1);
  }
  await reload;
  expect(port.file(updatesDef)?.limit).toBe(2);
  expect(failures).toEqual([[2, why]]);
  expect(ended).toBe(true);
  expect(h.log.lines.join('\n')).not.toContain('private text');
});

test('no subscriber preserves reloads and ordinary watch timing', async () => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  const seen: number[] = [];
  const port = h.files.port('updates');
  port.watch(updatesDef, () => seen.push(port.file(updatesDef)?.limit as number));
  h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
  await h.files.reload();
  expect(seen).toEqual([4]);
});

test('a failed reload releases the start barrier under the unchanged effective value', async () => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  let blocked = false;
  h.files.port('updates').prepare(updatesDef, {
    begin: () => {
      blocked = true;
    },
    change: () => undefined,
    end: () => {
      blocked = false;
    },
    unconfirmed: () => undefined,
  });
  const write = h.fs.writeAtomic;
  h.fs.writeAtomic = async () => {
    throw new Error('disk failed');
  };
  h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
  await h.files.reload().catch(() => undefined);
  h.fs.writeAtomic = write;
  expect(blocked).toBe(false);
  expect(h.files.port('updates').file(updatesDef)?.limit).toBe(5);
});

test('preparation owns only declared files; cancellation and subscriber mutations do not affect staged values', async () => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  const port = h.files.port('updates');
  const hooks = {
    begin: () => undefined,
    end: () => undefined,
    unconfirmed: () => undefined,
    change: (next: { limit: number } | undefined) => {
      if (next !== undefined) next.limit = 999;
    },
  };
  expect(() => h.files.port('logins').prepare(updatesDef, hooks)).toThrow('did not declare');
  const cancel = port.prepare(updatesDef, hooks);
  h.fs.seed(h.path('updates.yaml'), 'limit: 4\n');
  await h.files.reload();
  expect(port.file(updatesDef)?.limit).toBe(4);
  cancel();
  h.fs.seed(h.path('updates.yaml'), 'limit: 3\n');
  await h.files.reload();
  expect(port.file(updatesDef)?.limit).toBe(3);
});

test('throwing preparation and reporting callbacks never prevent publication or expose their errors', async () => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  const fail = () => {
    throw new Error('private callback output');
  };
  h.files.port('updates').prepare(updatesDef, { begin: fail, change: fail, unconfirmed: fail, end: fail });
  h.fs.seed(h.path('updates.yaml'), 'limit: 2\n');
  await h.files.reload();
  expect(h.files.port('updates').file(updatesDef)?.limit).toBe(2);
  expect(h.log.lines.join('\n')).not.toContain('private callback output');
});
