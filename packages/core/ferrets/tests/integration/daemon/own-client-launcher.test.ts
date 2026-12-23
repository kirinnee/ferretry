import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownClientFolder } from '../../../daemon/adapters/session/own-client-folder.ts';

/**
 * The folder that holds only the ferret's own client (a launch that enters a project shell), against a real folder and a real
 * `sh`: the launcher finds the client on the DAEMON's PATH at every call, hands it the pane's PATH back, follows an update that
 * moves the client, and says so when there is none. The root is a thin handle over a temp folder (the kernel's own is tested
 * by the kernel); what is judged here is the folder, the modes and what the file does when it runs.
 */
let work = '';
let home = '';
let said: string[] = [];

/** A client that prints who it is and what PATH it was started with. */
const client = (build: string) => `#!/bin/sh\necho "${build} path=$PATH args=$*"\n`;

function roots(): Parameters<typeof ownClientFolder>[0] {
  return {
    root: (_name: string, options?: { readonly subfolder?: string }) => {
      const base = join(home, options?.subfolder ?? '');
      const at = (entry: string) => ({ ok: true as const, value: join(base, entry) as never });
      return {
        name: 'sessions',
        internal: true,
        resolve: at,
        ensurePrivateDirectory: async (path: string) => void (await mkdir(path, { recursive: true, mode: 0o700 })),
        makeDirectory: async (path: string, o?: { mode?: number }) =>
          void (await mkdir(path, { recursive: true, mode: o?.mode })),
        list: async (path: string) => await readdir(path),
        remove: async (path: string) => await unlink(path),
        publish: async (path: string, bytes: Uint8Array, o?: { mode?: number }) => {
          await writeFile(path, bytes, { mode: o?.mode });
          await chmod(path, o?.mode ?? 0o600);
          return {} as never;
        },
      } as never;
    },
  } as never;
}

async function run(launcher: string, pane: string, ...args: string[]) {
  const child = Bun.spawn([launcher, ...args], { env: { PATH: pane }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out: out.trim(), err: err.trim(), code };
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'fy-own-client-'));
  home = join(work, 'sessions');
  await mkdir(home, { recursive: true });
  said = [];
});
afterEach(async () => await rm(work, { recursive: true, force: true }));

describe('the ferret’s own client folder', () => {
  test('it holds only the client: the folder is 0700, the file 0755, and a stranger in the folder is removed', async () => {
    const made = ownClientFolder(
      roots(),
      'fy',
      () => '/usr/bin:/bin',
      c => said.push(c),
    );
    await mkdir(join(home, 'f1/bin'), { recursive: true });
    await writeFile(join(home, 'f1/bin/gh'), 'x');

    const folder = await made('f1');

    expect(folder).toBe(join(home, 'f1/bin'));
    expect(await readdir(join(home, 'f1/bin'))).toEqual(['fy']);
    expect((await stat(join(home, 'f1/bin'))).mode & 0o777).toBe(0o700);
    expect((await stat(join(home, 'f1/bin/fy'))).mode & 0o777).toBe(0o755);
    expect(said).toEqual([]);
  });

  test('a pane whose PATH holds a shell only still reaches the daemon’s client, and the client gets the pane’s PATH back', async () => {
    const daemon = join(work, 'daemon-bin');
    await mkdir(daemon);
    await writeFile(join(daemon, 'fy'), client('daemon'), { mode: 0o755 });
    const shell = join(work, 'shell-bin');
    await mkdir(shell);
    await writeFile(join(shell, 'fy'), client('SHELL'), { mode: 0o755 });
    const folder = await ownClientFolder(
      roots(),
      'fy',
      () => daemon,
      c => said.push(c),
    )('f1');

    const ran = await run(join(folder ?? '', 'fy'), `${folder}:${shell}:/usr/bin:/bin`, 'signal', 'done');

    expect(ran.code).toBe(0);
    expect(ran.out).toBe(`daemon path=${folder}:${shell}:/usr/bin:/bin args=signal done`);
  });

  test('an update that moves the client is followed by the next call, and a launcher made before it keeps working', async () => {
    const daemon = join(work, 'daemon-bin');
    await mkdir(daemon);
    const one = join(work, 'build-1');
    const two = join(work, 'build-2');
    await writeFile(one, client('build-1'), { mode: 0o755 });
    await writeFile(two, client('build-2'), { mode: 0o755 });
    await symlink(one, join(daemon, 'fy'));
    const folder = await ownClientFolder(
      roots(),
      'fy',
      () => daemon,
      c => said.push(c),
    )('f1');
    expect((await run(join(folder ?? '', 'fy'), '/usr/bin:/bin')).out).toStartWith('build-1');

    await unlink(join(daemon, 'fy'));
    await symlink(two, join(daemon, 'fy'));

    expect((await run(join(folder ?? '', 'fy'), '/usr/bin:/bin')).out).toStartWith('build-2');
  });

  test('a daemon with no client on its PATH: the launcher says so and exits 127 (a pane never runs a stranger)', async () => {
    const daemon = join(work, 'empty-bin');
    await mkdir(daemon);
    const folder = await ownClientFolder(
      roots(),
      'fy',
      () => daemon,
      c => said.push(c),
    )('f1');

    const ran = await run(join(folder ?? '', 'fy'), '/usr/bin:/bin');

    expect(ran.code).toBe(127);
    expect(ran.err).toContain('fy: not found on the daemon');
  });

  test('a daemon PATH or client name with a quote in it is one word, never code', async () => {
    const daemon = join(work, "it's a folder");
    await mkdir(daemon);
    await writeFile(join(daemon, 'fy'), client('quoted'), { mode: 0o755 });
    const folder = await ownClientFolder(
      roots(),
      'fy',
      () => daemon,
      c => said.push(c),
    )('f1');
    expect((await run(join(folder ?? '', 'fy'), '/usr/bin:/bin')).out).toStartWith('quoted');
  });

  test('no daemon PATH: nothing is written. A folder that cannot be made: said once by class, answers nothing', async () => {
    expect(
      await ownClientFolder(
        roots(),
        'fy',
        () => undefined,
        c => said.push(c),
      )('f1'),
    ).toBeUndefined();
    expect(
      await ownClientFolder(
        roots(),
        'fy',
        () => '',
        c => said.push(c),
      )('f1'),
    ).toBeUndefined();
    expect(said).toEqual([]);
    await writeFile(join(home, 'f2'), 'a file where the session folder should be');

    const folder = await ownClientFolder(
      roots(),
      'fy',
      () => '/usr/bin',
      c => said.push(c),
    )('f2');

    expect(folder).toBeUndefined();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^[A-Za-z]+$/u);
  });
});
