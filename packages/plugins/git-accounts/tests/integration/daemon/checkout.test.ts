/**
 * The checkout-identity adapter over REAL git and the kernel's REAL spawn: a repository, a linked work tree, a folder that
 * is not a checkout, a planted `.git` file that git's own inventory does not list, and every way the answer is refused.
 * Only the refusals no real repository can produce (a malformed answer, a failing inventory) go through a thin spawn
 * wrapper that still runs real git for the first call.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { checkoutCommonDirectory } from '../../../daemon/adapters/checkout.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const PATH = process.env.PATH ?? '/usr/bin:/bin';
const gitProgram = Bun.which('git') as string;
const spawn = bunSpawn({ PATH }, () => undefined, {}, { PATH });
const trusted = async () => ({ program: gitProgram, path: PATH });
const canonical = async (path: string) => realpath(path).catch(() => undefined);

const scratch = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'ga-checkout-')));
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const git = (...args: string[]) => {
  const answer = Bun.spawnSync([gitProgram, ...args], {
    env: { PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (answer.exitCode !== 0) throw new Error(new TextDecoder().decode(answer.stderr));
};
const repository = (path: string) => {
  mkdirSync(path, { recursive: true });
  git('init', '-q', path);
  git(
    '-C',
    path,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-qm',
    'initial',
  );
};
/** Real git for the first call, whatever `answer` makes of the rest. */
const wrapped = (
  change: (args: readonly string[], real: Awaited<ReturnType<SpawnPort['run']>>) => string | number | null,
) =>
  ({
    run: async (program, args, options) => {
      const real = await spawn.run(program, args, options);
      const changed = change(args, real);
      return typeof changed === 'string' ? { ...real, stdout: changed } : { ...real, exitCode: changed };
    },
  }) satisfies Pick<SpawnPort, 'run'>;

describe('the checkout identity over real git', () => {
  const identity = checkoutCommonDirectory(spawn, trusted, canonical);

  test('a repository and its linked work tree answer the repository’s common directory', async () => {
    const root = scratch();
    const app = join(root, 'app');
    repository(app);
    const linked = join(root, 'linked');
    git('-C', app, 'worktree', 'add', '-q', '--detach', linked);
    const common = join(app, '.git');
    expect(await identity(app)).toBe(common);
    expect(await identity(linked)).toBe(common);
    // A folder inside the checkout belongs to the same repository.
    mkdirSync(join(app, 'src'));
    expect(await identity(join(app, 'src'))).toBe(common);
  });

  test('a folder that is not a checkout, and one that does not exist, answer nothing', async () => {
    const root = scratch();
    expect(await identity(root)).toBeUndefined();
    expect(await identity(join(root, 'missing'))).toBeUndefined();
  });

  test('a planted .git file that points at a real repository is not one of its checkouts', async () => {
    const root = scratch();
    const app = join(root, 'app');
    repository(app);
    const planted = join(root, 'planted');
    mkdirSync(planted);
    writeFileSync(join(planted, '.git'), `gitdir: ${join(app, '.git')}\n`);
    expect(await identity(planted)).toBeUndefined();
  });

  test('git that cannot be located answers nothing, and so does a path that cannot be made canonical', async () => {
    const root = scratch();
    const app = join(root, 'app');
    repository(app);
    const missing = checkoutCommonDirectory(
      spawn,
      async () => {
        throw new Error('no git here');
      },
      canonical,
    );
    expect(await missing(app)).toBeUndefined();
    const noCommon = checkoutCommonDirectory(spawn, trusted, async path =>
      path.endsWith('.git') ? undefined : canonical(path),
    );
    expect(await noCommon(app)).toBeUndefined();
    const noTop = checkoutCommonDirectory(spawn, trusted, async path =>
      path.endsWith('.git') ? canonical(path) : undefined,
    );
    expect(await noTop(app)).toBeUndefined();
  });

  test('a malformed answer, a failing answer and a failing inventory are each refused', async () => {
    const root = scratch();
    const app = join(root, 'app');
    repository(app);
    const identify = (port: Pick<SpawnPort, 'run'>) => checkoutCommonDirectory(port, trusted, canonical);
    // One line instead of two, then a relative path instead of an absolute one.
    expect(
      await identify(wrapped((args, real) => (args.includes('rev-parse') ? 'only-one-line' : real.stdout)))(app),
    ).toBe(undefined);
    expect(
      await identify(
        wrapped((args, real) => (args.includes('rev-parse') ? `${join(app, '.git')}\nrelative` : real.stdout)),
      )(app),
    ).toBeUndefined();
    // The identity call itself failing.
    expect(
      await identify(wrapped((args, real) => (args.includes('rev-parse') ? 128 : real.exitCode)))(app),
    ).toBeUndefined();
    // Identity answers, but git's own work tree inventory fails.
    expect(
      await identify(wrapped((args, real) => (args.includes('worktree') ? 128 : real.exitCode)))(app),
    ).toBeUndefined();
    // And an inventory that names other folders only.
    expect(
      await identify(
        wrapped((args, real) => (args.includes('worktree') ? `worktree ${root}/elsewhere\0` : real.stdout)),
      )(app),
    ).toBeUndefined();
  });
});
