import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { nodeFs } from '../../../../../core/kernel/host/index.ts';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { FerretryCloudflared } from '../../../daemon/adapters/tunnel/ferretry-cloudflared.ts';
import { CLOUDFLARED_PROGRAM } from '../../../daemon/lib/tunnel/program-release.ts';
import manifest from '../../../manifest.ts';

/**
 * Ferretry's own copy of the tunnel's program against the production `downloads` root: a small script stands in for
 * Cloudflare's file, served the way GitHub serves it (one redirect to its file host), and is really started for `--version`.
 */
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const script = (version: string) =>
  new TextEncoder().encode(`#!/bin/sh\nenv >"$0.env"\necho "cloudflared version ${version} (built today)"\n`);
const sum = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const pinned = (version: string, bytes: Uint8Array = script(version)) => ({
  ...CLOUDFLARED_PROGRAM,
  version,
  releases: CLOUDFLARED_PROGRAM.releases.map(release => ({
    ...release,
    url: `https://github.com/cloudflare/cloudflared/releases/download/${version}/file`,
    bare: true as const,
    bytes: bytes.byteLength,
    programBytes: bytes.byteLength,
    sha256: sum(bytes),
  })),
});
const FILE = 'https://release-assets.githubusercontent.com/the-file?signature=signed';

async function world(uname = 'Linux x86_64\n') {
  const home = join(await mkdtemp(join(tmpdir(), 'fy-tunnel-program-')), 'home');
  parents.push(join(home, '..'));
  // The kernel makes the root's own folder at boot.
  await mkdir(join(home, 'state/connections/downloads'), { recursive: true, mode: 0o700 });
  const folder = new MemoryStateFolder();
  const asked: string[] = [];
  let served: Uint8Array | Error = new Uint8Array();
  const environments: string[] = [];
  const kernel = {
    fetch: {
      request: async (url: string | URL) => {
        asked.push(String(url));
        if (new URL(url).host === 'github.com') return new Response(null, { status: 302, headers: { location: FILE } });
        if (served instanceof Error) throw served;
        return new Response(served as unknown as BodyInit);
      },
    },
    roots: rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home, plugin: 'connections', worktrees: `${home}-w` },
      ['downloads'],
      () => undefined,
    ),
    spawn: {
      run: async (program: string, args: readonly string[], options?: { sealed?: boolean }) => {
        if (program === 'uname') return { exitCode: 0, signal: null, stdout: uname, stderr: '' };
        expect(options?.sealed).toBe(true);
        const child = Bun.spawn([program, ...args], { env: {}, stdout: 'pipe', stderr: 'ignore' });
        const stdout = await new Response(child.stdout).text();
        environments.push(await readFile(`${program}.env`, 'utf8'));
        await unlink(`${program}.env`);
        return { exitCode: await child.exited, signal: null, stdout, stderr: '' };
      },
    },
    state: folder.port(manifest.data.state),
    clock: { after: () => () => undefined },
  } as unknown as KernelPorts;
  const top = kernel.roots.root('downloads').resolve('cloudflared');
  if (!top.ok) throw new Error('unplaceable');
  return {
    kernel,
    asked,
    environments,
    top: top.value as string,
    serve: (next: Uint8Array | Error): void => {
      served = next;
    },
    folders: async () => await readdir(top.value).catch(() => []),
  };
}

describe('Ferretry’s own copy of the tunnel program', () => {
  test('a press puts the checked file in our folder, for this user alone; nothing was there and nothing started before', async () => {
    const w = await world();
    w.serve(script('2026.12.2'));
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    expect(await own.copy()).toEqual({ kind: 'none' });
    expect(w.asked).toEqual([]);
    expect(await own.install()).toEqual({ installed: true });
    const copy = await own.copy();
    expect(copy).toEqual({ kind: 'here', path: join(w.top, '2026.12.2/cloudflared'), version: '2026.12.2' });
    expect((await stat(join(w.top, '2026.12.2/cloudflared'))).mode & 0o777).toBe(0o700);
    expect((await stat(join(w.top, '2026.12.2'))).mode & 0o022).toBe(0);
    expect(w.asked).toEqual(['https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/file', FILE]);
    // Names only: a shell sets PWD itself, and its value is wherever the test runs.
    const names = w.environments.flatMap(text => text.split('\n').map(line => line.split('=')[0] ?? ''));
    expect(names.filter(name => /TUNNEL|PROXY|TOKEN/iu.test(name))).toEqual([]);
  });

  test('two presses at once are one install', async () => {
    const w = await world();
    w.serve(script('2026.12.2'));
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    expect(await Promise.all([own.install(), own.install()])).toEqual([{ installed: true }, { installed: true }]);
    expect(w.asked).toHaveLength(2);
  });

  test.each([
    ['a file with another sum', script('2026.12.3'), 'thrown away'],
    ['a file that is too long', new Uint8Array(4096), 'thrown away'],
    ['no network', new Error(`no route to ${FILE}`), 'was not reached'],
  ])('%s leaves nothing behind and is said in one sentence', async (_name, served, words) => {
    const w = await world();
    w.serve(served);
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    const done = await own.install();
    expect(done).toEqual({ installed: false, sentence: expect.stringContaining(words) });
    expect(JSON.stringify(done)).not.toContain('signature');
    expect(await own.copy()).toEqual({ kind: 'none' });
    expect(await w.folders()).toEqual([]);
  });

  test('a program that prints another version is not installed', async () => {
    const w = await world();
    const other = script('2025.1.1');
    w.serve(other);
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2', other));
    expect(await own.install()).toEqual({
      installed: false,
      sentence: 'cloudflared 2026.12.2 does not run on this computer.',
    });
    expect(await own.copy()).toEqual({ kind: 'none' });
  });

  test('a note that cannot be written is one sentence, and the program is not used without it', async () => {
    const w = await world();
    w.serve(script('2026.12.2'));
    const state = {
      read: w.kernel.state.read.bind(w.kernel.state),
      write: async () => await Promise.reject(new Error('disk full')),
    } as unknown as KernelPorts['state'];
    const own = new FerretryCloudflared({ ...w.kernel, state }, pinned('2026.12.2'));
    expect(await own.install()).toEqual({
      installed: false,
      sentence: 'cloudflared could not be placed in Ferretry’s own folder. Try again.',
    });
    expect(await own.copy()).toEqual({ kind: 'none' });
  });

  test('a folder that cannot be read never breaks the sweep, and its release is told with its size', async () => {
    const w = await world();
    w.serve(script('2026.12.2'));
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    await own.install();
    expect(await own.release()).toEqual({
      version: '2026.12.2',
      url: 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/file',
      sizeMb: 0,
    });
    const roots = {
      root: () => ({
        ...w.kernel.roots.root('downloads'),
        resolve: (path: string) => w.kernel.roots.root('downloads').resolve(path),
        lstat: async () => await Promise.reject(new Error('EIO')),
      }),
    } as unknown as KernelPorts['roots'];
    await new FerretryCloudflared({ ...w.kernel, roots }, pinned('2026.12.2')).sweep();
    expect(await w.folders()).toEqual(['2026.12.2']);
  });

  test('a computer without a release is told so, and nothing is loaded', async () => {
    const w = await world('FreeBSD riscv\n');
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    expect(await own.release()).toBeUndefined();
    expect(await own.install()).toEqual({
      installed: false,
      sentence: 'Ferretry has no cloudflared release for this computer.',
    });
    expect(w.asked).toEqual([]);
  });

  test('an update keeps the old one until the new one answered; it stays while a tunnel may run from it, and goes afterwards', async () => {
    const w = await world();
    w.serve(script('2026.12.2'));
    await new FerretryCloudflared(w.kernel, pinned('2026.12.2')).install();
    const own = new FerretryCloudflared(w.kernel, pinned('2027.1.0'));
    expect(await own.copy()).toMatchObject({ kind: 'here', version: '2026.12.2' });
    w.serve(new Error('no network'));
    expect((await own.install()).installed).toBe(false);
    expect(await own.copy()).toMatchObject({ kind: 'here', version: '2026.12.2' });
    let running = true;
    own.usedBy(() => running);
    w.serve(script('2027.1.0'));
    expect(await own.install()).toEqual({ installed: true });
    expect(await own.copy()).toMatchObject({ kind: 'here', version: '2027.1.0' });
    expect((await w.folders()).toSorted()).toEqual(['2026.12.2', '2027.1.0']);
    running = false;
    await own.sweep();
    expect(await w.folders()).toEqual(['2027.1.0']);
  });

  test('a folder Ferretry did not write down is never removed', async () => {
    const w = await world();
    await mkdir(join(w.top, 'mine'), { recursive: true, mode: 0o700 });
    w.serve(script('2026.12.2'));
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    await own.install();
    await own.sweep();
    expect((await w.folders()).toSorted()).toEqual(['2026.12.2', 'mine']);
  });

  test.each([
    [
      'longer than the release',
      async (path: string) => await writeFile(path, 'something else, and longer than it was before'.repeat(9)),
    ],
    [
      'a link',
      async (path: string) => {
        await unlink(path);
        await symlink('/bin/sh', path);
      },
    ],
    ['writable by others', async (path: string) => await chmod(path, 0o722)],
    ['in a folder others may write', async (path: string) => await chmod(join(path, '..'), 0o777)],
  ])('a copy that is %s is not started, and a new install puts it right', async (_name, change) => {
    const w = await world();
    w.serve(script('2026.12.2'));
    const own = new FerretryCloudflared(w.kernel, pinned('2026.12.2'));
    await own.install();
    await change(join(w.top, '2026.12.2/cloudflared'));
    expect(await own.copy()).toEqual({
      kind: 'changed',
      reason: 'the cloudflared that Ferretry installed was changed, so it is not started',
    });
    await chmod(join(w.top, '2026.12.2'), 0o700);
    expect(await own.install()).toEqual({ installed: true });
    expect(await own.copy()).toMatchObject({ kind: 'here' });
  });

  test('the table: one https address of Cloudflare’s release per system, never "latest"', () => {
    expect(CLOUDFLARED_PROGRAM.releases.map(release => release.target)).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-x64',
      'darwin-arm64',
    ]);
    for (const release of CLOUDFLARED_PROGRAM.releases) {
      expect(release.url).toStartWith(
        `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_PROGRAM.version}/cloudflared-`,
      );
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
    }
  });
});
