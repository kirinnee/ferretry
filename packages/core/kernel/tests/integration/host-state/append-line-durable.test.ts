import { expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { NodeFileOperations } from '../../../host/state/file-operations.ts';
import { withTempRoot } from './fixtures.ts';

test('a new append waits for its parent directory flush, while a later plain append needs no second flush', async () => {
  await withTempRoot(async root => {
    const target = `${root}/invented.jsonl`;
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const syncing = new Promise<void>(resolve => {
      entered = resolve;
    });
    const syncs: string[] = [];
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs.push(path);
        expect(await readFile(target, 'utf8')).toBe('{"invented":1}\n');
        entered();
        await gate;
        await super.syncDirectory(path);
      }
    })();
    const fs = createNodeHostFs({ files });
    let completed = false;
    const append = fs.appendLine(target, '{"invented":1}', 0o600).then(answer => {
      completed = true;
      return answer;
    });
    expect(await Promise.race([syncing.then(() => 'sync'), append.then(() => 'done')])).toBe('sync');
    expect(completed).toBe(false);
    release();
    expect(await append).toEqual({ offset: 0, length: 14 });
    await fs.appendLine(target, '{"invented":2}', 0o600);
    expect(syncs).toEqual([root]);
    expect(await readFile(target, 'utf8')).toBe('{"invented":1}\n{"invented":2}\n');
  });
});

test('an existing empty file is not mistaken for an O_CREAT creation', async () => {
  await withTempRoot(async root => {
    const target = `${root}/invented.jsonl`;
    await writeFile(target, '');
    let syncs = 0;
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs += 1;
        await super.syncDirectory(path);
      }
    })();
    await createNodeHostFs({ files }).appendLine(target, '{"invented":1}', 0o600);
    expect(syncs).toBe(0);
  });
});

test('a new ferret directory flushes each created level through its first existing ancestor, once', async () => {
  await withTempRoot(async root => {
    const parent = `${root}/invented-mailbox/invented-ferret`;
    const target = `${parent}/attempts.jsonl`;
    const syncs: string[] = [];
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs.push(path);
        await super.syncDirectory(path);
      }
    })();
    const fs = createNodeHostFs({ files });
    await fs.appendLine(target, '{"invented":1}', 0o600);
    expect(syncs).toEqual([parent, `${root}/invented-mailbox`, root]);
    syncs.length = 0;
    await fs.appendLine(target, '{"invented":2}', 0o600);
    expect(syncs).toEqual([]);
    await fs.appendLine(`${parent}/another.jsonl`, '{"invented":3}', 0o600);
    // A new filename in an existing directory still needs its own parent flush; no ancestor chain was created.
    expect(syncs).toEqual([parent]);
  });
});

test('concurrent creators flush the new name once and leave both whole records', async () => {
  await withTempRoot(async root => {
    const target = `${root}/invented.jsonl`;
    let syncs = 0;
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs += 1;
        await super.syncDirectory(path);
      }
    })();
    const fs = createNodeHostFs({ files });
    await Promise.all([fs.appendLine(target, '{"invented":1}', 0o600), fs.appendLine(target, '{"invented":2}', 0o600)]);
    expect(syncs).toBe(1);
    expect((await readFile(target, 'utf8')).trim().split('\n').sort()).toEqual(['{"invented":1}', '{"invented":2}']);
  });
});
