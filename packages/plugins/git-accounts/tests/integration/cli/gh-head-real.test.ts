/**
 * `fy gh pr create` names the ferret's branch from the repository's `.git/HEAD`, read from REAL files: a linked work tree that real
 * git made (its `.git` is a file) names its own branch, never the main checkout's; and a `.git` or `HEAD` a ferret made into a FIFO
 * never blocks the verb. The pure cases are tests/unit/gh-shim.test.ts; how FAST the verb answers a FIFO is the perf tier's
 * (tests/perf/cli/gh-head-fifo.test.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ghVerbs } from '../../../cli/gh.ts';
import { ghCli as cli, ghInvocation as typed } from '../../support/gh-cli-rig.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});
const scratch = (): string => {
  const path = mkdtempSync(join(tmpdir(), 'fy-b10-head-'));
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};

describe('gh pr create names the ferret’s branch (the daemon runs in an empty folder and cannot see it)', () => {
  const create = ['--', 'pr', 'create', '--title', 't', '--body', 'b'];
  const bodyOf = (run: ReturnType<typeof cli>) => (run.calls[0] as { body: { argv: string[] } }).body.argv;

  test('a linked WORKTREE (its .git is a file) names the worktree’s own branch, never the main checkout’s', async () => {
    const root = scratch();
    const git = (cwd: string, ...args: string[]) => {
      const run = Bun.spawnSync(['git', ...args], {
        cwd,
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: root,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_SYSTEM: '/dev/null',
        },
      });
      expect(run.exitCode).toBe(0);
    };
    const main = join(root, 'main');
    mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    git(main, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '--allow-empty', '-m', 'one');
    const tree = join(root, 'tree');
    git(main, 'worktree', 'add', '-q', '-b', 'feat/mine', tree);
    mkdirSync(join(tree, 'src', 'deep'), { recursive: true });
    expect(statSync(join(tree, '.git')).isFile()).toBe(true);
    const files = {
      exists: async (path: string) => existsSync(path),
      texts: (path: string): string => {
        try {
          return readFileSync(path, 'utf8');
        } catch {
          return '';
        }
      },
    };
    const make = (cwd: string) => {
      const run = cli({ exitCode: 0, stdout: '', stderr: '' }, { env: { PWD: cwd } });
      const context = {
        client: {
          call: async (_route: string, request?: { body?: unknown }) => {
            run.calls.push({ route: _route, body: request?.body });
            return { exitCode: 0, stdout: '', stderr: '' };
          },
        },
        io: { out: () => undefined, err: () => undefined, isTty: false },
        env: { PWD: cwd },
        exists: files.exists,
        readText: async (path: string) => {
          if (!existsSync(path)) throw new Error('ENOENT');
          return files.texts(path);
        },
      };
      return { run, verbs: ghVerbs(context as never) };
    };
    for (const [cwd, branch] of [
      [tree, 'feat/mine'],
      [join(tree, 'src', 'deep'), 'feat/mine'],
      [main, 'main'],
    ] as const) {
      const made = make(cwd);
      await made.verbs.gh(typed(create));
      expect(bodyOf(made.run).slice(-2)).toEqual(['--head', branch]);
    }
  });
});

/** A real FIFO named like the git file it stands in for: reading one blocks until a writer opens it, so nothing may. */
describe('gh pr create never blocks on a .git file a ferret made into a FIFO (L52)', () => {
  const create = ['--', 'pr', 'create', '--title', 't', '--body', 'b'];
  const PLAIN = ['pr', 'create', '--title', 't', '--body', 'b'];

  /** The real reads (`Bun.file`, the disk), as `fy` gives a verb, so only the verb's own caution can keep it from hanging. */
  function realCli(cwd: string) {
    const bodies: unknown[] = [];
    const context = {
      client: {
        call: async (_route: string, request?: { body?: unknown }) => {
          bodies.push(request?.body);
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
      io: { out: () => undefined, err: () => undefined, isTty: false },
      env: { PWD: cwd },
      exists: async (path: string) => existsSync(path),
      readText: async (path: string) => await Bun.file(path).text(),
    };
    return { verbs: ghVerbs(context as never), bodies };
  }
  const fifo = (path: string) => expect(Bun.spawnSync(['mkfifo', path]).exitCode).toBe(0);
  /** Opens the write end of a FIFO and closes it, so a reader that DID block ends (a failing run must not leak). */
  const release = (path: string) => closeSync(openSync(path, constants.O_RDWR));

  // (The 100 ms bound is the perf tier's: tests/perf/cli/gh-head-fifo.test.ts.)
  test('a .git/HEAD FIFO returns the argv unchanged, and the verb is not left waiting on it', async () => {
    const root = scratch();
    mkdirSync(join(root, '.git'));
    const head = join(root, '.git', 'HEAD');
    fifo(head);
    const { verbs, bodies } = realCli(root);
    const code = await Promise.race([
      verbs.gh(typed(create)),
      new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 2_000)),
    ]);
    release(head);
    expect(code).toBe(0);
    expect(bodies).toEqual([{ argv: PLAIN, cwd: root }]);
  });

  test('a worktree .git pointer that is a FIFO, or whose HEAD is one, adds nothing and never blocks', async () => {
    const root = scratch();
    // `.git` itself a FIFO (it would be read for its `gitdir:` line).
    const pointerFifo = join(root, 'a');
    mkdirSync(pointerFifo);
    fifo(join(pointerFifo, '.git'));
    // `.git` a real pointer, whose target's HEAD is a FIFO.
    const linked = join(root, 'b');
    const gitdir = join(root, 'b-gitdir');
    mkdirSync(linked);
    mkdirSync(gitdir);
    writeFileSync(join(linked, '.git'), `gitdir: ${gitdir}\n`);
    fifo(join(gitdir, 'HEAD'));
    for (const cwd of [pointerFifo, linked]) {
      const { verbs, bodies } = realCli(cwd);
      const code = await Promise.race([
        verbs.gh(typed(create)),
        new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 2_000)),
      ]);
      if (code === 'hung') {
        release(join(pointerFifo, '.git'));
        release(join(gitdir, 'HEAD'));
      }
      expect(code).toBe(0);
      expect(bodies).toEqual([{ argv: PLAIN, cwd }]);
    }
  });

  test('a regular HEAD, and a symlink to one, still name the branch; a symlink to a FIFO does not', async () => {
    const root = scratch();
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/feat/real\n');
    const direct = realCli(root);
    await direct.verbs.gh(typed(create));
    expect(direct.bodies).toEqual([{ argv: [...PLAIN, '--head', 'feat/real'], cwd: root }]);

    const linked = join(root, 'link');
    mkdirSync(join(linked, '.git'), { recursive: true });
    symlinkSync(join(root, '.git', 'HEAD'), join(linked, '.git', 'HEAD'));
    const viaLink = realCli(linked);
    await viaLink.verbs.gh(typed(create));
    expect(viaLink.bodies).toEqual([{ argv: [...PLAIN, '--head', 'feat/real'], cwd: linked }]);

    const trap = join(root, 'trap');
    mkdirSync(join(trap, '.git'), { recursive: true });
    const target = join(root, 'the-fifo');
    fifo(target);
    symlinkSync(target, join(trap, '.git', 'HEAD'));
    const viaFifo = realCli(trap);
    const code = await Promise.race([
      viaFifo.verbs.gh(typed(create)),
      new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 2_000)),
    ]);
    release(target);
    expect(code).toBe(0);
    expect(viaFifo.bodies).toEqual([{ argv: PLAIN, cwd: trap }]);
  });
});
