import { describe, expect, test } from 'bun:test';
import { CheckoutError } from '../../daemon/lib/checkout.ts';
import { auditTree } from '../../daemon/lib/tree-audit.ts';

/**
 * What the importer proves about a moved history and index BEFORE any file is written, over a scripted `git`: every answer below is
 * the NUL-separated `ls-tree` text real git prints. That real git prints exactly this for a hostile pack is proved in
 * tests/integration/daemon/hostile-trees.test.ts; here the judgement of what it prints is what is under test.
 */
const HEAD = 'a'.repeat(40);
const BLOB = 'b'.repeat(40);
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const record = (mode: string, path: string): string => `${mode} blob ${BLOB}\t${path}\0`;

interface Script {
  /** `ls-tree` text by the tree it is asked for. */
  readonly trees?: Readonly<Record<string, string>>;
  readonly revisions?: readonly string[];
  /** What each link blob holds. */
  readonly links?: Readonly<Record<string, string>>;
  readonly written?: string;
}
const scripted = (script: Script) => {
  const calls: string[][] = [];
  const git = async (args: readonly string[], stdin?: Uint8Array): Promise<Uint8Array> => {
    calls.push([...args, ...(stdin === undefined ? [] : ['<stdin>'])]);
    if (args.includes('fsck') || args[0] === 'read-tree' || args[0] === 'apply') return new Uint8Array();
    if (args[0] === 'rev-list') return bytes((script.revisions ?? [HEAD]).join('\n'));
    if (args[0] === 'ls-tree') return bytes(script.trees?.[args.at(-1) ?? ''] ?? '');
    if (args[0] === 'cat-file') return bytes(script.links?.[args.at(-1) ?? ''] ?? '');
    if (args[0] === 'write-tree') return bytes(`${script.written ?? 'w'.repeat(40)}\n`);
    throw new Error(`unscripted git ${args.join(' ')}`);
  };
  return { git, calls };
};
const refused = async (script: Script, diff?: Uint8Array): Promise<string> => {
  try {
    await auditTree(scripted(script).git, HEAD, diff);
  } catch (error) {
    expect(error).toBeInstanceOf(CheckoutError);
    return (error as Error).message;
  }
  throw new Error('the audit let a hostile tree through');
};
const tree = (...records: string[]): Script => ({ trees: { [HEAD]: records.join('') } });

describe('an ordinary tree is accepted, and nothing is read but the history and the index', () => {
  test('plain, executable and in-tree symlinked files; the index is checked, then reset', async () => {
    const { git, calls } = scripted({
      ...tree(record('100644', 'a.txt'), record('100755', 'bin/run'), record('120000', 'docs/link')),
      links: { [BLOB]: '../a.txt' },
    });
    await auditTree(git, HEAD);
    expect(calls.map(call => (call[0] === '-c' ? call[2] : call[0]))).toEqual([
      'fsck',
      'rev-list',
      'ls-tree',
      'cat-file',
      'read-tree',
      'read-tree',
    ]);
  });

  test('a patch is applied to the index only, and the tree it makes is judged too', async () => {
    const patch = bytes('diff --git a/a.txt b/a.txt\nnew file mode 100755\n');
    const { git, calls } = scripted({
      trees: { [HEAD]: record('100644', 'a.txt'), ['w'.repeat(40)]: record('100644', 'a.txt') },
    });
    await auditTree(git, HEAD, patch);
    expect(calls.some(call => call[0] === 'apply' && call.includes('--cached'))).toBe(true);
    expect(calls.some(call => call[0] === 'write-tree')).toBe(true);
  });
});

describe('a moved tree that could reach outside its folder or into git’s own is refused', () => {
  for (const [label, path] of [
    ['a path inside .git', '.git/config'],
    ['a .git in any case', '.GiT/hooks/pre-commit'],
    ['.gitmodules', '.gitmodules'],
    ['a parent component', 'a/../../escape'],
    ['an empty component', 'a//b'],
    ['a dot component', 'a/./b'],
    ['a backslash', 'a\\b'],
    ['a control character', 'a\u0001b'],
    ['a name over 1024 characters', 'x'.repeat(1025)],
  ] as const)
    test(`${label}`, async () => {
      expect(await refused(tree(record('100644', path)))).toBe(
        'the moved tree contains an unsafe path, mode or submodule',
      );
    });

  for (const [label, mode] of [
    ['a private file mode', '100600'],
    ['a submodule', '160000'],
    ['a tree where a file belongs', '040000'],
  ] as const)
    test(`${label}`, async () => {
      const text = mode === '160000' ? `160000 commit ${BLOB}\tsub\0` : record(mode, 'f');
      expect(await refused(tree(text))).toBe('the moved tree contains an unsafe path, mode or submodule');
    });

  test('a record that is not a record', async () => {
    expect(await refused(tree('garbage\0'))).toBe('the moved tree contains an unsafe path, mode or submodule');
  });

  for (const [label, target, message] of [
    ['an absolute link', '/etc/passwd', 'a moved symlink leaves its tree'],
    ['an empty link', '', 'a moved symlink leaves its tree'],
    ['a backslash link', 'a\\b', 'a moved symlink leaves its tree'],
    ['a link out of the top', '../../outside', 'a moved symlink leaves its tree'],
    ['a link into .git', '.git/config', 'a moved symlink names a protected path'],
    ['a link into .gitmodules in any case', '.GitModules', 'a moved symlink names a protected path'],
  ] as const)
    test(`${label}`, async () => {
      expect(await refused({ ...tree(record('120000', 'dir/link')), links: { [BLOB]: target } })).toBe(message);
    });

  test('a chain of links, whichever hop a `..` would hide', async () => {
    const script: Script = {
      ...tree(record('120000', 'first'), record('120000', 'dir/second')),
      links: { [BLOB]: 'dir/second/../x' },
    };
    expect(await refused(script)).toBe('chained moved symlinks cannot be audited safely');
  });

  test('a history over 512 commits, and a tree over 20,000 paths', async () => {
    expect(await refused({ revisions: Array.from({ length: 513 }, () => HEAD) })).toBe(
      'the moved history is too large to audit',
    );
    const many = Array.from({ length: 20_001 }, (_, i) => record('100644', `f${String(i)}`)).join('');
    expect(await refused({ trees: { [HEAD]: many } })).toBe('the moved tree has too many paths');
  });

  test('every commit of the history is judged, not just the tip', async () => {
    const older = 'c'.repeat(40);
    expect(
      await refused({
        revisions: [HEAD, older],
        trees: { [HEAD]: record('100644', 'fine'), [older]: record('100644', '.git/config') },
      }),
    ).toBe('the moved tree contains an unsafe path, mode or submodule');
  });

  for (const mode of ['100600', '120001', '160000'])
    test(`a patch that makes mode ${mode} is refused before it is applied`, async () => {
      const { git, calls } = scripted(tree(record('100644', 'a')));
      await expect(auditTree(git, HEAD, bytes(`diff --git a/x b/x\nnew file mode ${mode}\n`))).rejects.toThrow(
        'the moved patch contains an unsupported mode',
      );
      expect(calls.some(call => call[0] === 'apply')).toBe(false);
    });

  test('a patch that makes a hostile tree in the index is refused', async () => {
    const script: Script = {
      trees: { [HEAD]: record('100644', 'a'), ['w'.repeat(40)]: record('100644', '.git/hooks/post-checkout') },
    };
    expect(await refused(script, bytes('diff --git a/x b/x\nnew file mode 100644\n'))).toBe(
      'the moved tree contains an unsafe path, mode or submodule',
    );
  });
});
