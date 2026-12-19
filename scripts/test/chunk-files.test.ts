import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';

const script = resolve(import.meta.dir, 'chunk-files.ts');

const chunk = (max: string, files: string[]) => {
  const result = Bun.spawnSync([process.execPath, script, max, ...files]);
  const lines = result.stdout.toString().trim().split('\n').filter(Boolean);
  const chunks: string[][] = [];
  for (const line of lines) {
    const [index, file] = line.split(' ') as [string, string];
    (chunks[Number(index)] ??= []).push(file);
  }
  return { code: result.exitCode, chunks, stderr: result.stderr.toString() };
};

const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}/t${String(index).padStart(2, '0')}.test.ts`);

describe('chunk-files: fresh processes of at most N files, packages kept whole', () => {
  it('packs packages in path order and starts a new chunk before one would pass N', () => {
    const files = [
      ...many('./packages/plugins/aa/tests/integration', 3),
      ...many('./packages/plugins/bb/tests/integration', 2),
      ...many('./packages/plugins/cc/tests/integration', 2),
    ];
    const { code, chunks } = chunk('5', files);
    expect(code).toBe(0);
    expect(chunks.map(files => files.length)).toEqual([5, 2]);
    expect(chunks[1]?.every(file => file.includes('/cc/'))).toBe(true);
  });

  it('never splits one package, even one bigger than N', () => {
    const { chunks } = chunk('4', [
      ...many('./packages/core/kernel/tests/integration', 9),
      ...many('./packages/core/mailbox/tests/integration', 2),
    ]);
    expect(chunks.map(files => files.length)).toEqual([9, 2]);
    expect(chunks[0]?.every(file => file.includes('/kernel/'))).toBe(true);
  });

  it('splits packages/app file by file: it has no adapters for the ledger to judge', () => {
    const { chunks } = chunk('3', many('./packages/app/tests/integration', 7));
    expect(chunks.map(files => files.length)).toEqual([3, 3, 1]);
  });

  it('gives every file exactly one chunk, the same on every run', () => {
    const files = [...many('./packages/app/tests/integration', 5), ...many('./packages/cli/tests/integration', 4)];
    const first = chunk('4', files.toReversed());
    const second = chunk('4', files);
    expect(first.chunks).toEqual(second.chunks);
    expect(first.chunks.flat().toSorted()).toEqual(files.toSorted());
  });

  it('refuses a size that is not a positive whole number', () => {
    expect(chunk('0', ['a.test.ts']).code).toBe(2);
    expect(chunk('many', ['a.test.ts']).code).toBe(2);
  });
});
