import { expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { createNodeHostFs } from '../../../host/state/host-fs.ts';
import { NodeFileOperations } from '../../../host/state/file-operations.ts';
import { withTempRoot } from './fixtures.ts';

test('an absent file still flushes existing directory levels left by an earlier failed creation, without creating anything', async () => {
  await withTempRoot(async home => {
    const root = `${home}/state`;
    const parent = `${root}/invented/one`;
    await mkdir(parent, { recursive: true });
    const syncs: string[] = [];
    const files = new (class extends NodeFileOperations {
      override async syncDirectory(path: string): Promise<void> {
        syncs.push(path);
        await super.syncDirectory(path);
      }
    })();
    const fs = createNodeHostFs({ files });
    const target = `${parent}/attempts.jsonl`;
    await fs.makeDurable(target, root);
    expect(syncs).toEqual([parent, `${root}/invented`, root]);
    expect(await fs.info(target)).toBeUndefined();
    syncs.length = 0;
    await fs.makeDurable(`${root}/invented/missing/attempts.jsonl`, root);
    expect(syncs).toEqual([`${root}/invented`, root]);
    expect(await fs.info(`${root}/invented/missing`)).toBeUndefined();
  });
});
