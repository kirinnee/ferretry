import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import { StoreDamagedError, UndeclaredStateFileError } from '../../../host/state/errors.ts';
import { damageOf } from '../../../host/state/format.ts';
import {
  allFiles,
  blobFile,
  taskFile,
  counterFile,
  keyFile,
  logFile,
  memoryStore,
  requiredFile,
  rulesFile,
} from './support.ts';

describe('StatePort: json files and the one-format rule', () => {
  test('a write puts "format" first and a read hands back the value without it', async () => {
    const { port, fs, path } = memoryStore();
    await port.write(counterFile, { count: 3 });
    const text = fs.snapshot().get(path('counter.json')) ?? '';
    expect(text.trimStart().startsWith('{\n  "format": 2,')).toBe(true);
    expect(await port.read(counterFile)).toEqual({ ok: true, value: { count: 3 } });
  });

  test('a file that does not exist reads as undefined, not as damage', async () => {
    const { port } = memoryStore();
    expect(await port.read(counterFile)).toEqual({ ok: true, value: undefined });
    expect(port.damaged()).toEqual([]);
  });

  const refusals: ReadonlyArray<readonly [string, string, string]> = [
    ['unparsable', '{ not json', 'unparsable'],
    ['no_format (no key)', '{"count":1}', 'no_format'],
    ['no_format (not an object)', '[1,2]', 'no_format'],
    ['lower_format', '{"format":1,"count":1}', 'lower_format'],
    ['higher_format', '{"format":3,"count":1}', 'higher_format'],
    ['schema', '{"format":2,"count":"many"}', 'schema'],
  ];
  for (const [name, text, reason] of refusals) {
    test(`a ${name} file is damaged with a sentence naming it, and nothing is rewritten`, async () => {
      const { port, fs, path } = memoryStore();
      fs.seed(path('counter.json'), text);
      const read = await port.read(counterFile);
      expect(read.ok).toBe(false);
      if (read.ok) return;
      expect(read.error.reason).toBe(reason as typeof read.error.reason);
      expect(read.error.file).toBe('state/demo/counter.json');
      expect(read.error.sentence).toContain('state/demo/counter.json');
      expect(port.damaged()).toEqual([read.error]);
      expect(fs.snapshot().get(path('counter.json'))).toBe(text);
    });
  }

  test('a required file that is missing is damaged (missing), not empty', async () => {
    const { port } = memoryStore();
    const read = await port.read(requiredFile);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.reason).toBe('missing');
  });

  test('a read fault is damaged (io)', async () => {
    const { port, fs } = memoryStore();
    fs.readTail = async () => {
      throw new Error('EIO: disk gone');
    };
    const read = await port.read(counterFile);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.reason).toBe('io');
  });

  test('a damaged file is never written over, update included; repairing it clears the damage', async () => {
    const { port, fs, path } = memoryStore();
    fs.seed(path('counter.json'), '{ broken');
    await port.read(counterFile);
    await expect(port.write(counterFile, { count: 1 })).rejects.toBeInstanceOf(StoreDamagedError);
    const updated = await port.update(counterFile, () => ({ count: 9 }));
    expect(updated.ok).toBe(false);
    expect(fs.snapshot().get(path('counter.json'))).toBe('{ broken');
    fs.seed(path('counter.json'), '{"format":2,"count":5}');
    await port.write(counterFile, { count: 6 });
    expect(port.damaged()).toEqual([]);
  });

  test('a schema-less file is read as the object it holds', async () => {
    const free = defineState({ name: 'free', path: 'free.json', store: 'json', format: 1 });
    const { port } = memoryStore({ files: [free] });
    await port.write(free, { anything: [1, 2] });
    expect(await port.read(free)).toEqual({ ok: true, value: { anything: [1, 2] } });
  });

  test('a value that fails its schema is refused before it is written', async () => {
    const { port, fs, path } = memoryStore();
    await expect(port.write(counterFile, { count: 'x' } as never)).rejects.toBeInstanceOf(TypeError);
    expect(fs.snapshot().has(path('counter.json'))).toBe(false);
  });
});

describe('StatePort: host-owned strict I/O revalidation', () => {
  const io = damageOf('state/demo/counter.json', 'io', 'one EIO');

  test('validates a bounded JSON document and announces live recovery', async () => {
    const changes: number[] = [];
    const { port, fs, path } = memoryStore({ initialDamage: [io], changed: damage => changes.push(damage.length) });
    fs.seed(path('counter.json'), '{"format":2,"count":1}');
    await port.revalidateIoDamage();
    expect(port.damaged()).toEqual([]);
    expect(changes).toEqual([0]);
  });

  test('strict revalidation confirms optional absence with a bounded read and final metadata', async () => {
    const changes: number[] = [];
    const { port, fs } = memoryStore({ initialDamage: [io], changed: damage => changes.push(damage.length) });
    const readTail = fs.readTail.bind(fs);
    const caps: number[] = [];
    fs.readTail = async (path, cap) => {
      caps.push(cap);
      return await readTail(path, cap);
    };
    await port.revalidateIoDamage();
    expect(caps).toEqual([4 * 1024 * 1024 + 1]);
    expect(port.damaged()).toEqual([]);
    expect(changes).toEqual([0]);
  });

  test('a required JSON file cannot recover through absence', async () => {
    const missingIo = damageOf('state/demo/required.json', 'io', 'one EIO');
    const { port } = memoryStore({ initialDamage: [missingIo] });
    await port.revalidateIoDamage();
    expect(port.damaged()).toEqual([missingIo]);
  });

  for (const fault of [
    'appeared',
    'transient-file',
    'new-marker',
    'readTail',
    'final-info',
    'new-final-marker',
  ] as const) {
    test(`optional absence retains the I/O guard on ${fault}`, async () => {
      const { port, fs, path } = memoryStore({ initialDamage: [io] });
      const readTail = fs.readTail.bind(fs);
      const info = fs.info.bind(fs);
      let calls = 0;
      fs.info = async file => {
        if (++calls === 3) {
          if (fault === 'final-info') throw new Error('EIO');
          if (fault === 'new-final-marker') {
            fs.readTail = async () => {
              throw new Error('one EIO');
            };
            await port.read(counterFile);
            fs.readTail = readTail;
          }
        }
        return await info(file);
      };
      fs.readTail = async (...args) => {
        if (fault === 'readTail') throw new Error('EIO');
        if (fault === 'transient-file') fs.seed(path('counter.json'), '{"format":2,"count":1}');
        const bytes = await readTail(...args);
        if (fault === 'appeared') fs.seed(path('counter.json'), '{ broken');
        if (fault === 'transient-file') await fs.remove(path('counter.json'));
        if (fault === 'new-marker') {
          fs.readTail = async () => {
            throw new Error('one EIO');
          };
          await port.read(counterFile);
          fs.readTail = readTail;
        }
        return bytes;
      };
      await port.revalidateIoDamage();
      expect(port.damaged()).toHaveLength(1);
      if (fault === 'new-marker' || fault === 'new-final-marker') expect(port.damaged()[0]).not.toBe(io);
    });
  }

  for (const fault of ['info', 'readTail', 'oversize', 'structural', 'replacement', 'new-marker'] as const) {
    test(`strict revalidation retains the guard on ${fault}`, async () => {
      const { port, fs, path } = memoryStore({ initialDamage: [io] });
      fs.seed(path('counter.json'), '{"format":2,"count":1}');
      const info = fs.info.bind(fs);
      const readTail = fs.readTail.bind(fs);
      if (fault === 'info')
        fs.info = async () => {
          throw new Error('EIO');
        };
      else if (fault === 'oversize')
        fs.info = async p => {
          const found = await info(p);
          return found === undefined ? undefined : { ...found, size: 100_000_000 };
        };
      else if (fault === 'structural') fs.seed(path('counter.json'), '{ broken');
      else
        fs.readTail = async (...args) => {
          if (fault === 'readTail') throw new Error('EIO');
          const bytes = await readTail(...args);
          if (fault === 'replacement') fs.seed(path('counter.json'), '{ broken');
          if (fault === 'new-marker') {
            fs.seed(path('counter.json'), '{ broken');
            fs.readTail = readTail;
            await port.read(counterFile);
          }
          return bytes;
        };
      await port.revalidateIoDamage();
      expect(port.damaged()).toHaveLength(1);
      if (fault === 'new-marker' || fault === 'structural') {
        expect(port.damaged()[0]?.reason).toBe('unparsable');
        await expect(port.write(counterFile, { count: 2 })).rejects.toBeInstanceOf(StoreDamagedError);
      }
    });
  }

  test('an intervening structural marker cannot be cleared by an older successful validation', async () => {
    const { port, fs, path } = memoryStore({ initialDamage: [io] });
    fs.seed(path('counter.json'), '{"format":2,"count":1}');
    const info = fs.info.bind(fs);
    const snapshot = await info(path('counter.json'));
    let calls = 0;
    fs.info = async p => {
      calls++;
      if (calls === 3) {
        fs.seed(p, '{ broken');
        await port.read(counterFile);
      }
      return snapshot;
    };
    await port.revalidateIoDamage();
    expect(port.damaged().map(d => d.reason)).toEqual(['unparsable']);
    await expect(port.write(counterFile, { count: 2 })).rejects.toBeInstanceOf(StoreDamagedError);
  });

  test('a newer identical I/O marker on the same incarnation survives an older validation', async () => {
    const { port, fs, path } = memoryStore({ initialDamage: [io] });
    fs.seed(path('counter.json'), '{"format":2,"count":1}');
    const info = fs.info.bind(fs);
    const readTail = fs.readTail.bind(fs);
    let calls = 0;
    fs.info = async p => {
      if (++calls === 3) {
        fs.readTail = async () => {
          throw new Error('one EIO');
        };
        await port.read(counterFile);
        fs.readTail = readTail;
      }
      return await info(p);
    };
    await port.revalidateIoDamage();
    expect(port.damaged()).toHaveLength(1);
    expect(port.damaged()[0]?.reason).toBe('io');
    expect(port.damaged()[0]).not.toBe(io);
    await port.revalidateIoDamage();
    expect(port.damaged()).toEqual([]);
  });

  test('a subsequent I/O error never downgrades structural damage into a recoverable marker', async () => {
    const { port, fs, path } = memoryStore();
    fs.seed(path('counter.json'), '{ broken');
    await port.read(counterFile);
    fs.readTail = async () => {
      throw new Error('EIO');
    };
    await port.read(counterFile);
    expect(port.damaged().map(d => d.reason)).toEqual(['unparsable']);
    await port.revalidateIoDamage();
    expect(port.damaged().map(d => d.reason)).toEqual(['unparsable']);
  });
});

describe('StatePort: narrower damaged policy', () => {
  test('a damaged file with a narrower policy reads as empty, and the subsystem stays up', async () => {
    const events: string[] = [];
    const { port, fs, path } = memoryStore({ report: event => events.push(`${event.policy}:${event.damage.reason}`) });
    fs.seed(path('sign-in-rules.json'), '{"format":1,"rules":42}');
    expect(await port.read(rulesFile)).toEqual({ ok: true, value: undefined });
    expect(port.damaged()).toEqual([]);
    expect(port.narrowed().map(d => d.reason)).toEqual(['schema']);
    expect(events).toEqual(['narrower:schema']);
  });

  test('the same damage is journaled once per file, however many looks find it, until it is repaired or rewritten', async () => {
    const events: string[] = [];
    const { port, fs, path } = memoryStore({ report: event => events.push(`${event.policy}:${event.damage.reason}`) });
    fs.seed(path('sign-in-rules.json'), '{ not json');
    for (let look = 0; look < 5; look += 1) {
      await port.read(rulesFile);
      await port.update(rulesFile, current => current ?? { rules: [] });
    }
    expect(events).toEqual(['narrower:unparsable']);
    // Rewritten into another damage: that is a new fact, said once.
    fs.seed(path('sign-in-rules.json'), '{"format":1,"rules":42}');
    await port.read(rulesFile);
    await port.read(rulesFile);
    expect(events).toEqual(['narrower:unparsable', 'narrower:schema']);
    // Repaired: the file reads as itself again, and a new damage is said once more.
    fs.seed(path('sign-in-rules.json'), '{"format":1,"rules":[]}');
    expect(await port.read(rulesFile)).toEqual({ ok: true, value: { rules: [] } });
    // A successful read resets only the journal-note memory; a guarded write still owns repair.
    expect(port.narrowed().map(d => d.reason)).toEqual(['schema']);
    fs.seed(path('sign-in-rules.json'), '{ not json');
    await port.read(rulesFile);
    await port.read(rulesFile);
    expect(events).toEqual(['narrower:unparsable', 'narrower:schema', 'narrower:unparsable']);
  });

  test('an io fault that recovered is journaled again when it returns: fault, success, the same fault is two notes', async () => {
    const notes = (events: string[]) => events.filter(event => event === 'io');
    // Every line-wise read of a narrower journal: each notes a fault and each must reset its note memory on a success.
    const narrowLog = defineState({
      name: 'nlog',
      path: 'nlog.jsonl',
      store: 'jsonl',
      format: 1,
      schema: z.strictObject({ count: z.number().int() }),
      onDamaged: { narrower: 'reads as empty' },
    });
    const reads: Record<
      string,
      (port: ReturnType<typeof memoryStore>['port'], file: typeof narrowLog) => Promise<unknown>
    > = {
      records: async (port, file) => await port.records(file),
      tail: async (port, file) => await port.tail(file, { maxBytes: 4096 }),
      lines: async (port, file) => {
        for await (const _ of port.lines(file)) void _;
      },
      range: async (port, file) => await port.range(file, { offset: 0, length: 4096 }),
    };
    for (const [name, look] of Object.entries(reads)) {
      const events: string[] = [];
      const { port, fs, path } = memoryStore({
        files: [narrowLog],
        report: event => events.push(event.damage.reason),
      });
      fs.seed(path('nlog.jsonl'), '{"format":1,"count":1}\n');
      const good = {
        readBytes: fs.readBytes,
        readTail: fs.readTail,
        readRange: fs.readRange,
        streamBytes: fs.streamBytes,
      };
      const broken = async () => {
        throw new Error('EIO: disk gone');
      };
      const fault = (on: boolean) => {
        if (on) Object.assign(fs, { readBytes: broken, readTail: broken, readRange: broken, streamBytes: broken });
        else Object.assign(fs, good);
      };
      const attempt = async () => {
        try {
          await look(port, narrowLog);
        } catch {
          // a subsystem-style refusal is not what this checks
        }
      };
      fault(true);
      await attempt();
      await attempt();
      expect([name, notes(events).length]).toEqual([name, 1]);
      expect(port.narrowed().map(damage => damage.reason)).toEqual(['io']);
      fault(false);
      await attempt();
      expect(port.narrowed().map(damage => damage.reason)).toEqual(['io']);
      fault(true);
      await attempt();
      await attempt();
      expect([name, notes(events).length]).toEqual([name, 2]);
    }
  });

  for (const policy of ['subsystem', 'narrower'] as const) {
    test(`an io marker never hides lingering structural ${policy} damage after read recovery`, async () => {
      const file = defineState({
        name: 'journal',
        path: 'journal.jsonl',
        store: 'jsonl',
        format: 1,
        schema: z.strictObject({ count: z.number().int() }),
        onDamaged: policy === 'subsystem' ? 'subsystem' : { narrower: 'reads valid lines only' },
      });
      const io = damageOf('state/demo/journal.jsonl', 'io', 'disk gone');
      const changed: number[] = [];
      const { port, fs, path } = memoryStore({
        files: [file],
        ...(policy === 'subsystem' ? { initialDamage: [io] } : { initialNarrowed: [io] }),
        changed: damages => changed.push(damages.length),
      });
      const bytes = '{"format":1,"count":1}\n{"format":1,"count":"bad"}\n';
      fs.seed(path('journal.jsonl'), bytes);
      // A successful read never erases the write guard, even when it only sees valid bytes.
      expect((await port.range(file, { offset: 0, length: 23 }))?.lines).toHaveLength(1);
      expect((policy === 'subsystem' ? port.damaged() : port.narrowed()).map(damage => damage.reason)).toEqual(['io']);
      await expect(port.write(file, [{ count: 9 }] as never)).rejects.toBeInstanceOf(StoreDamagedError);
      expect(fs.snapshot().get(path('journal.jsonl'))).toBe(bytes);
      // Healthy bytes reset note memory, but the guard stays until a write validates the file.
      const recovered = memoryStore({
        files: [file],
        ...(policy === 'subsystem' ? { initialDamage: [io] } : { initialNarrowed: [io] }),
        changed: damages => changed.push(damages.length),
      });
      recovered.fs.seed(recovered.path('journal.jsonl'), '{"format":1,"count":1}\n');
      await recovered.port.records(file);
      expect(policy === 'subsystem' ? recovered.port.damaged() : recovered.port.narrowed()).toEqual([io]);
      expect(changed).toEqual([]);
      await recovered.port.write(file, [{ count: 2 }] as never);
      expect(recovered.port.damaged()).toEqual([]);
      expect(recovered.port.narrowed()).toEqual([]);
    });

    for (const method of ['records', 'tail', 'lines', 'range'] as const) {
      test(`${method} preserves boot-detected structural ${policy} damage and refuses overwriting its bytes`, async () => {
        const file = defineState({
          name: 'journal',
          path: 'journal.jsonl',
          store: 'jsonl',
          format: 1,
          schema: z.strictObject({ count: z.number().int() }),
          onDamaged: policy === 'subsystem' ? 'subsystem' : { narrower: 'reads valid lines only' },
        });
        const label = 'state/demo/journal.jsonl';
        for (const [reason, bad] of [
          ['unparsable', '{ broken'],
          ['schema', '{"format":1,"count":"bad"}'],
          ['no_format', '{"count":2}'],
          ['lower_format', '{"format":0,"count":2}'],
          ['higher_format', '{"format":2,"count":2}'],
        ] as const) {
          const damage = damageOf(label, reason);
          const changed: number[] = [];
          const { port, fs, path } = memoryStore({
            files: [file],
            ...(policy === 'subsystem' ? { initialDamage: [damage] } : { initialNarrowed: [damage] }),
            changed: damages => changed.push(damages.length),
          });
          const bytes = `{"format":1,"count":1}\n${bad}\n`;
          fs.seed(path('journal.jsonl'), bytes);
          for (let look = 0; look < 3; look += 1) {
            if (method === 'lines') {
              const records = [];
              for await (const record of port.lines(file)) records.push(record);
              expect(records).toEqual([{ count: 1 }]);
            } else if (method === 'range') {
              // The good prefix alone cannot clear damage in bytes beyond the range.
              expect((await port.range(file, { offset: 0, length: 23 }))?.lines).toHaveLength(1);
            } else if (method === 'tail') {
              expect((await port.tail(file, { maxBytes: 4096 })).records).toEqual([{ count: 1 }]);
            } else {
              expect((await port.records(file)).records).toEqual([{ count: 1 }]);
            }
            expect(policy === 'subsystem' ? port.damaged() : port.narrowed()).toEqual([damage]);
            expect(changed).toEqual([]);
          }
          await expect(port.write(file, [{ count: 9 }] as never)).rejects.toBeInstanceOf(StoreDamagedError);
          await expect(port.append(file, { count: 9 })).rejects.toBeInstanceOf(StoreDamagedError);
          expect(fs.snapshot().get(path('journal.jsonl'))).toBe(bytes);
          // Only a strict whole-file check can clear structural damage after the bytes are repaired.
          fs.seed(path('journal.jsonl'), '{"format":1,"count":1}\n');
          await port.write(file, [{ count: 9 }] as never);
          expect(port.damaged()).toEqual([]);
          expect(port.narrowed()).toEqual([]);
        }
      });
    }
  }

  test('a successful collection verification preserves its existing write guard', async () => {
    const file = defineState({ name: 'journals', path: 'journals/*.jsonl', store: 'jsonl', format: 1 });
    const damage = damageOf('state/demo/journals/a.jsonl', 'io', 'disk gone');
    const { port, fs, path } = memoryStore({ files: [file], initialDamage: [damage] });
    fs.seed(path('journals/a.jsonl'), '{"format":1,"count":1}\n');
    expect((await port.records(file, 'a')).records).toEqual([{ count: 1 }]);
    expect(port.damaged()).toEqual([damage]);
    fs.seed(path('journals/a.jsonl'), '{ broken\n');
    await expect(port.write(file, [{ count: 9 }] as never, 'a')).rejects.toBeInstanceOf(StoreDamagedError);
    expect(fs.snapshot().get(path('journals/a.jsonl'))).toBe('{ broken\n');
  });

  test('a successful database collection check preserves its damage marker', () => {
    const file = defineState({ name: 'databases', path: 'databases/*.sqlite', store: 'sqlite', format: 1 });
    const damage = damageOf('state/demo/databases/a.sqlite', 'io', 'disk gone');
    const { port } = memoryStore({
      files: [file],
      initialDamage: [damage],
      sqliteFiles: {
        exists: () => false,
        ensureDirectory: () => {
          throw new Error('read-only check');
        },
        removeDatabase: () => {
          throw new Error('read-only check');
        },
        setMode: () => {
          throw new Error('read-only check');
        },
      },
    });
    expect(port.sqliteGrant(file, 'a').path).toEndWith('/databases/a.sqlite');
    expect(port.damaged()).toEqual([damage]);
  });

  test('a subsystem damage is announced once as well: the host is told when it appears, not on every look', async () => {
    const changed: number[] = [];
    const events: string[] = [];
    const { port, fs, path } = memoryStore({
      report: event => events.push(event.damage.reason),
      changed: damage => changed.push(damage.length),
    });
    fs.seed(path('counter.json'), 'nope');
    for (let look = 0; look < 3; look += 1) await port.read(counterFile);
    expect(events).toEqual(['unparsable']);
    expect(changed).toEqual([1]);
  });

  test('a damaged file with the default policy damages the subsystem', async () => {
    const { port, fs, path } = memoryStore();
    fs.seed(path('counter.json'), 'nope');
    await port.read(counterFile);
    expect(port.damaged()).toHaveLength(1);
    expect(port.narrowed()).toEqual([]);
  });

  test('a narrower file is not overwritten either while it is damaged', async () => {
    const { port, fs, path } = memoryStore();
    fs.seed(path('sign-in-rules.json'), 'garbage');
    await port.read(rulesFile);
    await expect(port.write(rulesFile, { rules: [] })).rejects.toBeInstanceOf(StoreDamagedError);
  });
});

describe('StatePort: update, collections, refusals', () => {
  test('update is one serialization chain per file: concurrent increments all land', async () => {
    const { port } = memoryStore();
    await port.write(counterFile, { count: 0 });
    await Promise.all(
      Array.from({ length: 20 }, () => port.update(counterFile, current => ({ count: (current?.count ?? 0) + 1 }))),
    );
    expect(await port.read(counterFile)).toEqual({ ok: true, value: { count: 20 } });
  });

  test('update that throws writes nothing and does not poison the chain', async () => {
    const { port } = memoryStore();
    await port.write(counterFile, { count: 1 });
    await expect(
      port.update(counterFile, () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const next = await port.update(counterFile, c => ({ count: (c?.count ?? 0) + 1 }));
    expect(next).toEqual({ ok: true, value: { count: 2 } });
  });

  test('a collection fills the * with a name, lists names sorted, and removes one', async () => {
    const { port } = memoryStore();
    await port.write(taskFile, { count: 1 }, 'b');
    await port.write(taskFile, { count: 2 }, 'a');
    expect(await port.list(taskFile)).toEqual(['a', 'b']);
    expect(await port.read(taskFile, 'a')).toEqual({ ok: true, value: { count: 2 } });
    await port.remove(taskFile, 'a');
    expect(await port.list(taskFile)).toEqual(['b']);
  });

  test('a collection needs a name, a single file takes none, and a name cannot climb out', async () => {
    const { port } = memoryStore();
    await expect(port.read(taskFile)).rejects.toBeInstanceOf(UndeclaredStateFileError);
    await expect(port.read(counterFile, 'x')).rejects.toBeInstanceOf(UndeclaredStateFileError);
    for (const bad of ['..', '../x', 'a/b', '', '.hidden']) {
      await expect(port.read(taskFile, bad)).rejects.toBeInstanceOf(UndeclaredStateFileError);
    }
  });

  test('a file the plugin did not declare is refused', async () => {
    const { port } = memoryStore();
    const stranger = defineState({ name: 'stranger', path: 'stranger.json', store: 'json', format: 1 });
    await expect(port.read(stranger)).rejects.toBeInstanceOf(UndeclaredStateFileError);
    await expect(port.write(stranger, {})).rejects.toBeInstanceOf(UndeclaredStateFileError);
    const sameNameOtherPath = defineState({ name: 'counter', path: '../escape.json', store: 'json', format: 2 });
    await expect(port.read(sameNameOtherPath)).rejects.toBeInstanceOf(UndeclaredStateFileError);
  });

  test('declaring a path that leaves the plugin folder, or two files on one path, is refused at creation', () => {
    const outside = defineState({ name: 'outside', path: '../x.json', store: 'json', format: 1 });
    expect(() => memoryStore({ files: [outside] })).toThrow(UndeclaredStateFileError);
    const one = defineState({ name: 'one', path: 'same.json', store: 'json', format: 1 });
    const two = defineState({ name: 'two', path: 'same.json', store: 'json', format: 1 });
    expect(() => memoryStore({ files: [one, two] })).toThrow(UndeclaredStateFileError);
  });

  test('every store writes under state/<id>/ with the def mode, secrets 0600', async () => {
    const roomy = defineState({ name: 'roomy', path: 'roomy.json', store: 'json', format: 1, mode: 0o640 });
    const { port, fs, path } = memoryStore({ files: [...allFiles, roomy] });
    await port.write(roomy, { a: 1 });
    await port.write(keyFile, new Uint8Array([1, 2, 3]));
    expect(fs.modeOf(path('roomy.json'))).toBe(0o640);
    expect(fs.modeOf(path('message-token.key'))).toBe(0o600);
  });
});

describe('StatePort: secret and opaque files', () => {
  test('a secret is byte for byte what was written and is never parsed', async () => {
    const { port } = memoryStore();
    const bytes = new Uint8Array([0, 255, 10, 13, 123, 125]);
    await port.write(keyFile, bytes);
    const read = await port.read(keyFile);
    expect(read.ok && [...(read.value as Uint8Array)]).toEqual([...bytes]);
  });

  test('a secret and an opaque file are not updated in place (never re-sealed)', async () => {
    const { port } = memoryStore();
    await expect(port.update(keyFile as never, () => new Uint8Array() as never)).rejects.toBeInstanceOf(TypeError);
    await expect(port.update(blobFile as never, () => new Uint8Array() as never)).rejects.toBeInstanceOf(TypeError);
  });

  test('opaque bytes with no "format" are fine, and a required one missing is damaged', async () => {
    const need = defineState({ name: 'need', path: 'need.bin', store: 'opaque', format: 1, required: true });
    const { port, fs, path } = memoryStore({ files: [need] });
    expect((await port.read(need)).ok).toBe(false);
    fs.seed(path('need.bin'), 'raw text, not json');
    expect(await port.read(need)).toMatchObject({ ok: true });
  });
});

describe('StatePort: jsonl files', () => {
  test('each appended line carries its format first and lines() hands the entries back', async () => {
    const { port, fs, path } = memoryStore();
    await port.append(logFile, { count: 1 });
    await port.append(logFile, { count: 2 });
    const text = fs.snapshot().get(path('log.jsonl')) ?? '';
    expect(
      text
        .split('\n')
        .filter(Boolean)
        .map(line => line.startsWith('{"format":1,')),
    ).toEqual([true, true]);
    const got: unknown[] = [];
    for await (const entry of port.lines(logFile)) got.push(entry);
    expect(got).toEqual([{ count: 1 }, { count: 2 }]);
  });

  test('a crash that cut the last line short is a torn tail: ignored, and the next append starts a new line', async () => {
    const { port, fs, path } = memoryStore();
    fs.seed(path('log.jsonl'), '{"format":1,"count":1}\n{"format":1,"cou');
    const got: unknown[] = [];
    for await (const entry of port.lines(logFile)) got.push(entry);
    expect(got).toEqual([{ count: 1 }]);
    await port.append(logFile, { count: 2 });
    const again: unknown[] = [];
    for await (const entry of port.lines(logFile)) again.push(entry);
    expect(again).toEqual([{ count: 1 }, { count: 2 }]);
  });

  test('AA a bad line in the middle, a lower format line or a schema failure is skipped and reading goes on (today)', async () => {
    const cases = [
      '{"format":1,"count":1}\nnot json\n{"format":1,"count":2}\n',
      '{"format":1,"count":1}\n{"format":0,"count":2}\n{"format":1,"count":2}\n',
      '{"format":1,"count":1}\n{"format":1,"count":"x"}\n{"format":1,"count":2}\n',
    ];
    for (const text of cases) {
      const { port, fs, path } = memoryStore();
      fs.seed(path('log.jsonl'), text);
      const seen: unknown[] = [];
      for await (const record of port.lines(logFile)) seen.push(record);
      expect(seen).toEqual([{ count: 1 }, { count: 2 }]);
      expect((await port.records(logFile)).unreadable).toBe(1);
      expect(port.damaged()).toEqual([]);
    }
  });

  test('AA version: one lstat, an etag that moves on append and stays put otherwise', async () => {
    const { port } = memoryStore();
    expect(await port.version(logFile)).toBeUndefined();
    await port.append(logFile, { count: 1 });
    const first = await port.version(logFile);
    expect(first?.size).toBeGreaterThan(0);
    expect(await port.version(logFile)).toEqual(first);
    await port.append(logFile, { count: 2 });
    const second = await port.version(logFile);
    expect(second?.etag).not.toBe(first?.etag);
    expect(second?.size).toBeGreaterThan(first?.size ?? 0);
  });

  describe('AA version: a stamp nobody can set back (&F4319)', () => {
    const WAY_BACK = 1_700_000_000_123_456_789n;
    /** The memory host answering the stamp a real filesystem would: a device and a nanosecond ctime. */
    async function stamped(changedAtNs: bigint | undefined, device: bigint | null = 7n) {
      const { port, fs, path } = memoryStore();
      await port.append(logFile, { count: 1 });
      const info = await fs.info(path('log.jsonl'));
      if (info === undefined) throw new Error('the journal was not written');
      fs.info = async () => ({
        ...info,
        ...(device === null ? {} : { device }),
        ...(changedAtNs === undefined ? {} : { changedAtNs }),
      });
      return { port, fs, path, info };
    }

    test('should put the device and the ctime in the etag, so a change of either is a new etag', async () => {
      const first = await (await stamped(WAY_BACK)).port.version(logFile);
      const sameCtime = await (await stamped(WAY_BACK)).port.version(logFile);
      const movedCtime = await (await stamped(WAY_BACK + 1n)).port.version(logFile);
      const movedDevice = await (await stamped(WAY_BACK, 8n)).port.version(logFile);

      expect(sameCtime?.etag).toBe(first?.etag);
      expect(movedCtime?.etag).not.toBe(first?.etag);
      expect(movedDevice?.etag).not.toBe(first?.etag);
    });

    test('should call a fine, old stamp settled', async () => {
      expect((await (await stamped(WAY_BACK)).port.version(logFile))?.settled).toBe(true);
    });

    test('should not call a whole-millisecond ctime settled: its filesystem stamps coarsely', async () => {
      expect((await (await stamped(1_700_000_000_123_000_000n)).port.version(logFile))?.settled).toBe(false);
    });

    test('should not call a ctime within a few ticks of now settled: a later write would share it', async () => {
      const now = BigInt(Date.now()) * 1_000_000n + 1n;
      expect((await (await stamped(now - 1_000_000n + 1n)).port.version(logFile))?.settled).toBe(false);
      expect((await (await stamped(now + 5_000_000_000n)).port.version(logFile))?.settled).toBe(false);
    });

    test('should not call a file settled when the host stamps no ctime or no device', async () => {
      expect((await (await stamped(undefined)).port.version(logFile))?.settled).toBe(false);
      expect((await (await stamped(WAY_BACK, null)).port.version(logFile))?.settled).toBe(false);
    });
  });

  test('AA update takes an async transform, and answering the current value itself writes nothing', async () => {
    const { port, fs, path } = memoryStore();
    await port.write(counterFile, { count: 1 });
    const before = fs.snapshot().get(path('counter.json'));
    fs.seed(path('counter.json'), `${before}`);
    let writes = 0;
    const original = fs.writeAtomic.bind(fs);
    fs.writeAtomic = async (...args: Parameters<typeof fs.writeAtomic>) => {
      writes += 1;
      await original(...args);
    };
    const declined = await port.update(counterFile, async current => {
      await Promise.resolve();
      return current as { count: number };
    });
    expect(declined).toEqual({ ok: true, value: { count: 1 } });
    expect(writes).toBe(0);
    const bumped = await port.update(counterFile, async current => ({ count: (current?.count ?? 0) + 1 }));
    expect(bumped).toEqual({ ok: true, value: { count: 2 } });
    expect(writes).toBe(1);
  });

  test('an oversized record is refused at append, so a read never meets one', async () => {
    const big = defineState({
      name: 'big',
      path: 'big.jsonl',
      store: 'jsonl',
      format: 1,
      schema: z.strictObject({ text: z.string() }),
    });
    const { port } = memoryStore({ files: [big] });
    await expect(port.append(big, { text: 'x'.repeat(1 << 20) })).rejects.toThrow('exceeds the maximum');
  });

  test('read() on a jsonl file is a programming error', async () => {
    const { port } = memoryStore();
    await expect(port.read(logFile)).rejects.toBeInstanceOf(TypeError);
  });

  test('write() replaces a jsonl file whole from its records, and appends go on after it', async () => {
    const { port, fs, path } = memoryStore();
    await port.append(logFile, { count: 1 });
    await port.append(logFile, { count: 2 });
    await port.append(logFile, { count: 3 });

    await port.write(logFile, [{ count: 9 }] as never);

    expect(fs.snapshot().get(path('log.jsonl'))).toBe('{"format":1,"count":9}\n');
    await port.append(logFile, { count: 10 });
    const got: unknown[] = [];
    for await (const entry of port.lines(logFile)) got.push(entry);
    expect(got).toEqual([{ count: 9 }, { count: 10 }]);
    await port.write(logFile, [] as never);
    expect(fs.snapshot().get(path('log.jsonl'))).toBe('');
  });

  test('write() on a jsonl file refuses what is not an array of valid, bounded records, and changes nothing', async () => {
    const big = defineState({
      name: 'big',
      path: 'big.jsonl',
      store: 'jsonl',
      format: 1,
      schema: z.strictObject({ text: z.string() }),
    });
    const { port, fs, path } = memoryStore({ files: [logFile, big] });
    await port.append(logFile, { count: 1 });

    await expect(port.write(logFile, { count: 2 } as never)).rejects.toBeInstanceOf(TypeError);
    await expect(port.write(logFile, [{ count: 'x' }] as never)).rejects.toBeInstanceOf(TypeError);
    await expect(port.write(big, [{ text: 'x'.repeat(1 << 20) }] as never)).rejects.toThrow('exceeds the maximum');

    expect(fs.snapshot().get(path('log.jsonl'))).toBe('{"format":1,"count":1}\n');
  });
});

describe('StatePort: records() and tail() check each line on its own', () => {
  const two = '{"format":1,"count":1}\n{"format":1,"count":2}\n';
  test('T 2 valid + 2 malformed lines: 2 records and unreadable 2, and the file is not damaged', async () => {
    const { port, fs, path } = memoryStore();
    fs.seed(
      path('log.jsonl'),
      `{"format":1,"count":1}\n{ not json\n{"format":1,"count":"x"}\n{"format":1,"count":2}\n`,
    );
    expect(await port.records(logFile)).toEqual({ records: [{ count: 1 }, { count: 2 }], unreadable: 2 });
    expect(port.damaged()).toEqual([]);
  });

  test('a torn last line is not counted; a missing file is no records', async () => {
    const { port, fs, path } = memoryStore();
    expect(await port.records(logFile)).toEqual({ records: [], unreadable: 0 });
    fs.seed(path('log.jsonl'), `${two}{"format":1,"cou`);
    expect(await port.records(logFile)).toEqual({ records: [{ count: 1 }, { count: 2 }], unreadable: 0 });
  });

  test('U tail reads only the end of a large file, drops the line its window cut, and checks each line', async () => {
    const { port, fs, path } = memoryStore();
    const many = Array.from({ length: 5000 }, (_, i) => `{"format":1,"count":${i}}`).join('\n');
    fs.seed(path('log.jsonl'), `${many}\n{ bad\n{"format":1,"count":5000}\n`);
    const tail = await port.tail(logFile, { maxBytes: 64 });
    expect(tail.records.at(-1)).toEqual({ count: 5000 });
    expect(tail.unreadable).toBe(1);
    expect(tail.records.length).toBeLessThan(4);
    // the whole file fits: every record, nothing dropped
    expect((await port.tail(logFile, { maxBytes: 1024 * 1024 })).records).toHaveLength(5001);
  });

  test('tail refuses a window outside 1..MAX_STATE_TAIL_BYTES, and a non-jsonl file', async () => {
    const { port } = memoryStore();
    await expect(port.tail(logFile, { maxBytes: 0 })).rejects.toThrow(TypeError);
    await expect(port.tail(logFile, { maxBytes: 2 ** 40 })).rejects.toThrow(TypeError);
    await expect(port.records(counterFile as never)).rejects.toThrow(TypeError);
  });
});

describe('SS pathOf: the absolute path of an own declared opaque or append-only record file only', () => {
  test('only a jsonl file that marked itself for an outside reader has its path named; nothing is opened or made', () => {
    const marked = defineState({
      name: 'followed',
      path: 'followed.jsonl',
      store: 'jsonl',
      format: 1,
      outsideReader: 'tail',
    });
    const json = defineState({ name: 'doc', path: 'doc.json', store: 'json', format: 1, outsideReader: 'tail' });
    const secret = defineState({ name: 'key', path: 'k.bin', store: 'secret', format: 1, outsideReader: 'tail' });
    const { port, path, fs } = memoryStore({ files: [logFile, marked, json, secret] });
    expect(port.pathOf(marked)).toBe(path('followed.jsonl'));
    expect(fs.snapshot().has(path('followed.jsonl'))).toBe(false);
    for (const other of [logFile, json, secret]) expect(() => port.pathOf(other)).toThrow(TypeError);
    // The mark is the declaration's: a copy that adds it to a file declared without it gets nothing.
    expect(() => port.pathOf({ ...logFile, outsideReader: 'tail' })).toThrow(TypeError);
  });

  test('an opaque file gets its path under the plugin’s state folder; any other store or an undeclared file throws', () => {
    const { port, path } = memoryStore();
    expect(port.pathOf(blobFile)).toBe(path('blob.bin'));
    expect(() => port.pathOf(keyFile)).toThrow(TypeError);
    expect(() => port.pathOf(counterFile)).toThrow(TypeError);
    const theirs = defineState({ name: 'sock', path: 'tmux.sock', store: 'opaque', format: 1 });
    expect(() => port.pathOf(theirs)).toThrow(UndeclaredStateFileError);
  });
});

describe('SS widened: an opaque named tree takes path-safe segments, in the plugin’s own folder only', () => {
  const turns = defineState({ name: 'ferret-files', path: 'ferrets/*', store: 'opaque', format: 1 });
  test('a named file is written and its absolute path handed out; traversal and a claimed folder are refused', async () => {
    const { port, fs, path } = memoryStore({ files: [...allFiles, turns] });
    await port.write(turns, new TextEncoder().encode('# turn 1') as never, 'F12/turns/turn-001.md');
    expect(port.pathOf(turns, 'F12/turns/turn-001.md')).toBe(path('ferrets/F12/turns/turn-001.md'));
    expect(port.pathOf(turns, 'F12/queued-7.md')).toBe(path('ferrets/F12/queued-7.md'));
    expect(fs.snapshot().has(path('ferrets/F12/turns/turn-001.md'))).toBe(true);
    for (const bad of ['F12/../../vault/key', '../x', 'F12//x', 'F12/./x', '/abs'])
      expect(() => port.pathOf(turns, bad)).toThrow(UndeclaredStateFileError);
    // segments are only for a tree: a plain opaque collection, or a tree whose folder another file claims, refuse
    const flat = defineState({ name: 'flat', path: 'flat-*.bin', store: 'opaque', format: 1 });
    const claimed = defineState({ name: 'claimed', path: 'cards/*', store: 'opaque', format: 1 });
    const { port: other } = memoryStore({
      files: [
        flat,
        claimed,
        defineState({ name: 'inside', path: 'cards/index.json', store: 'json', format: 1, schema: z.strictObject({}) }),
      ],
    });
    expect(() => other.pathOf(flat, 'a/b')).toThrow(UndeclaredStateFileError);
    expect(() => other.pathOf(claimed, 'a/b')).toThrow(UndeclaredStateFileError);
  });
});
