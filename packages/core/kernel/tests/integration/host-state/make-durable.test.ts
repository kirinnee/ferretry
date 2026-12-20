import { expect, test } from 'bun:test';
import { mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { NodeFileOperations } from '../../../host/state/file-operations.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { withTempRoot } from './fixtures.ts';

const log = defineState({
  name: 'invented-log',
  path: '*/attempts.jsonl',
  store: 'jsonl',
  format: 1,
  schema: z.object({ value: z.number() }),
  mode: 0o600,
  onDamaged: 'subsystem',
});

test('after a failed creation flush and daemon restart, first open flushes the existing file and full state chain', async () => {
  await withTempRoot(async home => {
    const target = `${home}/state/invented/one/attempts.jsonl`;
    const broken = new (class extends NodeFileOperations {
      override async syncDirectory(): Promise<void> {
        throw new Error('invented directory fsync failure');
      }
    })();
    await expect(createNodeHostFs({ files: broken }).appendLine(target, '{"value":1}', 0o600)).rejects.toThrow(
      'fsync failure',
    );
    expect(await readFile(target, 'utf8')).toBe('{"value":1}\n');
    const syncs: string[] = [];
    let finish!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => {
      finish = resolve;
    });
    const syncing = new Promise<void>(resolve => {
      entered = resolve;
    });
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs.push(path);
        entered();
        await gate;
        await super.syncDirectory(path);
      }
    })();
    const state = createStatePort({ home, pluginId: 'invented', files: [log], fs: createNodeHostFs({ files }) });
    let complete = false;
    const opening = state.makeDurable(log, 'one').then(() => {
      complete = true;
    });
    await syncing;
    expect(complete).toBe(false);
    finish();
    await opening;
    expect(syncs).toEqual([`${home}/state/invented/one`, `${home}/state/invented`, `${home}/state`]);
    expect(await readFile(target, 'utf8')).toBe('{"value":1}\n');
  });
});

test('making an absent member durable creates no file or directory, and an undeclared member is refused', async () => {
  await withTempRoot(async home => {
    const syncs: string[] = [];
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs.push(path);
        await super.syncDirectory(path);
      }
    })();
    const fs = createNodeHostFs({ files });
    const state = createStatePort({ home, pluginId: 'invented', files: [log], fs });
    await state.makeDurable(log, 'missing');
    expect(syncs).toEqual([]);
    expect(await fs.info(`${home}/state`)).toBeUndefined();
    await expect(state.makeDurable({ ...log, name: 'not-declared' }, 'missing')).rejects.toThrow();
  });
});

test('a failed existing-name flush rejects without changing the journal and can be retried', async () => {
  await withTempRoot(async home => {
    const parent = `${home}/state/invented/one`;
    await mkdir(parent, { recursive: true });
    const target = `${parent}/attempts.jsonl`;
    await writeFile(target, '{"value":1}\n');
    let failing = true;
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        if (failing) throw new Error('invented full disk');
        await super.syncDirectory(path);
      }
    })();
    const state = createStatePort({ home, pluginId: 'invented', files: [log], fs: createNodeHostFs({ files }) });
    await expect(state.makeDurable(log, 'one')).rejects.toThrow('full disk');
    failing = false;
    await state.makeDurable(log, 'one');
    expect(await readFile(target, 'utf8')).toBe('{"value":1}\n');
  });
});

test('an append of the same member waits behind its first-open durability step', async () => {
  await withTempRoot(async home => {
    await createStatePort({ home, pluginId: 'invented', files: [log], fs: createNodeHostFs() }).append(
      log,
      { value: 1 },
      'one',
    );
    let entered!: () => void;
    let finish!: () => void;
    const syncing = new Promise<void>(resolve => {
      entered = resolve;
    });
    const gate = new Promise<void>(resolve => {
      finish = resolve;
    });
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        entered();
        await gate;
        await super.syncDirectory(path);
      }
    })();
    const state = createStatePort({ home, pluginId: 'invented', files: [log], fs: createNodeHostFs({ files }) });
    const opening = state.makeDurable(log, 'one');
    await syncing;
    let appended = false;
    const append = state.append(log, { value: 2 }, 'one').then(() => {
      appended = true;
    });
    const target = `${home}/state/invented/one/attempts.jsonl`;
    expect(
      (await readFile(target, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line).value),
    ).toEqual([1]);
    expect(appended).toBe(false);
    finish();
    await opening;
    await append;
    expect(
      (await readFile(target, 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line).value),
    ).toEqual([1, 2]);
  });
});

test('first-open durability refuses a leaf link, an out-of-root path, and a name replaced during directory sync', async () => {
  await withTempRoot(async home => {
    const parent = `${home}/state/invented/one`;
    await mkdir(parent, { recursive: true });
    const target = `${parent}/attempts.jsonl`;
    const other = `${parent}/other.jsonl`;
    await writeFile(other, 'invented');
    await symlink(other, target);
    const fs = createNodeHostFs();
    await expect(fs.makeDurable(target, `${home}/state`)).rejects.toThrow();
    await expect(fs.makeDurable(other, `${home}/state/unrelated`)).rejects.toThrow();
    await rename(target, `${parent}/old-link`);
    await writeFile(target, '{"value":1}\n');
    let replaced = false;
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        if (!replaced) {
          replaced = true;
          await rename(target, `${parent}/old-file`);
          await writeFile(target, '{"value":2}\n');
        }
        await super.syncDirectory(path);
      }
    })();
    await expect(createNodeHostFs({ files }).makeDurable(target, `${home}/state`)).rejects.toThrow('changed');
    expect(await readFile(target, 'utf8')).toBe('{"value":2}\n');
  });
});
