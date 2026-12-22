import { afterEach, describe, expect, test } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kernelWorkingTree } from '../../daemon/lib/git-bundle.ts';
import { OLD, patchOf } from '../support/binary-patch.ts';
import { type Answer, type Invocation, scriptedKernel } from '../support/scripted-git.ts';

/**
 * What the source's working tree does with each answer git can give, over a scripted git. That real git prints these answers is
 * proved in tests/integration/daemon/working-tree.test.ts and verification-failures.test.ts; every rule here is what the move DOES
 * with them: the tree is read-only, every path is judged, and an answer it cannot trust is a refusal in words, never a path.
 */
const HEAD = 'a'.repeat(40);
const BLOB = 'b'.repeat(40);
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const folderWith = (files: Record<string, string> = { 'a.txt': 'a\n' }): string => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'relocate-scripted-')));
  folders.push(folder);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, path, '..'), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
};

const record = (mode: string, path: string): string => `${mode} blob ${BLOB}\t${path}\0`;

/** A clean repository at `top`, with the given overrides by subcommand. */
const repository =
  (top: string, overrides: Record<string, Answer | ((run: Invocation) => Answer)> = {}) =>
  (run: Invocation): Answer | undefined => {
    const key = run.args.join(' ');
    for (const [match, answer] of Object.entries(overrides))
      if (key === match || key.startsWith(`${match} `)) return typeof answer === 'function' ? answer(run) : answer;
    switch (run.args[0]) {
      case 'rev-parse':
        if (run.args.includes('--show-prefix')) return { stdout: '\n' };
        if (run.args.includes('--show-toplevel')) return { stdout: `${top}\n` };
        return { stdout: `${HEAD}\n` };
      case 'symbolic-ref':
        return { stdout: 'main\n' };
      case 'config':
        return run.args.includes('--get-regexp') ? { exitCode: 1 } : { stdout: 'git@github.com:acme/project.git\n' };
      case 'for-each-ref':
        return { stdout: '' };
      case 'rev-list':
        return run.args.includes('--not') ? { stdout: `${HEAD}\n` } : { stdout: `${HEAD}\n` };
      case 'ls-tree':
        return { stdout: record('100644', 'a.txt') };
      case 'ls-files':
        return run.args.includes('--stage') ? { stdout: `100644 ${BLOB} 0\ta.txt\0` } : { stdout: '' };
      case 'bundle':
        return { stdout: `# v2 git bundle\n${HEAD} HEAD\n\nPACK` };
      case 'diff':
        return { stdout: 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n a\n+b\n' };
      case 'var':
        return { exitCode: 1 };
      default:
        return { stdout: '' };
    }
  };

const treeOver = (folder: string, overrides: Parameters<typeof repository>[1] = {}) => {
  const kernel = scriptedKernel(repository(folder, overrides));
  return { tree: kernelWorkingTree(kernel, folder), kernel };
};
const text = (data: Uint8Array | undefined): string => new TextDecoder().decode(data);

describe('where the ferret is, and where it came from', () => {
  test('head and branch of a repository root; detached has no branch; a folder that is no work tree has no head', async () => {
    const folder = folderWith();
    expect(await treeOver(folder).tree.head()).toEqual({ head: HEAD, branch: 'main' });
    expect(await treeOver(folder, { 'symbolic-ref': { exitCode: 1 } }).tree.head()).toEqual({ head: HEAD });
    const none = treeOver(folder, {
      'rev-parse': { exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories)' },
    });
    expect(await none.tree.head()).toBeUndefined();
  });

  test('a subfolder, a different top level, a failure or an unreadable branch is a refusal in words', async () => {
    const folder = folderWith();
    const sub = treeOver(folder, { 'rev-parse --show-prefix': { stdout: 'src/\n' } });
    await expect(sub.tree.head()).rejects.toThrow('must work at the repository root');
    const other = treeOver(folder, { 'rev-parse --show-toplevel': { stdout: '/somewhere/else\n' } });
    await expect(other.tree.head()).rejects.toThrow('resolved a different working tree');
    const broken = treeOver(folder, { 'rev-parse --verify': { exitCode: 2 } });
    await expect(broken.tree.head()).rejects.toThrow('could not read this ferret’s working tree');
    const branch = treeOver(folder, { 'symbolic-ref': { exitCode: 2 } });
    await expect(branch.tree.head()).rejects.toThrow('could not read this ferret’s branch');
  });

  test('origin is read in the spelling two machines compare; none is none; a failure is a refusal', async () => {
    const folder = folderWith();
    expect(await treeOver(folder).tree.remote()).toBe('https://github.com/acme/project');
    expect(await treeOver(folder, { config: { exitCode: 1 } }).tree.remote()).toBeUndefined();
    expect(await treeOver(folder, { config: { stdout: '/local/path\n' } }).tree.remote()).toBeUndefined();
    await expect(treeOver(folder, { config: { exitCode: 2 } }).tree.remote()).rejects.toThrow('could not read');
  });

  test('a folder that cannot be fenced is refused before git is asked anything', () => {
    const kernel = scriptedKernel(() => undefined);
    const fenced = {
      ...kernel,
      roots: { root: () => ({ resolve: () => ({ ok: false, error: 'outside' }) }) } as never,
    };
    expect(() => kernelWorkingTree(fenced, '../escape')).toThrow('cannot be fenced');
    expect(kernel.runs).toEqual([]);
  });
});

describe('the unpushed commits', () => {
  test('none when every commit is on a remote; otherwise a bundle of exactly HEAD', async () => {
    const folder = folderWith();
    expect(await treeOver(folder, { 'rev-list --max-count=1': { stdout: '' } }).tree.commits(1024)).toBeUndefined();
    expect(text(await treeOver(folder).tree.commits(1024))).toContain(`${HEAD} HEAD\n`);
  });

  test('a bundle that does not name HEAD, one that fails and one that is too large are refusals', async () => {
    const folder = folderWith();
    await expect(
      treeOver(folder, { bundle: { stdout: '# v2 git bundle\nother HEAD\n' } }).tree.commits(1024),
    ).rejects.toThrow('the working tree changed during the move');
    await expect(treeOver(folder, { bundle: { exitCode: 128 } }).tree.commits(1024)).rejects.toThrow(
      'git bundle could not read',
    );
    await expect(treeOver(folder, { bundle: { stdoutTruncated: true } }).tree.commits(1024)).rejects.toThrow(
      'larger than a move can carry',
    );
  });

  test('git that answers badly, or too slowly, is a refusal that names no path', async () => {
    const folder = folderWith();
    await expect(
      treeOver(folder, { 'rev-parse --verify': { stdout: 'not-a-sha\n' } }).tree.commits(1024),
    ).rejects.toThrow('git returned an invalid commit');
    await expect(treeOver(folder, { 'rev-parse --verify': { timedOut: true } }).tree.commits(1024)).rejects.toThrow(
      'within its limits',
    );
    await expect(
      treeOver(folder, { 'rev-parse --verify': { stderrTruncated: true } }).tree.commits(1024),
    ).rejects.toThrow('within its limits');
    await expect(
      treeOver(folder, { 'rev-parse --verify': { stdoutTruncated: true } }).tree.commits(1024),
    ).rejects.toThrow('larger than a move can carry');
    await expect(treeOver(folder, { 'rev-parse --verify': { stderr: 'warning' } }).tree.commits(1024)).rejects.toThrow(
      'could not read',
    );
  });
});

describe('every reachable tree is audited before anything leaves', () => {
  const refusal = (folder: string, overrides: Parameters<typeof repository>[1]) =>
    treeOver(folder, overrides)
      .tree.commits(1024)
      .then(
        () => 'accepted',
        (error: Error) => error.message,
      );

  test('replacement history, content filters and a history over 512 commits are refused', async () => {
    const folder = folderWith();
    expect(await refusal(folder, { 'for-each-ref': { stdout: 'refs/replace/abc\n' } })).toContain(
      'replacement history',
    );
    expect(await refusal(folder, { config: { exitCode: 0, stdout: 'filter.lfs.clean=x\n' } })).toContain(
      'content filters',
    );
    expect(await refusal(folder, { config: { exitCode: 1, stderr: 'warning' } })).toContain('content filters');
    expect(
      await refusal(folder, { 'rev-list --max-count=513': { stdout: `${Array(513).fill(HEAD).join('\n')}\n` } }),
    ).toContain('too large to verify');
  });

  test('a link, a submodule, a secret-named path or a tree of over 20,000 paths is refused', async () => {
    const folder = folderWith();
    for (const text of [
      record('120000', 'link'),
      `160000 commit ${BLOB}\tsub\0`,
      record('100644', '.env'),
      'garbage\0',
    ])
      expect(await refusal(folder, { 'ls-tree': { stdout: text } })).toContain('private path, link or submodule');
    const many = Array.from({ length: 20_001 }, (_, i) => record('100644', `f${String(i)}`)).join('');
    expect(await refusal(folder, { 'ls-tree': { stdout: many } })).toContain('too many paths');
  });

  test('a tracked path that is not a plain file with one name is refused', async () => {
    const folder = folderWith({ 'a.txt': 'a\n' });
    rmSync(join(folder, 'a.txt'));
    symlinkSync('/etc/passwd', join(folder, 'a.txt'));
    expect(await refusal(folder, {})).toContain('not a plain file with one name');
    rmSync(join(folder, 'a.txt'));
    writeFileSync(join(folder, 'other'), 'x');
    linkSync(join(folder, 'other'), join(folder, 'a.txt'));
    expect(await refusal(folder, {})).toContain('not a plain file with one name');
  });

  test('a tracked path that cannot be confined to the tree is refused', async () => {
    const folder = folderWith();
    expect(await refusal(folder, { 'ls-tree': { stdout: record('100644', '../outside') } })).toContain(
      'cannot be confined',
    );
  });

  test('git that runs out of time during the audit is a refusal', async () => {
    const folder = folderWith();
    const kernel = scriptedKernel(repository(folder));
    let now = 0;
    const slow = {
      ...kernel,
      clock: { ...kernel.clock, nowMs: () => now },
      spawn: {
        ...kernel.spawn,
        runBytes: async (...args: Parameters<typeof kernel.spawn.runBytes>) => {
          const done = await kernel.spawn.runBytes(...args);
          if (args[1].includes('rev-list') && args[1].includes('--max-count=513')) now = 20_000;
          return done;
        },
      },
    };
    await expect(kernelWorkingTree(slow, folder).commits(1024)).rejects.toThrow('within its limits');
  });
});

describe('uncommitted changes', () => {
  test('none when no file is tracked; otherwise one binary diff of the tracked paths against HEAD', async () => {
    const folder = folderWith();
    expect(
      await treeOver(folder, { 'ls-tree': { stdout: '' }, 'ls-files --stage': { stdout: '' } }).tree.changes(1024),
    ).toEqual(new Uint8Array());
    const { tree, kernel } = treeOver(folder);
    expect(text(await tree.changes(4096))).toContain('+b');
    const diff = kernel.runs.find(run => run.args[0] === 'diff')?.args ?? [];
    expect(diff).toEqual(expect.arrayContaining(['--binary', '--no-ext-diff', '--no-textconv', HEAD, '--', 'a.txt']));
  });

  test('a file that became a link or a submodule during the move is refused', async () => {
    const folder = folderWith();
    for (const mode of ['new mode 120000', 'new file mode 160000', 'deleted file mode 100600'])
      await expect(
        treeOver(folder, { diff: { stdout: `diff --git a/a.txt b/a.txt\n${mode}\n` } }).tree.changes(4096),
      ).rejects.toThrow('became a link or submodule');
  });
});

describe('new files, ignored names and file reads', () => {
  test('git’s own list of untracked and ignored names, after the global rules were proved readable', async () => {
    const folder = folderWith();
    const answers = {
      'ls-files --others --ignored': { stdout: '.env\0node_modules/\0' },
      'ls-files --others --exclude-standard': { stdout: 'new.txt\0deploy.pem\0' },
    };
    const { tree, kernel } = treeOver(folder, answers);
    expect(await tree.untracked()).toEqual(['new.txt', 'deploy.pem']);
    expect(await tree.ignoredTopLevel()).toEqual(['.env', 'node_modules/']);
    expect(kernel.runs.filter(run => run.args[0] === 'config' && run.args.includes('--global'))).toHaveLength(2);
  });

  test('a global config git cannot read, or a name git cannot spell, is a refusal', async () => {
    const folder = folderWith();
    await expect(
      treeOver(folder, { 'config --global': { exitCode: 128, stderr: 'fatal: bad config' } }).tree.untracked(),
    ).rejects.toThrow('ignore rules');
    await expect(
      treeOver(folder, {
        'ls-files --others --exclude-standard': { stdout: new Uint8Array([0xff, 0]) },
      }).tree.untracked(),
    ).rejects.toThrow();
  });

  test('a plain file is sized and read; a link, a second name, a big file, a missing or fenced path is not', async () => {
    const folder = folderWith({ 'new.txt': 'a new file\n', 'big.bin': 'x'.repeat(100) });
    symlinkSync('new.txt', join(folder, 'link'));
    writeFileSync(join(folder, 'shared'), 'x');
    linkSync(join(folder, 'shared'), join(folder, 'second-name'));
    const { tree } = treeOver(folder);
    expect(await tree.size('big.bin')).toBe(100);
    expect(text(await tree.read('new.txt', 1024))).toBe('a new file\n');
    expect(await tree.read('big.bin', 10)).toBeUndefined();
    for (const path of ['link', 'second-name', 'missing', '../escape']) {
      expect(await tree.size(path)).toBeUndefined();
      expect(await tree.read(path, 1024)).toBeUndefined();
    }
  });

  test('a file that grew past its limit between the look and the read is a refusal', async () => {
    const folder = folderWith({ 'grows.txt': 'ab' });
    const kernel = scriptedKernel(repository(folder));
    const tree = kernelWorkingTree(
      {
        ...kernel,
        roots: {
          root: (name: string, scope?: { readonly subfolder?: string }) => {
            const handle = kernel.roots.root(name as never, scope as never);
            return {
              ...handle,
              lstat: async (path: string) => ({ ...(await handle.lstat(path)), size: 1 }),
            } as never;
          },
        } as never,
      },
      folder,
    );
    await expect(tree.read('grows.txt', 1)).rejects.toThrow('grew beyond');
  });
});

describe('the history is inspected for secrets before its pack may leave', () => {
  const inspected = async (overrides: Parameters<typeof repository>[1], changes?: Uint8Array) => {
    const folder = folderWith();
    const seen: string[] = [];
    await treeOver(folder, overrides).tree.inspect(path => {
      seen.push(path);
    }, changes);
    return seen;
  };

  test('every object of the history is read and handed to the check, named by its path', async () => {
    const seen = await inspected({
      'rev-list --objects': { stdout: `${HEAD}\n${BLOB} a.txt\n` },
      'cat-file -p': { stdout: 'content' },
    });
    expect(seen).toEqual(['git history', 'a.txt']);
  });

  test('a history of over 20,000 objects, or one that expands past the limit, is a refusal', async () => {
    const folder = folderWith();
    const many = Array.from({ length: 20_001 }, (_, i) => `${i.toString(16).padStart(40, '0')} f${String(i)}`).join(
      '\n',
    );
    await expect(treeOver(folder, { 'rev-list --objects': { stdout: many } }).tree.inspect(() => {})).rejects.toThrow(
      'too many objects',
    );
    await expect(
      treeOver(folder, {
        'rev-list --objects': { stdout: `${BLOB} a.txt\n` },
        'cat-file -p': { stdout: { length: 501 * 1024 * 1024 } as unknown as Uint8Array },
      }).tree.inspect(() => {}),
    ).rejects.toThrow('too large to inspect');
  });

  test('a binary patch’s decoded files are inspected too, and each stays inside the expansion budget', async () => {
    const patch = patchOf([
      ['literal', new TextEncoder().encode('new bytes')],
      ['literal', new TextEncoder().encode('old bytes')],
    ]);
    const seen: string[] = [];
    const folder = folderWith();
    await treeOver(folder, { 'rev-list --objects': { stdout: '' }, 'cat-file blob': { stdout: 'base' } }).tree.inspect(
      (path, data) => {
        seen.push(`${path}:${new TextDecoder().decode(data)}`);
      },
      patch,
    );
    expect(seen.filter(line => line.startsWith('asset.bin'))).toEqual(['asset.bin:new bytes', 'asset.bin:old bytes']);
    const kernel = scriptedKernel(
      repository(folder, { 'rev-list --objects': { stdout: '' }, 'cat-file blob': { stdout: 'base' } }),
    );
    // The move's read deadline passes as the decoded file is handed over (not while git runs): found by moving the clock one
    // reading later each time until the refusal is the scanner's own.
    const refusals = new Set<string>();
    for (let reads = 1; reads < 40; reads += 1) {
      let calls = 0;
      const expiring = { ...kernel, clock: { ...kernel.clock, nowMs: () => (calls++ < reads ? 0 : 20_000) } };
      await kernelWorkingTree(expiring, folder)
        .inspect(() => {}, patch)
        .catch((error: Error) => refusals.add(error.message));
    }
    expect(refusals).toContain('the expanded move exceeded its inspection limits');
    expect(OLD).toHaveLength(40);
  });

  test('a patch that is not a patch is a refusal', async () => {
    const folder = folderWith();
    await expect(
      treeOver(folder, { 'rev-list --objects': { stdout: '' } }).tree.inspect(
        () => {},
        new TextEncoder().encode('diff --git a/x b/x\nindex bad\nGIT binary patch\nliteral 1\nA\n\n'),
      ),
    ).rejects.toThrow('could not be inspected safely');
  });
});
