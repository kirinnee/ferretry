import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { bindProgram, checkDirectory, gatedPaths } from '../../../host/paths.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { bootHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { testHost } from '../../../testing/index.ts';

/** `kernel.paths.checkDirectory`: today's session working-directory resolver, rule for rule and sentence for sentence. */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const disk = nodeFs(() => 'r');
const folder = async (): Promise<string> => {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-paths-`));
  parents.push(parent);
  return parent;
};

describe('bindProgram installed-client trust', () => {
  function installed() {
    const entry = (kind: 'file' | 'directory', inode: bigint) => ({
      kind,
      device: 1n,
      inode,
      links: 1,
      size: 17,
      mtimeMs: 1_000,
      mtimeNs: 1_000_000_000n,
      ctimeNs: 2_000_000_000n,
      mode: 0o755,
      owner: 0,
      group: 0,
    });
    const files = new Map([
      ['/', entry('directory', 1n)],
      ['/installed', entry('directory', 2n)],
      ['/installed/fy', entry('file', 3n)],
      ['/usr', entry('directory', 4n)],
      ['/usr/bin', entry('directory', 5n)],
      ['/usr/bin/stat', entry('file', 6n)],
    ]);
    const writable = new Set<string>();
    const fs = {
      realpath: async (path: string) => (path === '/alias/fy' ? '/installed/fy' : path),
      identity: async (path: string) => files.get(path),
      writable: async (path: string) => writable.has(path),
    };
    return { fs, files, writable };
  }

  test('binds the standard npm script and its sibling Node, and rechecks both identities', async () => {
    const { fs, files, writable } = installed();
    const prefix = '/nix/store/fixed-nodejs';
    const script = `${prefix}/lib/node_modules/npm/bin/npm-cli.js`;
    const node = `${prefix}/bin/node`;
    const model = files.get('/installed/fy')!;
    for (const name of [
      '/nix',
      '/nix/store',
      prefix,
      `${prefix}/bin`,
      `${prefix}/lib`,
      `${prefix}/lib/node_modules`,
      `${prefix}/lib/node_modules/npm`,
      `${prefix}/lib/node_modules/npm/bin`,
    ])
      files.set(name, { ...model, kind: 'directory' });
    files.set(script, { ...model, inode: 40n });
    files.set(node, { ...model, inode: 41n });
    const ports = {
      ...fs,
      realpath: async (p: string) => (p === '/profile/bin/npm' ? script : p === '/profile/bin/node' ? node : p),
    };
    expect(await bindProgram(ports, '/profile/bin/npm')).toBeUndefined();
    const bound = await bindProgram(ports, '/profile/bin/npm', undefined, { npmScript: true });
    expect(bound).toMatchObject({ program: node, args: [script] });
    expect(await bound?.verify()).toBe(true);
    expect(bound?.check.expected).toContain('\n');
    for (const target of [script, node]) {
      const file = files.get(target)!;
      file.inode++;
      expect(await bound?.verify()).toBe(false);
      file.inode--;
      writable.add(target);
      expect(await bindProgram(ports, '/profile/bin/npm', undefined, { npmScript: true })).toBeUndefined();
      writable.delete(target);
    }
    files.delete(node);
    expect(await bindProgram(ports, '/profile/bin/npm', undefined, { npmScript: true })).toBeUndefined();
  });

  test('pins the canonical installed client and a runtime identity verifier without executing either', async () => {
    const { fs } = installed();
    expect(await bindProgram(fs, '/alias/fy')).toMatchObject({
      program: '/installed/fy',
      check: { expected: '1:3:17:1000000000:2000000000:0:493' },
    });
    const bound = await bindProgram(fs, '/alias/fy');
    expect(bound?.check.argv).toContain(process.execPath);
    expect(bound?.check.argv.at(-1)).toBe('/installed/fy');
  });

  test('refuses a client-name symlink to a different trusted program such as a shell or interpreter', async () => {
    const { fs } = installed();
    expect(
      await bindProgram(
        { ...fs, realpath: async path => (path === '/alias/fy' ? '/usr/bin/stat' : path) },
        '/alias/fy',
      ),
    ).toBeUndefined();
  });

  test('refuses a writable client or any writable ancestor, including an ACL write grant', async () => {
    for (const path of ['/installed/fy', '/installed', '/']) {
      const { fs, writable } = installed();
      writable.add(path);
      expect(await bindProgram(fs, '/installed/fy')).toBeUndefined();
    }
  });

  test('S2: NixOS binds and verifies without /usr/bin/stat or any external stat executable', async () => {
    const { fs, files } = installed();
    files.delete('/usr/bin/stat');
    const bound = await bindProgram(fs, '/installed/fy');
    expect(bound?.program).toBe('/installed/fy');
    expect(await bound?.verify()).toBe(true);
    expect(bound?.check.argv.join(' ')).not.toContain('/usr/bin/stat');
  });

  test('refuses a same-user readonly file (its owner can chmod it) and a group writable ancestor', async () => {
    const { fs, files } = installed();
    files.get('/installed/fy')!.owner = 1000;
    expect(await bindProgram(fs, '/installed/fy')).toBeUndefined();
    files.get('/installed/fy')!.owner = 0;
    files.get('/installed')!.mode = 0o775;
    expect(await bindProgram(fs, '/installed/fy')).toBeUndefined();
  });

  test('allows a root-owned sticky Nix-store ancestor only when the pane user cannot write there', async () => {
    const { fs, files, writable } = installed();
    files.get('/installed')!.mode = 0o1775;
    expect((await bindProgram(fs, '/installed/fy'))?.program).toBe('/installed/fy');
    writable.add('/installed');
    expect(await bindProgram(fs, '/installed/fy')).toBeUndefined();
  });

  test('a changed identity during the bind or an unreadable chain proves nothing', async () => {
    const { fs } = installed();
    let looks = 0;
    expect(
      await bindProgram(
        {
          ...fs,
          identity: async path => {
            const found = await fs.identity(path);
            if (path === '/installed/fy' && ++looks > 1 && found) return { ...found, inode: 99n };
            return found;
          },
        },
        '/installed/fy',
      ),
    ).toBeUndefined();
    expect(
      await bindProgram(
        {
          ...fs,
          writable: async () => {
            throw new Error('unreadable');
          },
        },
        '/installed/fy',
      ),
    ).toBeUndefined();
  });

  test('a real agent-writable temporary client is refused', async () => {
    const parent = await folder();
    await writeFile(`${parent}/fy`, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(await bindProgram(disk, `${parent}/fy`)).toBeUndefined();
  });

  test('requireProof distinguishes absence, failed trust, and filesystem errors at the real binding boundary', async () => {
    const { fs, writable } = installed();
    const strict = { requireProof: true };
    expect((await bindProgram(fs, '/installed/fy', undefined, strict))?.program).toBe('/installed/fy');
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const absentFs = {
      ...fs,
      realpath: async () => {
        throw missing;
      },
    };
    expect(await bindProgram(absentFs, '/missing/gjs', undefined, strict)).toBeUndefined();
    // A dangling symlink is present even though realpath answers ENOENT.
    await expect(bindProgram(absentFs, '/installed/fy', undefined, strict)).rejects.toBe(missing);
    writable.add('/installed/fy');
    await expect(bindProgram(fs, '/installed/fy', undefined, strict)).rejects.toThrow('Cannot prove');
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    for (const code of ['EACCES', 'EIO', 'ELOOP', 'ENOTDIR']) {
      const error = Object.assign(new Error(code), { code });
      await expect(
        bindProgram(
          {
            ...fs,
            realpath: async () => {
              throw error;
            },
          },
          '/installed/fy',
          undefined,
          strict,
        ),
      ).rejects.toBe(error);
    }
    await expect(
      bindProgram(
        {
          ...absentFs,
          identity: async () => {
            throw denied;
          },
        },
        '/missing/gjs',
        undefined,
        strict,
      ),
    ).rejects.toBe(denied);
    writable.clear();
    await expect(
      bindProgram(
        {
          ...fs,
          writable: async () => {
            throw denied;
          },
        },
        '/installed/fy',
        undefined,
        strict,
      ),
    ).rejects.toBe(denied);
    let looks = 0;
    await expect(
      bindProgram(
        {
          ...fs,
          realpath: async path => {
            if (++looks > 1) throw missing;
            return path;
          },
        },
        '/installed/fy',
        undefined,
        strict,
      ),
    ).rejects.toBe(missing);
  });

  test('R1: the running daemon trusts its own user-owned ~/.local/bin sibling, bound to identity', async () => {
    const { fs, files, writable } = installed();
    const local = '/home/owner/.local/bin';
    for (const path of ['/home', '/home/owner', '/home/owner/.local', local]) {
      files.set(path, { ...files.get('/installed')!, owner: 1000 });
      writable.add(path);
    }
    files.set(`${local}/fy`, { ...files.get('/installed/fy')!, owner: 1000 });
    files.set(`${local}/fyd`, { ...files.get('/installed/fy')!, inode: 77n, owner: 1000 });
    writable.add(`${local}/fy`);
    const bound = await bindProgram(fs, `${local}/fy`, {
      executable: `${local}/fyd`,
      client: 'fy',
      daemon: 'fyd',
    });
    expect(bound?.program).toBe(`${local}/fy`);
    expect(await bound?.verify()).toBe(true);
    files.get(`${local}/fy`)!.mtimeNs += 1n;
    expect(await bound?.verify()).toBe(false);
    expect(await bindProgram(fs, `${local}/fy`)).toBeUndefined();
  });

  test('R2: a bound system gh rejects replacement and same-second same-size edits', async () => {
    const { fs, files } = installed();
    files.set('/installed/gh', { ...files.get('/installed/fy')! });
    const bound = await bindProgram(fs, '/installed/gh');
    expect(await bound?.verify()).toBe(true);
    files.get('/installed/gh')!.mtimeNs += 1n;
    expect(await bound?.verify()).toBe(false);
  });

  test('R2 portability: user-owned package-manager installs are identity-bound, never arbitrary symlink targets', async () => {
    for (const prefix of ['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew']) {
      const { fs, files, writable } = installed();
      const named = `${prefix}/bin/gh`;
      const real = `${prefix}/Cellar/gh/1/bin/gh`;
      files.set(real, { ...files.get('/installed/fy')!, owner: 1000 });
      writable.add(real);
      const brew = { ...fs, realpath: async (path: string) => (path === named ? real : path) };
      const bound = await bindProgram(brew, named);
      expect(bound?.program).toBe(real);
      expect(await bound?.verify()).toBe(true);
      files.get(real)!.mtimeNs += 1n;
      expect(await bound?.verify()).toBe(false);
      files.set('/tmp/project/gh', { ...files.get(real)! });
      expect(
        await bindProgram({ ...brew, realpath: async path => (path === named ? '/tmp/project/gh' : path) }, named),
      ).toBeUndefined();
    }
  });
});

describe('checkDirectory', () => {
  test('answers the real path of a directory', async () => {
    const parent = await folder();
    await mkdir(`${parent}/work`);

    expect(await checkDirectory(disk, `${parent}/work`)).toEqual({ ok: true, value: { realPath: `${parent}/work` } });
  });

  test('resolves a link and trims what the client typed', async () => {
    const parent = await folder();
    await mkdir(`${parent}/work`);
    await symlink(`${parent}/work`, `${parent}/alias`);

    expect(await checkDirectory(disk, `  ${parent}/alias  `)).toEqual({
      ok: true,
      value: { realPath: `${parent}/work` },
    });
  });

  test('refuses a relative path rather than resolving it against the daemon', async () => {
    expect(await checkDirectory(disk, 'work')).toEqual({
      ok: false,
      error: { reason: 'not_absolute', message: 'session working directory must be absolute: "work"' },
    });
  });

  test('refuses a path that does not exist, here, where the client still sees it', async () => {
    const parent = await folder();

    expect(await checkDirectory(disk, `${parent}/missing`)).toEqual({
      ok: false,
      error: { reason: 'not_a_directory', message: `session working directory is not a directory: ${parent}/missing` },
    });
  });

  test('refuses a file, and a link to a file', async () => {
    const parent = await folder();
    await writeFile(`${parent}/file`, 'x');
    await symlink(`${parent}/file`, `${parent}/alias`);

    for (const path of [`${parent}/file`, `${parent}/alias`])
      expect(await checkDirectory(disk, path)).toEqual({
        ok: false,
        error: {
          reason: 'not_a_directory',
          message: `session working directory is not a directory: ${path}`,
          present: true,
        },
      });
  });

  test('creates nothing', async () => {
    const parent = await folder();
    await checkDirectory(disk, `${parent}/new/deeper`);

    expect(await Bun.file(`${parent}/new`).exists()).toBe(false);
  });
});

describe('TT kernel.paths.checkDirectory is gated by permissions.checkDirectory', () => {
  const base = {
    home: () => '/h',
    checkDirectory: async () => ({ ok: true as const, value: { realPath: '/x' } }),
    bindDirectory: async () => ({
      ok: true as const,
      value: { realPath: '/x', insideStateHome: false, verify: async () => ({ ok: true as const, value: undefined }) },
    }),
    stateHomeHolding: async () => undefined,
    bindProgram: async () => undefined,
    which: async () => undefined,
    locate: async () => ({ kind: 'absent' as const }),
    whichFor: async () => ({ kind: 'unprovable' as const }),
  };

  test('a declared plugin is answered; an undeclared one is refused naming the plugin', async () => {
    expect(await gatedPaths('ferrets', true, base).checkDirectory('/x')).toEqual({
      ok: true,
      value: { realPath: '/x' },
    });
    await expect(gatedPaths('stranger', false, base).checkDirectory('/home/me/.ssh')).rejects.toThrow(
      'stranger did not declare permissions.checkDirectory',
    );
    expect(gatedPaths('stranger', false, base).home()).toBe('/h');
  });

  test('the test host mirrors the real host: only a manifest that declares it can probe', async () => {
    const seen: Record<string, () => Promise<unknown>> = {};
    const half = (id: string, checkDirectory?: true) =>
      implementDaemon(
        definePlugin({
          id,
          title: id,
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          ...(checkDirectory === undefined ? {} : { permissions: { checkDirectory } }),
        }),
        {
          build: ctx => {
            seen[id] = () => ctx.kernel.paths.checkDirectory('/work/a');
            return {};
          },
        },
      );
    const host = await testHost({
      plugins: [half('declared', true), half('undeclared')],
      directories: { '/work/a': '/real/a' },
    });
    expect(await seen.declared?.()).toEqual({ ok: true, value: { realPath: '/real/a' } });
    await expect(seen.undeclared?.() ?? Promise.resolve()).rejects.toThrow(
      'undeclared did not declare permissions.checkDirectory',
    );
    await host.stop();
  });
  test('the REAL host hands a plugin the gated paths: a declared one probes, an undeclared one is refused', async () => {
    const seen: Record<string, () => Promise<unknown>> = {};
    const half = (id: string, checkDirectory?: true) =>
      implementDaemon(
        definePlugin({
          id,
          title: id,
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          ...(checkDirectory === undefined ? {} : { permissions: { checkDirectory } }),
        }),
        {
          build: ({ kernel }) => {
            seen[id] = () => kernel.paths.checkDirectory('/');
            return {};
          },
        },
      );
    const root = await mkdtemp(`${tmpdir()}/paths-real-host-`);
    const home = `${root}/home`;
    const outcome = await bootHost({
      home,
      version: '5.0.0',
      adapters: {
        ...realAdapters(home, () => {}, { binary: 'fy' }),
        clock: fixedClock(),
        homeLock: async () => ({ release: async () => {} }),
      },
      implementations: [half('declared', true), half('undeclared')],
    });
    try {
      if (outcome.kind !== 'running') throw new Error(outcome.sentence);
      expect(await seen.declared?.()).toMatchObject({ ok: true });
      await expect(seen.undeclared?.() ?? Promise.resolve()).rejects.toThrow(
        'undeclared did not declare permissions.checkDirectory',
      );
    } finally {
      if (outcome.kind === 'running') await outcome.host.stop();
      await rm(root, { recursive: true, force: true });
    }
  });
});
