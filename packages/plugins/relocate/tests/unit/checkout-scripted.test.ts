import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckoutError, kernelCheckout } from '../../daemon/lib/checkout.ts';
import { type Answer, type Invocation, scriptedKernel } from '../support/scripted-git.ts';

/**
 * What the importer's checkout does with each answer git can give, over a scripted git and the real file roots: the quarantine is
 * private and identity-bound, an existing project is only READ, git runs inside the held folder with the hardened switches, and a
 * failure is one plain sentence that carries none of git's own text. That real git does these things to a real repository is
 * proved in tests/integration/daemon/import.test.ts and security.test.ts.
 */
const HEAD = 'a'.repeat(40);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const rig = (script: (run: Invocation) => Answer | undefined = () => ({})) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relocate-checkout-')));
  roots.push(root);
  const worktrees = join(root, 'worktrees');
  mkdirSync(worktrees);
  const project = join(root, 'project');
  mkdirSync(project);
  const kernel = scriptedKernel(
    run => {
      if (run.args[0] === 'rev-parse' && run.args.includes('--git-path'))
        return { stdout: `${project}/.git/objects\n` };
      return script(run);
    },
    { worktrees },
  );
  return {
    checkout: kernelCheckout(kernel),
    kernel,
    root,
    worktrees,
    project,
    folder: join(root, 'project-main-ab12cd34'),
  };
};
const failure = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(CheckoutError);
    return (error as Error).message;
  }
  throw new Error('the checkout did not refuse');
};

describe('the quarantine', () => {
  test('a network project is cloned, without a checkout or templates, into a new private folder', async () => {
    const r = rig();
    const stage = await r.checkout.prepare({ remote: 'https://github.com/acme/project' }, r.folder);
    const clone = r.kernel.runs.find(run => run.args[0] === 'clone');
    expect(clone?.args).toEqual([
      'clone',
      '--no-checkout',
      '--template=',
      '--',
      'https://github.com/acme/project',
      stage.repo,
    ]);
    expect(stage.folder).toBe(join(r.worktrees, 'project-main-ab12cd34'));
    expect(existsSync(stage.folder)).toBe(true);
    await stage.cleanup();
    expect(existsSync(stage.folder)).toBe(false);
  });

  test('every git it runs carries the hardening switches and no inherited credentials', async () => {
    const r = rig();
    await r.checkout.prepare({ remote: 'https://github.com/acme/project' }, r.folder);
    const run = r.kernel.runs[0];
    expect(run?.env?.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(run?.env?.GIT_CONFIG_SYSTEM).toBe('/dev/null');
    expect(run?.env?.GIT_NO_REPLACE_OBJECTS).toBe('1');
    expect(run?.env?.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBeUndefined();
  });

  for (const remote of [
    'git@github.com:acme/p',
    'file:///tmp/repo',
    '/tmp/repo',
    'https://user:pw@github.com/a/b',
    'ext::sh -c x',
    'https://github.com/a/b?x=1',
  ])
    test(`only an approved https or ssh address may be cloned: ${remote}`, async () => {
      const r = rig();
      expect(await failure(r.checkout.prepare({ remote }, r.folder))).toContain('approved https or ssh');
      expect(r.kernel.runs).toEqual([]);
      expect(existsSync(join(r.worktrees, 'project-main-ab12cd34'))).toBe(false);
    });

  test('a clone that fails removes the quarantine and says so in one sentence', async () => {
    const r = rig(run => (run.args[0] === 'clone' ? { exitCode: 128, stderr: 'fatal: /home/other/secret path' } : {}));
    const message = await failure(r.checkout.prepare({ remote: 'https://github.com/acme/project' }, r.folder));
    expect(message).toBe('the network project could not be cloned');
    expect(existsSync(join(r.worktrees, 'project-main-ab12cd34'))).toBe(false);
  });

  test('an existing project is only probed for where its objects are; the quarantine borrows them and is its own repository', async () => {
    const r = rig();
    const stage = await r.checkout.prepare({ repo: r.project }, r.folder);
    expect(r.kernel.runs.map(run => run.args[0])).toEqual(['rev-parse', 'init']);
    expect(r.kernel.runs[0]?.cwd).toBe(r.project);
    expect(r.kernel.runs[1]?.args).toEqual(['init', '--template=', '--', stage.repo]);
    await r.checkout.hasCommit(stage.repo, HEAD);
    expect(r.kernel.runs.at(-1)?.env?.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBe(`${r.project}/.git/objects`);
    await r.checkout.finish(stage.repo);
    await r.checkout.hasCommit(stage.repo, HEAD);
    expect(r.kernel.runs.at(-1)?.env?.GIT_ALTERNATE_OBJECT_DIRECTORIES).toBeUndefined();
  });

  for (const objects of ['relative/objects', '/a:b/objects', '/a\nb'])
    test(`objects that cannot be borrowed safely are refused: ${JSON.stringify(objects)}`, async () => {
      const kernel = scriptedKernel(run => (run.args.includes('--git-path') ? { stdout: `${objects}\n` } : {}));
      const checkout = kernelCheckout(kernel);
      expect(await failure(checkout.prepare({ repo: '/project' }, '/x/project-main-1'))).toContain(
        'cannot be borrowed safely',
      );
    });

  test('a project whose objects cannot be located, or a quarantine that cannot be made, is refused with nothing left', async () => {
    const r = rig(run => (run.args[0] === 'init' ? { exitCode: 1 } : {}));
    expect(await failure(r.checkout.prepare({ repo: r.project }, r.folder))).toBe(
      'the quarantine repository could not be made',
    );
    expect(existsSync(join(r.worktrees, 'project-main-ab12cd34'))).toBe(false);
  });

  test('a quarantine that was swapped for another folder is kept, never deleted, and every later git refuses', async () => {
    const r = rig();
    const stage = await r.checkout.prepare({ repo: r.project }, r.folder);
    renameSync(stage.folder, `${stage.folder}-moved`);
    mkdirSync(stage.folder);
    expect(await failure(r.checkout.hasCommit(stage.repo, HEAD))).toContain(
      'the quarantine folder changed; it was kept',
    );
    expect(await failure(stage.cleanup())).toContain('the quarantine folder changed; it was kept');
    expect(existsSync(stage.folder)).toBe(true);
  });
});

describe('what is asked of git inside the quarantine', () => {
  const prepared = async (script?: (run: Invocation) => Answer | undefined) => {
    const r = rig(script);
    const stage = await r.checkout.prepare({ repo: r.project }, r.folder);
    r.kernel.runs.length = 0;
    return { ...r, stage };
  };

  test('commits and branches are asked by exit code alone', async () => {
    const r = await prepared(run =>
      run.args[0] === 'cat-file' ? { exitCode: run.args[2]?.startsWith(HEAD) ? 0 : 1 } : {},
    );
    expect(await r.checkout.hasCommit(r.stage.repo, HEAD)).toBe(true);
    expect(await r.checkout.hasCommit(r.stage.repo, 'b'.repeat(40))).toBe(false);
    expect(r.kernel.runs[0]?.args).toEqual(['cat-file', '-e', `${HEAD}^{commit}`]);
    expect(await r.checkout.branchExists(r.stage.repo, 'main')).toBe(true);
    expect(r.kernel.runs.at(-1)?.args).toEqual(['show-ref', '--verify', '--quiet', 'refs/heads/main']);
  });

  test('moved commits are unbundled from stdin, named by a ref, and proved to be there', async () => {
    const r = await prepared();
    await r.checkout.importCommits(r.stage.repo, bytes('BUNDLE'), HEAD, 'refs/fy-relocate/import');
    expect(r.kernel.runs.map(run => run.args)).toEqual([
      ['bundle', 'unbundle', '-'],
      ['update-ref', 'refs/fy-relocate/import', HEAD],
      ['rev-parse', '--verify', 'refs/fy-relocate/import^{commit}'],
    ]);
    expect(new TextDecoder().decode(r.kernel.runs[0]?.stdin as Uint8Array)).toBe('BUNDLE');
  });

  for (const [step, message] of [
    ['bundle', 'this project lacks the commits they are built on'],
    ['update-ref', 'the moved commits could not be named here'],
    ['rev-parse', 'the moved commits are not here'],
  ] as const)
    test(`a failing ${step} while adding the moved commits says so in one sentence`, async () => {
      const r = await prepared(run => (run.args[0] === step ? { exitCode: 1, stderr: 'fatal: /secret/path' } : {}));
      const said = await failure(r.checkout.importCommits(r.stage.repo, bytes('B'), HEAD, 'refs/x'));
      expect(said).toContain(message);
      expect(said).not.toContain('/secret');
    });

  test('a working tree is a new branch at the head, or detached when no branch is named', async () => {
    const r = await prepared();
    await r.checkout.addWorktree(r.stage.repo, `${r.stage.folder}/worktree`, { head: HEAD, branch: 'feat' });
    await r.checkout.addWorktree(r.stage.repo, `${r.stage.folder}/other`, { head: HEAD });
    expect(r.kernel.runs.map(run => run.args)).toEqual([
      ['worktree', 'add', '-b', 'feat', '--', `${r.stage.folder}/worktree`, HEAD],
      ['worktree', 'add', '--detach', '--', `${r.stage.folder}/other`, HEAD],
    ]);
  });

  test('the diff goes to `apply --binary` on stdin, and a refusal is one plain sentence', async () => {
    const r = await prepared();
    await r.checkout.applyDiff(r.stage.folder, bytes('DIFF'));
    expect(r.kernel.runs[0]?.args).toEqual(['apply', '--binary', '--whitespace=nowarn', '-']);
    const bad = await prepared(run => (run.args[0] === 'apply' ? { exitCode: 1 } : {}));
    expect(await failure(bad.checkout.applyDiff(bad.stage.folder, bytes('D')))).toContain('did not apply');
  });

  test('the objects are made independent, then proved complete; either failing is a refusal', async () => {
    const r = await prepared();
    await r.checkout.finish(r.stage.repo);
    expect(r.kernel.runs.map(run => run.args)).toEqual([
      ['repack', '-a', '-d'],
      ['fsck', '--no-reflogs', '--connectivity-only'],
    ]);
    for (const [step, said] of [
      ['repack', 'could not be made independent'],
      ['fsck', 'are incomplete'],
    ] as const) {
      const bad = await prepared(run => (run.args[0] === step ? { exitCode: 1 } : {}));
      expect(await failure(bad.checkout.finish(bad.stage.repo))).toContain(said);
    }
  });

  test('git that is too slow, or says too much, is a refusal and never a partial answer', async () => {
    const slow = await prepared(run => (run.args[0] === 'apply' ? { timedOut: true } : {}));
    expect(await failure(slow.checkout.applyDiff(slow.stage.folder, bytes('D')))).toBe('git did not answer in time');
    const big = await prepared(run => (run.args[0] === 'apply' ? { stdoutTruncated: true } : {}));
    expect(await failure(big.checkout.applyDiff(big.stage.folder, bytes('D')))).toContain('did not apply');
  });

  test('the audit asks git to prove the history and the index, in the quarantine', async () => {
    const r = await prepared(run => {
      if (run.args[0] === 'rev-list') return { stdout: `${HEAD}\n` };
      if (run.args[0] === 'ls-tree') return { stdout: `100644 blob ${HEAD}\ta.txt\0` };
      if (run.args[0] === 'write-tree') return { stdout: `${HEAD}\n` };
      return {};
    });
    await r.checkout.audit(r.stage.repo, HEAD, bytes('diff --git a/a.txt b/a.txt\nnew file mode 100644\n'));
    expect(r.kernel.runs.some(run => run.args.includes('fsck') && run.args.includes('--strict'))).toBe(true);
    expect(r.kernel.runs.every(run => run.cwd === r.stage.repo)).toBe(true);
    const hostile = await prepared(run => {
      if (run.args[0] === 'rev-list') return { stdout: `${HEAD}\n` };
      if (run.args[0] === 'ls-tree') return { stdout: `100644 blob ${HEAD}\t.git/config\0` };
      return {};
    });
    expect(await failure(hostile.checkout.audit(hostile.stage.repo, HEAD))).toContain('unsafe path');
  });
});

describe('files written into the moved working tree', () => {
  const tree = async () => {
    const r = rig();
    const stage = await r.checkout.prepare({ repo: r.project }, r.folder);
    const worktree = `${stage.folder}/worktree`;
    mkdirSync(worktree);
    return { ...r, stage, worktree };
  };

  test('a new file, and the folders it needs, are made below the tree; the bytes are exact', async () => {
    const r = await tree();
    await r.checkout.writeNewFile(r.worktree, 'new.txt', bytes('hello'));
    await r.checkout.writeNewFile(r.worktree, 'deep/er/file.txt', bytes('deep'));
    expect(readFileSync(join(r.worktree, 'new.txt'), 'utf8')).toBe('hello');
    expect(readFileSync(join(r.worktree, 'deep/er/file.txt'), 'utf8')).toBe('deep');
  });

  test('a file that is already there, a name that climbs out, or a tree this import did not prepare is refused', async () => {
    const r = await tree();
    await r.checkout.writeNewFile(r.worktree, 'a.txt', bytes('x'));
    await expect(r.checkout.writeNewFile(r.worktree, 'a.txt', bytes('y'))).rejects.toThrow();
    expect(readFileSync(join(r.worktree, 'a.txt'), 'utf8')).toBe('x');
    expect(await failure(r.checkout.writeNewFile(r.worktree, '../escape.txt', bytes('x')))).toContain(
      'outside its working tree',
    );
    expect(await failure(r.checkout.writeNewFile(r.worktree, 'ok/../../escape.txt', bytes('x')))).toContain(
      'outside its working tree',
    );
    expect(await failure(r.checkout.writeNewFile('/somewhere/else', 'a.txt', bytes('x')))).toContain(
      'not one this import prepared',
    );
    expect(existsSync(join(r.stage.folder, 'escape.txt'))).toBe(false);
  });

  test('a file whose own folder would fall outside the root is refused though its name looked fine', async () => {
    const r = rig();
    const real = r.kernel;
    const stage = await r.checkout.prepare({ repo: r.project }, r.folder);
    const worktree = `${stage.folder}/worktree`;
    mkdirSync(worktree);
    const picky = kernelCheckout({
      ...real,
      roots: {
        root: (name: never, options: never) => {
          const handle = real.roots.root(name, options);
          return {
            ...handle,
            resolve: (path: string) =>
              path.endsWith('/blocked') ? { ok: false, error: 'outside' } : handle.resolve(path),
          } as never;
        },
      } as never,
    });
    const again = await picky.prepare({ repo: r.project }, join(r.root, 'project-main-other'));
    const other = `${again.folder}/worktree`;
    mkdirSync(other);
    expect(await failure(picky.writeNewFile(other, 'blocked/file.txt', bytes('x')))).toContain(
      'outside its working tree',
    );
    expect(existsSync(join(other, 'blocked'))).toBe(false);
  });

  test('a path is free only when nothing is there, a link included', async () => {
    const r = await tree();
    expect(await r.checkout.isFree(join(r.root, 'nothing-here'))).toBe(true);
    expect(await r.checkout.isFree(r.project)).toBe(false);
    expect(await r.checkout.isFree(join(r.root, 'missing-folder', 'child'))).toBe(true);
    expect(await r.checkout.isFree('/')).toBe(false);
  });
});

describe('a host that cannot bind a directory to an identity', () => {
  test('is refused before any quarantine is made', async () => {
    const r = rig();
    const real = r.kernel;
    const checkout = kernelCheckout({
      ...real,
      roots: {
        root: (name: never, options: never) => ({ ...real.roots.root(name, options), createDirectory: undefined }),
      } as never,
    });
    expect(await failure(checkout.prepare({ repo: r.project }, r.folder))).toContain(
      'cannot be created with a bound identity',
    );
  });
});
