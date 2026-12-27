import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { nodeFs, type HostFs } from '../../../kernel/host/index.ts';
import { bunSpawn } from '../../../kernel/host/adapters/process.ts';
import { rootsPortFor } from '../../../kernel/host/roots.ts';
import { renameSeamFs } from '../../../kernel/testing/rename-seam.ts';
import { installPinnedArchive, unpackPinnedArchive } from '../../contract/index.ts';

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

  test('a bare program is written not executable, judged by the pin on the disk, checked, and only then installed (0700)', async () => {
    const program = new TextEncoder().encode('the program itself');
    const w = await world(program);
    const tar: string[] = [];
    const kernel = {
      ...w.kernel,
      spawn: { runBytes: async (name: string) => void tar.push(name) },
    } as unknown as typeof w.kernel;
    const { pin, ...rest } = await w.options();
    const modes: number[] = [];
    const candidate = (answer: boolean) => ({
      path: w.path as FencedPath,
      refusal: 'refused',
      accept: async (path: string) => {
        modes.push((await stat(path)).mode & 0o777);
        return answer;
      },
    });
    const install = async (more: object) =>
      await installPinnedArchive(kernel, {
        ...rest,
        member: 'tool',
        pin: { ...pin, bare: true, ...more },
        candidate: candidate(true),
      });
    expect(await install({ sha256: 'f'.repeat(64) })).toEqual({
      installed: false,
      sentence: expect.stringContaining('thrown away'),
    });
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
    expect(modes).toEqual([]);
    const refused = await installPinnedArchive(kernel, {
      ...rest,
      member: 'tool',
      pin: { ...pin, bare: true },
      candidate: candidate(false),
    });
    expect(refused).toEqual({ installed: false, sentence: 'refused' });
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
    expect(await install({})).toEqual({ installed: true });
    expect(await readFile(w.path, 'utf8')).toBe('the program itself');
    expect((await stat(w.path)).mode & 0o777).toBe(0o700);
    expect(modes).toEqual([0o700, 0o700]);
    expect(tar).toEqual([]);
    expect(await readdir(join(w.path, '../../../../.unpacking'))).toEqual([]);
  });

  test('an install through the disk tells onBytes how far the download is, and the total is the size the pin names', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const w = await world(archive);
    const told: [number, number][] = [];
    expect(
      await installPinnedArchive(w.kernel, {
        ...(await w.options()),
        onBytes: (received, total) => void told.push([received, total]),
      }),
    ).toEqual({ installed: true });
    expect(await readFile(w.path, 'utf8')).toBe('real program');
    expect(told.length).toBeGreaterThan(0);
    expect(told.every(([, total]) => total === archive.byteLength)).toBe(true);
    expect(told.at(-1)).toEqual([archive.byteLength, archive.byteLength]);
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

  test('a candidate is run from its own path first: an accepted one is promoted, a refused one never touches the install and is removed', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const w = await world(archive);
    const roots = w.kernel.roots.root('downloads');
    const place = roots.resolve('tool/1.0/candidate/bin/tool');
    if (!place.ok) throw new Error('unplaceable');
    const candidatePath = place.value;
    const seen: { path: string; text: string; mode: number; installNow: string }[] = [];
    const gate = (answer: boolean) => ({
      path: candidatePath,
      refusal: 'The candidate was refused.',
      accept: async (path: string) => {
        seen.push({
          path,
          text: await readFile(path, 'utf8'),
          mode: (await stat(path)).mode & 0o777,
          installNow: await readFile(w.path, 'utf8'),
        });
        return answer;
      },
    });
    const refused = await installPinnedArchive(w.kernel, { ...(await w.options()), candidate: gate(false) });
    expect(refused).toEqual({ installed: false, sentence: 'The candidate was refused.' });
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
    expect(await stat(seen[0]?.path ?? '').catch(() => undefined)).toBeUndefined();
    const accepted = await installPinnedArchive(w.kernel, { ...(await w.options()), candidate: gate(true) });
    expect(accepted).toEqual({ installed: true });
    expect(await readFile(w.path, 'utf8')).toBe('real program');
    expect(await stat(seen[1]?.path ?? '').catch(() => undefined)).toBeUndefined();
    const checked = expect.stringMatching(/\/\.unpacking\/[0-9a-f-]{36}\/checked\/tool$/u);
    expect(seen).toEqual([
      { path: checked, text: 'real program', mode: 0o700, installNow: 'the existing install' },
      { path: checked, text: 'real program', mode: 0o700, installNow: 'the existing install' },
    ]);
    // The path the caller names is the older way's: nothing is ever put there.
    expect(await stat(candidatePath).catch(() => undefined)).toBeUndefined();
  });

  test('a directory sync that fails AFTER the rename reports the install that happened, not a failure over a replaced file', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    let target = '';
    let failed = 0;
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
        if ((await readFile(target, 'utf8').catch(() => '')) === 'real program') {
          failed += 1;
          throw eio;
        }
        await folder.sync();
      },
    });
    const w = await world(archive, fs => ({
      ...fs,
      openDirectory: async path => failing(await fs.openDirectory(path)),
    }));
    target = w.path;
    expect(await installPinnedArchive(w.kernel, await w.options())).toEqual({ installed: true });
    expect(failed).toBeGreaterThan(0);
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

  test('a move that fails BEFORE the rename is a failure even when the old file already holds the same bytes at a non-executable mode', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const eio = Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
    const renamed: string[] = [];
    const w = await world(archive, () =>
      renameSeamFs(leaf => {
        renamed.push(leaf);
        throw eio;
      }),
    );
    await writeFile(w.path, 'real program');
    await chmod(w.path, 0o600);
    const done = await installPinnedArchive(w.kernel, await w.options());
    expect(done.installed).toBe(false);
    expect((await stat(w.path)).mode & 0o777).toBe(0o600);
    expect(renamed).toEqual(['tool']);
  });
});

describe('the program never passes through the daemon', () => {
  type RunBytes = (
    program: string,
    args: readonly string[],
    options?: { stdin?: Uint8Array | string },
  ) => Promise<Record<string, unknown>>;
  const real = runBytes as unknown as RunBytes;
  const planted = async () =>
    await world(await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program'))));
  const over = (w: Awaited<ReturnType<typeof world>>, next: RunBytes) =>
    ({ ...w.kernel, spawn: { runBytes: next } }) as unknown as typeof w.kernel;
  const stagesOf = (w: Awaited<ReturnType<typeof world>>) => join(w.path, '../../../../.unpacking');
  const left = async (w: Awaited<ReturnType<typeof world>>) => [
    ...(await readdir(join(w.path, '..'))),
    ...(await readdir(stagesOf(w))),
  ];

  test('tar gets the verified bytes, a new private folder and the one name, prints nothing, and the folder is gone afterwards', async () => {
    const w = await planted();
    const calls: (readonly string[])[] = [];
    const kernel = over(w, async (program, args, options) => {
      calls.push(args);
      if (args[0] !== '-xzf') return await real(program, args, options);
      expect((await stat(args[3] as string)).mode & 0o777).toBe(0o700);
      const done = await real(program, args, options);
      expect((done.stdout as Uint8Array).byteLength).toBe(0);
      return done;
    });
    expect(await installPinnedArchive(kernel, await w.options())).toEqual({ installed: true });
    expect(calls).toEqual([
      ['-tvzf', '-', MEMBER],
      [
        '-xzf',
        '-',
        '-C',
        expect.stringMatching(/\/downloads\/\.unpacking\/[0-9a-f-]{36}\/unpacked$/u),
        '--no-same-owner',
        '--no-same-permissions',
        MEMBER,
      ],
    ]);
    expect((await stat(w.path)).mode & 0o777).toBe(0o700);
    expect(await left(w)).toEqual(['tool']);
  });

  test('an install through the disk still tells the surface how far the download is: the last number it hears is the size of the pin', async () => {
    const w = await planted();
    const calls: (readonly string[])[] = [];
    const kernel = over(w, async (program, args, options) => {
      calls.push(args);
      return await real(program, args, options);
    });
    const heard: [number, number][] = [];
    const pin = (await w.options()).pin;
    const outcome = await installPinnedArchive(kernel, {
      ...(await w.options()),
      onBytes: (received, total) => void heard.push([received, total]),
    });
    expect(outcome).toEqual({ installed: true });
    // The program went through the disk (tar wrote it into a folder), never back through the daemon's memory.
    expect(calls.map(args => args[0])).toEqual(['-tvzf', '-xzf']);
    expect(calls.some(args => args.includes('-xzOf'))).toBe(false);
    expect(heard.length).toBeGreaterThan(0);
    expect(heard.at(-1)).toEqual([pin.bytes, pin.bytes]);
    expect(await readFile(w.path, 'utf8')).toBe('real program');
    expect(await left(w)).toEqual(['tool']);
  });

  test('a full disk is said in words with what is needed, and the old install stays', async () => {
    const w = await planted();
    const kernel = over(w, async (program, args, options) =>
      args[0] === '-xzf'
        ? { ...(await real('false', [])), stderr: `tar: ${MEMBER}: Cannot write: No space left on device` }
        : await real(program, args, options),
    );
    expect(await installPinnedArchive(kernel, await w.options())).toEqual({
      installed: false,
      sentence: 'Tool could not be installed: the disk is full. It needs 1 MB of free space.',
    });
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
    expect(await left(w)).toEqual(['tool']);
  });

  test('a good install where only descriptor calls reach a held folder, as on macOS: checked, installed, nothing left', async () => {
    const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
    const renamed: string[] = [];
    const w = await world(archive, () => renameSeamFs(leaf => void renamed.push(leaf), true));
    const seen: string[] = [];
    const done = await installPinnedArchive(w.kernel, {
      ...(await w.options()),
      candidate: {
        path: w.path as FencedPath,
        refusal: 'refused',
        accept: async path => seen.push(await readFile(path, 'utf8')) === 1,
      },
    });
    expect(done).toEqual({ installed: true });
    expect(seen).toEqual(['real program']);
    expect(renamed).toEqual(['tool', 'tool']);
    expect(await readFile(w.path, 'utf8')).toBe('real program');
    expect((await stat(w.path)).mode & 0o777).toBe(0o700);
    expect(await left(w)).toEqual(['tool']);
  });

  test.each([
    ['ENOSPC', false],
    ['ENOSPC', true],
    ['EDQUOT', true],
  ])(
    'a rename that meets a full disk (%s, descriptor calls only: %p) says so by its code alone',
    async (code, callsOnly) => {
      const archive = await archiveOf(async root => void (await writeFile(join(root, MEMBER), 'real program')));
      // The words of the C library's own calls: the code and the step, no sentence.
      const w = await world(archive, () =>
        renameSeamFs(() => {
          throw Object.assign(new Error(`${code}: rename`), { code });
        }, callsOnly),
      );
      expect(await installPinnedArchive(w.kernel, await w.options())).toEqual({
        installed: false,
        sentence: 'Tool could not be installed: the disk is full. It needs 1 MB of free space.',
      });
      expect(await readFile(w.path, 'utf8')).toBe('the existing install');
      expect(await left(w)).toEqual(['tool']);
    },
  );

  test('a file that is not the size the listing said, or a tar that fails, is refused and the old install stays', async () => {
    for (const after of ['grown', 'failed']) {
      const w = await planted();
      const kernel = over(w, async (program, args, options) => {
        const done = await real(program, args, options);
        if (args[0] !== '-xzf') return done;
        if (after === 'failed') return { ...done, exitCode: 2 };
        await writeFile(join(args[3] as string, MEMBER), 'real program and more');
        return done;
      });
      expect(await installPinnedArchive(kernel, await w.options())).toEqual({
        installed: false,
        sentence: expect.stringContaining(UNPACKED),
      });
      expect(await readFile(w.path, 'utf8')).toBe('the existing install');
      expect(await left(w)).toEqual(['tool']);
    }
  });

  test('a program that is changed while it is checked is not the one that was checked: the old install stays', async () => {
    const w = await planted();
    const seen: string[] = [];
    const done = await installPinnedArchive(w.kernel, {
      ...(await w.options()),
      candidate: {
        path: w.path as FencedPath,
        refusal: 'refused',
        accept: async path => {
          seen.push(await readFile(path, 'utf8'));
          await writeFile(path, 'evil program');
          seen.push(await readFile(path, 'utf8'));
          return true;
        },
      },
    });
    expect(seen).toEqual(['real program', 'evil program']);
    expect(done).toEqual({ installed: false, sentence: 'Tool could not be installed. Try again.' });
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
    expect(await left(w)).toEqual(['tool']);
  });

  test('a program that hangs in its version check is ended by the time limit of the check, and the old install stays', async () => {
    const w = await world(
      await archiveOf(
        async root => void (await writeFile(join(root, MEMBER), '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 })),
      ),
    );
    const place = w.kernel.roots.root('downloads').resolve('tool/1.0/candidate/bin/tool');
    if (!place.ok) throw new Error('unplaceable');
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
    const spawn = bunSpawn(env, () => undefined, {}, env);
    const ends: unknown[] = [];
    const done = await installPinnedArchive(w.kernel, {
      ...(await w.options()),
      candidate: {
        path: place.value,
        refusal: 'refused',
        accept: async path => {
          const { exitCode, signal } = await spawn.run(path, ['--version'], { timeout: milliseconds(300) });
          ends.push({ exitCode, signal });
          return exitCode === 0;
        },
      },
    });
    expect(done).toEqual({ installed: false, sentence: 'refused' });
    // No exit code of its own: it was running, and the time limit ended it by a signal.
    expect(ends).toEqual([{ exitCode: null, signal: expect.stringMatching(/^SIG(?:TERM|KILL)$/u) }]);
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
    expect(await left(w)).toEqual(['tool']);
    expect(await stat(place.value).catch(() => undefined)).toBeUndefined();
  });

  const DEAD = '0e2d6f0a-1111-4222-8333-444455556666';
  test('a link at the folder installs unpack in is not followed: nothing in the folder it names is swept, and nothing is unpacked', async () => {
    const w = await planted();
    // The worst case: it names the very folder the installed program lies in, and that holds a folder with a stage's name.
    const installed = join(w.path, '..');
    await mkdir(join(installed, DEAD));
    await symlink(installed, stagesOf(w));
    expect(await installPinnedArchive(w.kernel, await w.options())).toEqual({
      installed: false,
      sentence: expect.stringContaining(UNPACKED),
    });
    expect((await readdir(installed)).toSorted()).toEqual([DEAD, 'tool']);
    expect(await readFile(w.path, 'utf8')).toBe('the existing install');
  });

  test('the sweep takes only folders with a name an install makes: anything else in there is not its own', async () => {
    const w = await planted();
    await mkdir(join(stagesOf(w), 'notes'), { recursive: true });
    await writeFile(join(stagesOf(w), DEAD), 'a file');
    const other = DEAD.replace('0e', '1e');
    await symlink(join(w.path, '..'), join(stagesOf(w), other));
    await mkdir(join(stagesOf(w), DEAD.replace('0e', '2e')));
    expect(await installPinnedArchive(w.kernel, await w.options())).toEqual({ installed: true });
    expect((await readdir(stagesOf(w))).toSorted()).toEqual([DEAD, other, 'notes']);
    expect(await readFile(w.path, 'utf8')).toBe('real program');
  });

  test('what a dead process left is swept, but never the folder of an install that is running, however old its time says it is', async () => {
    const w = await planted();
    // The dead one is as young as a folder can be, the running one as old: only whose it is may count.
    await mkdir(join(stagesOf(w), DEAD), { recursive: true });
    let met: readonly string[] = [];
    let second: unknown;
    const kernel = over(w, async (program, args, options) => {
      if (args[0] === '-xzf') {
        const stage = join(args[3] as string, '..');
        await mkdir(join(stagesOf(w), DEAD), { recursive: true });
        await utimes(stage, new Date(0), new Date(0));
        second = await installPinnedArchive(w.kernel, await w.options());
        met = (await readdir(stagesOf(w))).map(name => join(stagesOf(w), name));
        expect(met).toEqual([stage]);
      }
      return await real(program, args, options);
    });
    expect(await installPinnedArchive(kernel, await w.options())).toEqual({ installed: true });
    expect(second).toEqual({ installed: true });
    expect(met).toHaveLength(1);
    expect(await left(w)).toEqual(['tool']);
  });

  test('two installs of one program at once, one ending while the other is in its check: both install, and nothing is left', async () => {
    const w = await planted();
    const once = async (accept: (path: string) => Promise<boolean>) =>
      await installPinnedArchive(w.kernel, {
        ...(await w.options()),
        candidate: { path: w.path as FencedPath, refusal: 'refused', accept },
      });
    let inner: unknown;
    const outer = await once(async path => {
      inner = await once(async other => other !== path && (await readFile(other, 'utf8')) === 'real program');
      return (await readFile(path, 'utf8')) === 'real program';
    });
    expect([inner, outer]).toEqual([{ installed: true }, { installed: true }]);
    expect(await readFile(w.path, 'utf8')).toBe('real program');
    expect(await left(w)).toEqual(['tool']);
  });
});

/**
 * A ustar archive written byte by byte, so the test controls what `tar` cannot be made to create: absolute names, `..`
 * components, links, a fifo, a device. `size` is the length of `content` for a file.
 */
interface Raw {
  readonly name: string;
  readonly type?: '0' | '1' | '2' | '3' | '4' | '5' | '6';
  readonly content?: string;
  readonly link?: string;
}
function ustar(entries: readonly Raw[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  const field = (header: Uint8Array, at: number, length: number, value: string) =>
    header.set(new TextEncoder().encode(value).subarray(0, length), at);
  for (const entry of entries) {
    const data = new TextEncoder().encode(entry.content ?? '');
    const header = new Uint8Array(512);
    field(header, 0, 100, entry.name);
    field(header, 100, 8, `${(entry.type === '5' ? 0o755 : 0o644).toString(8).padStart(7, '0')}\0`);
    field(header, 108, 8, '0000000\0');
    field(header, 116, 8, '0000000\0');
    field(header, 124, 12, `${data.byteLength.toString(8).padStart(11, '0')}\0`);
    field(header, 136, 12, '00000000000\0');
    field(header, 148, 8, '        ');
    field(header, 156, 1, entry.type ?? '0');
    field(header, 157, 100, entry.link ?? '');
    field(header, 257, 6, 'ustar\0');
    field(header, 263, 2, '00');
    const sum = header.reduce((total, byte) => total + byte, 0);
    field(header, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
    blocks.push(header);
    if (data.byteLength > 0) {
      const padded = new Uint8Array(Math.ceil(data.byteLength / 512) * 512);
      padded.set(data);
      blocks.push(padded);
    }
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((total, block) => total + block.byteLength, 0));
  let at = 0;
  for (const block of blocks) {
    out.set(block, at);
    at += block.byteLength;
  }
  return Bun.gzipSync(out as unknown as Uint8Array<ArrayBuffer>);
}

describe('the pinned-archive TREE unpack against real tar and a real folder (review finding 3)', () => {
  const LIMITS = { totalBytes: 4_096, memberBytes: 2_048 };
  async function place(archive: Uint8Array) {
    const parent = await mkdtemp(join(tmpdir(), 'fy-tree-'));
    parents.push(parent);
    const destination = join(parent, 'stage');
    await mkdir(destination);
    const kernel = {
      fetch: { request: async () => new Response(archive as unknown as BodyInit) },
      spawn: { runBytes },
    } as unknown as Pick<KernelPorts, 'fetch' | 'spawn'>;
    const run = async (limits = LIMITS) =>
      await unpackPinnedArchive(kernel, {
        label: 'Tool',
        pin: {
          url: 'https://releases.example.test/tool.tar.gz',
          bytes: archive.byteLength,
          sha256: await hex(archive),
        },
        members: ['top/bin/tool', 'top/lib'],
        destination: destination as FencedPath,
        strip: 1,
        limits,
      });
    return { parent, destination, run };
  }
  const entries = async (dir: string): Promise<string[]> =>
    (await readdir(dir, { recursive: true }).catch(() => [])).sort();
  const REFUSED = { installed: false, sentence: 'The Tool release could not be unpacked.' };
  const GOOD: readonly Raw[] = [
    { name: 'top/', type: '5' },
    { name: 'top/bin/', type: '5' },
    { name: 'top/bin/tool', content: 'program' },
    { name: 'top/lib/', type: '5' },
    { name: 'top/lib/a.js', content: 'module' },
    { name: 'top/unrelated/big', content: 'not extracted and not counted' },
  ];

  test('regular files and folders under the named members are extracted (and the rest of the archive is not)', async () => {
    const w = await place(ustar(GOOD));
    expect(await w.run()).toEqual({ installed: true });
    expect(await entries(w.destination)).toEqual(['bin', 'bin/tool', 'lib', 'lib/a.js']);
    expect(await readFile(join(w.destination, 'bin/tool'), 'utf8')).toBe('program');
  });

  test.each<[string, Raw]>([
    ['a symlink', { name: 'top/lib/link', type: '2', link: '/etc/passwd' }],
    ['a hard link', { name: 'top/lib/hard', type: '1', link: 'top/bin/tool' }],
    ['a character device', { name: 'top/lib/null', type: '3' }],
    ['a block device', { name: 'top/lib/disk', type: '4' }],
    ['a fifo', { name: 'top/lib/pipe', type: '6' }],
    ['a name that climbs out', { name: 'top/lib/../../escape', content: 'x' }],
    ['a name that leaves the members', { name: 'top/lib/../other', content: 'x' }],
    ['a member over the per-member cap', { name: 'top/lib/big', content: 'x'.repeat(2_049) }],
  ])('%s is refused before anything is extracted and nothing lands on disk', async (_name, bad) => {
    const w = await place(ustar([...GOOD, bad]));
    expect(await w.run()).toEqual(REFUSED);
    expect(await entries(w.destination)).toEqual([]);
    expect(await entries(w.parent)).toEqual(['stage']);
  });

  test('members that together pass the total cap are refused with nothing extracted, and the cap is the caller’s', async () => {
    const big = ustar([
      { name: 'top/bin/tool', content: 'x'.repeat(2_000) },
      { name: 'top/lib/a', content: 'x'.repeat(2_000) },
      { name: 'top/lib/b', content: 'x'.repeat(200) },
    ]);
    const w = await place(big);
    expect(await w.run()).toEqual(REFUSED);
    expect(await entries(w.destination)).toEqual([]);
    expect(await w.run({ totalBytes: 4_200, memberBytes: 2_048 })).toEqual({ installed: true });
    expect(await entries(w.destination)).toEqual(['bin', 'bin/tool', 'lib', 'lib/a', 'lib/b']);
  });

  test('a member the archive does not hold is refused', async () => {
    const w = await place(ustar([{ name: 'top/lib/a.js', content: 'module' }]));
    expect(await w.run()).toEqual(REFUSED);
  });
});

describe('the tree unpack and a name tar itself does not select', () => {
  test('an absolute name is not one of the members, so real tar never extracts it and nothing is written outside the destination', async () => {
    const archive = ustar([
      { name: 'top/lib/a.js', content: 'module' },
      { name: '/top/lib/abs', content: 'x' },
    ]);
    const parent = await mkdtemp(join(tmpdir(), 'fy-tree-'));
    parents.push(parent);
    await mkdir(join(parent, 'stage'));
    const kernel = {
      fetch: { request: async () => new Response(archive as unknown as BodyInit) },
      spawn: { runBytes },
    } as unknown as Pick<KernelPorts, 'fetch' | 'spawn'>;
    expect(
      await unpackPinnedArchive(kernel, {
        label: 'Tool',
        pin: {
          url: 'https://releases.example.test/tool.tar.gz',
          bytes: archive.byteLength,
          sha256: await hex(archive),
        },
        members: ['top/lib'],
        destination: join(parent, 'stage') as FencedPath,
        strip: 1,
        limits: { totalBytes: 4_096, memberBytes: 2_048 },
      }),
    ).toEqual({ installed: true });
    expect((await readdir(join(parent, 'stage'), { recursive: true })).sort()).toEqual(['lib', 'lib/a.js']);
    expect((await stat('/top').catch(() => undefined))?.isDirectory()).toBeUndefined();
  });
});
