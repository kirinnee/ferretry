import { afterAll, beforeAll, expect, test } from 'bun:test';
import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { startDaemon, type StartedDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { FerretRecordSchema } from '../../contract/ids.ts';

/**
 * `fy purge --yes` NEVER TOUCHES A FERRET'S WORK: two archived ferrets whose folders are a git repository and a git worktree
 * beside it, both with uncommitted work (a changed file, a new file, a staged change), are purged through the real CLI and the
 * real daemon; every byte of both trees, `.git` included, is the same afterwards, and `git status` says the same. The purge
 * removes the ferret's own session folder and documents (the test proves that really happened) and nothing of the owner's work.
 */
const ROOT = resolve(import.meta.dir, '../../../../..');
const AT = '2026-10-01T00:00:00.000Z';
let daemon: StartedDaemon;
let token: string;
let repo = '';
let tree = '';

async function git(cwd: string, args: string[]): Promise<string> {
  const child = Bun.spawn(['git', '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`);
  return out;
}

/** Every file under a folder as "relative path, mode, sha256" (a link as its target): byte for byte, `.git` included. */
async function fingerprint(folder: string): Promise<string> {
  const lines: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        lines.push(`${relative(folder, path)}/`);
        await walk(path);
      } else if (entry.isFile()) {
        const bytes = await readFile(path);
        lines.push(
          `${relative(folder, path)} ${((await stat(path)).mode & 0o7777).toString(8)} ${new Bun.CryptoHasher('sha256').update(bytes).digest('hex')}`,
        );
      } else lines.push(`${relative(folder, path)} (not a plain file)`);
    }
  };
  await walk(folder);
  return lines.join('\n');
}

beforeAll(async () => {
  daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, {
    version: '5.0.0',
    workOn: true,
    seed: async home => {
      const parent = join(home, 'work');
      repo = join(parent, 'repo');
      tree = join(parent, 'tree');
      await mkdir(repo, { recursive: true });
      await git(repo, ['init', '-q', '-b', 'main']);
      await writeFile(join(repo, 'a.txt'), 'first\n');
      await writeFile(join(repo, 'b.txt'), 'second\n');
      await git(repo, ['add', '.']);
      await git(repo, ['commit', '-q', '-m', 'one']);
      await git(repo, ['worktree', 'add', '-q', '-b', 'side', tree]);
      // Uncommitted work in BOTH places: a changed file, a staged change, a new file nobody added.
      await writeFile(join(repo, 'a.txt'), 'first\nunsaved edit in the repo\n');
      await writeFile(join(repo, 'notes-new.txt'), 'never added\n');
      await writeFile(join(tree, 'b.txt'), 'second\nstaged edit in the worktree\n');
      await git(tree, ['add', 'b.txt']);
      await writeFile(join(tree, 'wip.txt'), 'a new file in the worktree\n');
      for (const [id, folder] of [
        ['fern', tree],
        ['moss', repo],
      ] as const) {
        const dir = join(home, 'state', 'ferrets', id);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(
          join(dir, 'ferret.json'),
          JSON.stringify(
            FerretRecordSchema.parse({
              format: 1,
              id,
              name: id,
              role: 'lead',
              mode: 'auto',
              harness: 'claude-code',
              runner: 'tmux',
              folder,
              state: 'stopped',
              cause: { kind: 'completed' },
              createdAt: AT,
              stateAt: AT,
            }),
          ),
          { mode: 0o600 },
        );
        await writeFile(join(dir, 'waiting.json'), JSON.stringify({ format: 1, finishedAt: AT }), { mode: 0o600 });
        const session = join(home, 'state', 'ferrets', 'sessions', id, 'turns');
        await mkdir(session, { recursive: true, mode: 0o700 });
        await writeFile(join(session, 'turn-001.md'), 'Invented words.', { mode: 0o600 });
      }
    },
  });
  token = await daemon.adminToken();
}, 120_000);

afterAll(async () => await daemon?.stop());

async function cli(args: string[]) {
  const child = Bun.spawn([process.execPath, join(ROOT, 'packages/cli/bin/fy.ts'), ...args], {
    cwd: ROOT,
    env: { ...process.env, FY_HOME: daemon.home, FY_URL: daemon.url, FY_TOKEN: token },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out: out.trim(), err: err.trim() };
}

test('the fingerprint sees a single changed byte (the control: a proof that cannot turn red proves nothing)', async () => {
  const copy = join(daemon.home, 'control-copy');
  await cp(tree, copy, { recursive: true });
  const before = await fingerprint(copy);
  expect(before).toBe(await fingerprint(copy));
  await writeFile(join(copy, 'wip.txt'), 'a new file in the worktree!\n');
  expect(await fingerprint(copy)).not.toBe(before);
});

test('fy purge --yes deletes the archived ferrets and leaves the repository and the worktree with their unsaved work, byte for byte', async () => {
  const before = { repo: await fingerprint(repo), tree: await fingerprint(tree) };
  const statusBefore = {
    repo: await git(repo, ['status', '--porcelain']),
    tree: await git(tree, ['status', '--porcelain']),
  };
  expect(statusBefore.repo).toContain('a.txt');
  expect(statusBefore.tree).toContain('wip.txt');
  // The retention job archives them on its own tick: wait until the dry run lists both.
  let dry = { code: 0, out: '', err: '' };
  for (let attempt = 0; attempt < 24; attempt += 1) {
    dry = await cli(['purge', '--kind', 'ferret']);
    if (/fern/.test(dry.out) && /moss/.test(dry.out)) break;
    await Bun.sleep(8_000);
  }
  expect(dry.out).toContain('Would delete 2 archived ferret items');
  const real = await cli(['purge', '--kind', 'ferret', '--yes', '--json']);
  expect(real.code).toBe(0);
  expect(JSON.parse(real.out)).toEqual({ kinds: [{ kind: 'ferret', deleted: 2, gone: 0, skipped: [], more: false }] });
  // The purge really ran: the ferrets' own session folders are gone.
  const sessions = await readdir(join(daemon.home, 'state', 'ferrets', 'sessions')).catch(() => []);
  expect(sessions.filter(name => name === 'fern' || name === 'moss')).toEqual([]);
  // And nothing of the owner's work moved: every byte, and what git says about it.
  expect(await fingerprint(repo)).toBe(before.repo);
  expect(await fingerprint(tree)).toBe(before.tree);
  expect(await git(repo, ['status', '--porcelain'])).toBe(statusBefore.repo);
  expect(await git(tree, ['status', '--porcelain'])).toBe(statusBefore.tree);
}, 240_000);
