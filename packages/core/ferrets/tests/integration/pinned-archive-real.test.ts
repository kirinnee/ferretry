import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, type HostFs } from '../../../kernel/host/index.ts';
import { rootsPortFor } from '../../../kernel/host/roots.ts';
import { installPinnedArchive } from '../../contract/index.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const MEMBER = 'pkg/bin/tool';
const hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** The real system `tar`, the way the production spawn port runs it: bytes in on stdin, bytes out. */
async function runBytes(program: string, args: readonly string[], options?: { stdin?: Uint8Array | string }) {
  const child = Bun.spawn([program, ...args], {
    stdin: (options?.stdin ?? new Uint8Array()) as Uint8Array,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).arrayBuffer(),
    child.exited,
  ]);
  return {
    exitCode,
    signal: null,
    stdout: new Uint8Array(stdout),
    stderr: new Uint8Array(stderr),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

/** A tar.gz built by the real `tar` from the files `plant` puts under `pkg/`. */
async function archiveOf(plant: (root: string) => Promise<void>): Promise<Uint8Array> {
  const parent = await mkdtemp(join(tmpdir(), 'fy-archive-'));
  parents.push(parent);
  await mkdir(join(parent, 'pkg/bin'), { recursive: true });
  await plant(parent);
  const made = await runBytes('tar', ['-czf', '-', '-C', parent, 'pkg']);
  expect(made.exitCode).toBe(0);
  return made.stdout;
}

async function world(archive: Uint8Array, wrap: (fs: HostFs) => HostFs = fs => fs) {
  const parent = await mkdtemp(join(tmpdir(), 'fy-pinned-'));
  parents.push(parent);
  const home = join(parent, 'home');
  await mkdir(join(home, 'state'), { recursive: true, mode: 0o700 });
  const roots = rootsPortFor(
    wrap(nodeFs(() => crypto.randomUUID())),
    { home, plugin: 'tool', worktrees: `${home}-w` },
    ['downloads'],
    () => undefined,
  );
  const destination = roots.root('downloads').resolve('tool/1.0/bin/tool');
  if (!destination.ok) throw new Error('unplaceable');
  const path = destination.value;
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, 'the existing install', { mode: 0o700 });
  const kernel = {
    fetch: { request: async () => new Response(archive as unknown as BodyInit) },
    roots,
    spawn: { runBytes },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  const options = async () => ({
    label: 'Tool',
    pin: { url: 'https://releases.example.test/tool.tar.gz', bytes: archive.byteLength, sha256: await hex(archive) },
    member: MEMBER,
    destination: path as FencedPath,
  });
  return { kernel, path, options };
}

const UNPACKED = 'could not be unpacked';

describe('the pinned-archive install against real tar and the production downloads root', () => {
  test('a regular file at the exact member path is published as the program (0700)', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const w = await world(archive);
    expect(await installPinnedArchive(w.kernel, await w.options())).toEqual({ installed: true });
    expect(await readFile(w.path, 'utf8')).toBe('real program');
  });

  test('a member that is a DIRECTORY (hash-matched) is refused: its child file is never published over the install', async () => {
    const archive = await archiveOf(async root => {
      await mkdir(join(root, MEMBER), { recursive: true });
      await writeFile(join(root, MEMBER, 'document.txt'), 'a document, not a program');
    });
    const w = await world(archive);
    const done = await installPinnedArchive(w.kernel, await w.options());
    expect(done).toEqual({ installed: false, sentence: expect.stringContaining(UNPACKED) });
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
  });

  test('a member that is a symlink, or a member the archive does not hold, is refused and the install stays', async () => {
    const link = await archiveOf(async root => void (await symlink('/etc/hostname', join(root, MEMBER))));
    const linked = await world(link);
    expect((await installPinnedArchive(linked.kernel, await linked.options())).installed).toBe(false);
    expect(await readFile(linked.path, 'utf8')).toBe('the existing install');
    const empty = await archiveOf(async root => void (await writeFile(join(root, 'pkg/bin/other'), 'x')));
    const absent = await world(empty);
    expect((await installPinnedArchive(absent.kernel, await absent.options())).installed).toBe(false);
    expect(await readFile(absent.path, 'utf8')).toBe('the existing install');
  });

  test('a directory sync that fails AFTER the rename reports the install that happened, not a failure over a replaced file', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    let target = '';
    const eio = Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    type Folder = Awaited<ReturnType<HostFs['openDirectory']>>;
    const failing = (folder: Folder): Folder => ({
      ...folder,
      openChild: async (...args) => {
        const child = await folder.openChild(...args);
        return { ...child, folder: failing(child.folder) };
      },
      sync: async () => {
        // The folder sync that follows the rename: the destination already holds the new bytes.
        if ((await readFile(target, 'utf8').catch(() => '')) === 'real program') throw eio;
        await folder.sync();
      },
    });
    const w = await world(archive, fs => ({
      ...fs,
      openDirectory: async path => failing(await fs.openDirectory(path)),
    }));
    target = w.path;
    expect(await installPinnedArchive(w.kernel, await w.options())).toEqual({ installed: true });
    expect(await readFile(w.path, 'utf8')).toBe('real program');
  });

  test('a publish that fails before the rename, leaving the old file, is still a failure', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const w = await world(archive, fs => ({
      ...fs,
      openDirectory: async () => {
        throw Object.assign(new Error('EIO: i/o error, open'), { code: 'EIO' });
      },
    }));
    const done = await installPinnedArchive(w.kernel, await w.options());
    expect(done.installed).toBe(false);
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
  });

  test('a write that fails BEFORE the rename is a failure even when the old file already holds the same bytes at a non-executable mode', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const eio = Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' });
    const w = await world(archive, fs => ({
      ...fs,
      // The new temporary file's write: the step before the rename.
      writeNew: async () => {
        throw eio;
      },
    }));
    await writeFile(w.path, 'real program');
    await chmod(w.path, 0o600);
    const done = await installPinnedArchive(w.kernel, await w.options());
    expect(done.installed).toBe(false);
    expect((await stat(w.path)).mode & 0o777).toBe(0o600);
  });
});
