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

  it('splits packages/core/ferrets into units the ledger can still judge, never cutting the session unit', () => {
    const t = './packages/core/ferrets/tests/integration';
    const session = [...many(`${t}/daemon/session`, 30), ...many(`${t}/daemon`, 12)];
    const adapters = [...many(`${t}/daemon/worktrees`, 5), ...many(`${t}/daemon/moves`, 3)];
    const rest = [...many(`${t}/tail`, 2), ...many(`${t}/cli`, 2), ...many(t, 2)];
    const free = [...many(`${t}/app`, 6), ...many(`${t}/daemon/ferrets`, 6)];
    const { chunks } = chunk('20', [...session, ...adapters, ...rest, ...free]);
    const chunkOf = (file: string) => chunks.findIndex(files => files.includes(file));
    // The session unit (and the files straight under daemon/) shares one chunk: 42 files, past N.
    expect(new Set(session.map(chunkOf)).size).toBe(1);
    expect(chunks[chunkOf(session[0] as string)]).toHaveLength(42);
    // The other daemon folders, and cli + tail + root, are one unit each.
    expect(new Set(adapters.map(chunkOf)).size).toBe(1);
    expect(new Set(rest.map(chunkOf)).size).toBe(1);
    // app/ and daemon/ferrets/ cover no adapter alone, so they fill chunks file by file and may be cut anywhere.
    expect(chunks.flat()).toHaveLength(session.length + adapters.length + rest.length + free.length);
    expect(Math.max(...chunks.map(files => files.length))).toBe(42);
  });

  it('counts each daemon/ferrets/ file as 5, because each keeps a daemon in the heap: a chunk holds N/5 of them', () => {
    const { chunks } = chunk('20', many('./packages/core/ferrets/tests/integration/daemon/ferrets', 10));
    expect(chunks.map(files => files.length)).toEqual([4, 4, 2]);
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
