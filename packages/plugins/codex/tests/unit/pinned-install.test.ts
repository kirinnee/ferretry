import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { PinnedRelease } from '@ferretry/core-ferrets/contract';
import { CODEX_RELEASES, CODEX_TRIPLES, CODEX_VERSION } from '../../daemon/lib/release.ts';
import {
  codexPathDirectory,
  installPinnedCodex,
  pinnedCodexPath,
  pinIsStale,
  verifiedPinnedCodexPath,
  pinnedLaunchPrefix,
} from '../../daemon/lib/pinned.ts';
import { codexInstallKit } from '../../daemon/lib/runtimes-kit/install.ts';
import { locateCodex } from '../../daemon/lib/index.ts';

const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
const archive = new TextEncoder().encode('synthetic codex platform tarball');
const TRIPLE = CODEX_TRIPLES['linux-x64'] as string;
const CURRENT = '/downloads/codex/current';
/** An install folder that was there before the test's install. */
const OLD = `${CODEX_VERSION}-aaaaaaaaaaaaaaaa`;
const binaryOf = (folder: string) => `/downloads/codex/${folder}/vendor/${TRIPLE}/bin/codex`;
const BINARY = binaryOf(OLD);
const NEW_BINARY = new RegExp(
  `^/downloads/codex/${CODEX_VERSION.replaceAll('.', '\\.')}-[0-9a-f]{16}/vendor/${TRIPLE}/bin/codex$`,
  'u',
);
const tiny = (target: string): PinnedRelease => ({
  target,
  url: `https://registry.npmjs.org/@openai/codex/-/codex-${CODEX_VERSION}-${target}.tgz`,
  bytes: archive.byteLength,
  sha256: createHash('sha256').update(archive).digest('hex'),
});
const releases = TARGETS.map(tiny);

interface Options {
  served?: Uint8Array;
  uname?: string;
  /** An install already published before the test's. */
  existing?: boolean;
  /** What the tar listing says is in the archive. */
  listing?: readonly string[];
}

function world(options: Options = {}) {
  /** Every file and its text; a tree file has none. */
  const files = new Map<string, string>();
  const folders = new Set<string>();
  if (options.existing === true) {
    files.set(BINARY, '');
    files.set(CURRENT, `${OLD}\n`);
    folders.add(`/downloads/codex/${OLD}`);
  }
  const spawned: { program: string; args: readonly string[] }[] = [];
  const removed: string[] = [];
  const downloads = {
    resolve: (relative: string) => ({ ok: true as const, value: `/downloads/${relative}` }),
    makeDirectory: async (path: string) => {
      folders.add(path);
    },
    publish: async (path: string, bytes: Uint8Array) => {
      files.set(path, new TextDecoder().decode(bytes));
      return { outcome: 'published' as const };
    },
    readText: async (path: string) => {
      const text = files.get(path);
      if (text === undefined) throw new Error('ENOENT');
      return text;
    },
    list: async (path: string) => [
      ...new Set(
        [...files.keys(), ...folders]
          .filter(name => name.startsWith(`${path}/`))
          .map(name => name.slice(path.length + 1).split('/')[0] as string),
      ),
    ],
    lstat: async (path: string) =>
      files.has(path) ? { kind: 'file' as const } : folders.has(path) ? { kind: 'directory' as const } : undefined,
    remove: async (path: string) => {
      removed.push(path);
      for (const file of [...files.keys()]) if (file === path || file.startsWith(`${path}/`)) files.delete(file);
      for (const folder of [...folders]) if (folder === path || folder.startsWith(`${path}/`)) folders.delete(folder);
    },
  };
  const names = options.listing ?? [`package/vendor/${TRIPLE}/bin/codex`, `package/vendor/${TRIPLE}/codex-path/rg`];
  const kernel = {
    fetch: { request: async () => new Response((options.served ?? archive) as unknown as BodyInit) },
    roots: { root: () => downloads },
    spawn: {
      run: async (program: string, args: readonly string[]) => {
        spawned.push({ program, args });
        return { exitCode: 0, signal: null, stdout: options.uname ?? 'Linux x86_64\n', stderr: '' };
      },
      runBytes: async (program: string, args: readonly string[]) => {
        spawned.push({ program, args });
        const text = (lines: readonly string[]) => new TextEncoder().encode(lines.join('\n') + '\n');
        const done = (stdout: Uint8Array) => ({
          exitCode: 0,
          signal: null,
          stdout,
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        });
        if (args[0] === '-tzf') return done(text(names));
        if (args[0] === '-tvzf') return done(text(names.map(name => `-rwxr-xr-x 0/0 9 2026-01-01 00:00 ${name}`)));
        const into = args[args.indexOf('-C') + 1] as string;
        for (const name of names) files.set(`${into}/${name.split('/').slice(1).join('/')}`, '');
        return done(new Uint8Array());
      },
    },
  } as unknown as KernelPorts;
  return { kernel, files, folders, spawned, removed, downloads };
}

describe('the pinned Codex release', () => {
  test('it pins every machine kind from the npm registry with a size and a SHA-256, and a triple for each', () => {
    expect(CODEX_RELEASES.map(release => release.target).toSorted()).toEqual(TARGETS);
    for (const release of CODEX_RELEASES) {
      expect(release.url).toBe(
        `https://registry.npmjs.org/@openai/codex/-/codex-${CODEX_VERSION}-${release.target}.tgz`,
      );
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(release.bytes).toBeGreaterThan(1_000_000);
      expect(CODEX_TRIPLES[release.target]).toMatch(/^(x86_64|aarch64)-(unknown-linux-musl|apple-darwin)$/u);
    }
  });
});

describe('installing the pinned Codex', () => {
  test('a verified tarball is unpacked as a tree into a new folder, checked, and only then published', async () => {
    const w = world();
    let seenDuringCheck: string | undefined = 'not asked';
    const done = await installPinnedCodex(
      w.kernel,
      {
        accept: async path => {
          // While the program is being checked nothing names the new folder yet.
          seenDuringCheck = w.files.get(CURRENT);
          return NEW_BINARY.test(path) && w.files.has(path);
        },
        refusal: 'no',
      },
      releases,
    );
    expect(done.installed).toBe(true);
    if (!done.installed) return;
    expect(done.binary).toMatch(NEW_BINARY);
    expect(seenDuringCheck).toBeUndefined();
    expect(w.files.get(CURRENT)).toBe(`${done.binary.split('/')[3]}\n`);
    const tar = w.spawned.find(call => call.args[0] === '-xzf');
    expect(tar?.program).toBe('tar');
    expect(tar?.args).toContain(`package/vendor/${TRIPLE}`);
    expect(tar?.args).toContain('--strip-components=1');
    expect(new Set(w.spawned.map(call => call.program))).toEqual(new Set(['uname', 'tar']));
  });

  test('a second install replaces the first and keeps it one generation; a third sweeps it', async () => {
    const w = world({ existing: true });
    const done = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(done.installed).toBe(true);
    expect(w.files.get(CURRENT)).not.toBe(`${OLD}\n`);
    expect(w.files.has(BINARY)).toBe(true);
    const third = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(third.installed).toBe(true);
    expect(w.folders.has(`/downloads/codex/${OLD}`)).toBe(false);
    expect(w.files.has(BINARY)).toBe(false);
  });

  test('a program that does not report the pinned version is never published: the new folder goes and the old install stays', async () => {
    const w = world({ existing: true });
    const done = await installPinnedCodex(
      w.kernel,
      { accept: async () => false, refusal: 'it does not run here' },
      releases,
    );
    expect(done).toEqual({ installed: false, sentence: 'it does not run here' });
    expect(w.files.get(CURRENT)).toBe(`${OLD}\n`);
    expect(w.files.has(BINARY)).toBe(true);
    expect(w.removed).toHaveLength(1);
    expect([...w.files.keys()].filter(path => !path.includes(OLD) && path !== CURRENT)).toEqual([]);
  });

  test('a tarball with one flipped byte is refused before tar runs', async () => {
    const flipped = new Uint8Array(archive);
    flipped[3] = (flipped[3] ?? 0) ^ 1;
    const w = world({ served: flipped });
    const done = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(done.installed).toBe(false);
    expect(w.spawned.map(call => call.program)).toEqual(['uname']);
    expect(w.files.has(CURRENT)).toBe(false);
  });

  test('a machine with no pinned release gets a sentence and nothing is downloaded', async () => {
    const w = world({ uname: 'FreeBSD amd64\n' });
    const done = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(done.installed).toBe(false);
    expect(w.spawned.map(call => call.program)).toEqual(['uname']);
  });

  test('an archive whose binary is not where the pin says leaves nothing installed', async () => {
    const w = world({ listing: [`package/vendor/${TRIPLE}/codex-path/rg`] });
    const done = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(done.installed).toBe(false);
    expect(w.files.has(CURRENT)).toBe(false);
    expect(w.files.size).toBe(0);
  });
});

describe('finding the pinned Codex', () => {
  test('it is a look at the pointer and the file, which runs nothing', async () => {
    const w = world({ existing: true });
    expect(await pinnedCodexPath(w.kernel)).toBe(BINARY);
    expect(w.spawned).toEqual([]);
    expect(await pinnedCodexPath(world().kernel)).toBeUndefined();
  });
  test('a pointer to a folder of another release, or to nothing sensible, finds nothing', async () => {
    const other = world({ existing: true });
    other.files.set(CURRENT, '9.9.9-aaaaaaaaaaaaaaaa\n');
    expect(await pinnedCodexPath(other.kernel)).toBeUndefined();
    const odd = world({ existing: true });
    odd.files.set(CURRENT, '../../etc\n');
    expect(await pinnedCodexPath(odd.kernel)).toBeUndefined();
  });
});

describe('after a pin bump', () => {
  const OLDER = 'aaaaaaaaaaaaaaaa';
  const older = () => {
    const w = world({ existing: true });
    w.files.delete(BINARY);
    w.folders.delete(`/downloads/codex/${OLD}`);
    const folder = `0.0.1-${OLDER}`;
    w.files.set(CURRENT, `${folder}\n`);
    w.files.set(`/downloads/codex/${folder}/vendor/${TRIPLE}/bin/codex`, '');
    return { w, binary: `/downloads/codex/${folder}/vendor/${TRIPLE}/bin/codex` };
  };
  test('the older verified copy is still found, so Codex never reads as not installed, but it is not the current pin', async () => {
    const { w, binary } = older();
    expect(await verifiedPinnedCodexPath(w.kernel)).toBe(binary);
    expect(await pinnedCodexPath(w.kernel)).toBeUndefined();
    expect(await pinIsStale(w.kernel)).toBe(true);
  });
  test('the installer answers installed from the older verified copy, so a bump never reads Codex as missing', async () => {
    const { w, binary } = older();
    const { installer } = codexInstallKit(w.kernel, async () => CODEX_VERSION, releases);
    expect(await installer.installed()).toBe(binary);
    expect(w.spawned).toEqual([]);
  });
  test('a refresh install keeps the previous folder, which running ferrets and baked wrappers still point into; the next install sweeps it', async () => {
    const { w } = older();
    const previous = '/downloads/codex/0.0.1-' + OLDER;
    const first = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(first.installed).toBe(true);
    expect(w.folders.has(previous) || w.files.has(`${previous}/vendor/${TRIPLE}/bin/codex`)).toBe(true);
    expect(w.removed).not.toContain(previous);
    const second = await installPinnedCodex(w.kernel, { accept: async () => true, refusal: 'no' }, releases);
    expect(second.installed).toBe(true);
    expect(w.files.has(`${previous}/vendor/${TRIPLE}/bin/codex`)).toBe(false);
  });
  test('a machine that never installed Codex still answers not installed and downloads nothing', async () => {
    const w = world();
    const { installer } = codexInstallKit(w.kernel, async () => CODEX_VERSION, releases);
    expect(await installer.installed()).toBeUndefined();
    expect(w.spawned).toEqual([]);
  });
  test('the current pin is found by both and is not stale', async () => {
    const w = world({ existing: true });
    expect(await verifiedPinnedCodexPath(w.kernel)).toBe(BINARY);
    expect(await pinIsStale(w.kernel)).toBe(false);
    expect(await pinIsStale(world().kernel)).toBe(false);
  });
});

describe('launching the pinned Codex', () => {
  test('its codex-path folder goes first on PATH so rg and the code-mode host are found', () => {
    expect(codexPathDirectory(BINARY)).toBe(`/downloads/codex/${OLD}/vendor/${TRIPLE}/codex-path`);
    expect(pinnedLaunchPrefix(BINARY)).toEqual([
      'sh',
      '-c',
      'PATH="$1${PATH:+:$PATH}"; export PATH; shift; exec "$@"',
      'sh',
      `/downloads/codex/${OLD}/vendor/${TRIPLE}/codex-path`,
    ]);
  });
  test('a copy that is not the pinned one gets no prefix', () => {
    expect(pinnedLaunchPrefix('/usr/bin/codex')).toEqual([]);
  });
});

describe('where Codex is, with a pinned copy', () => {
  const executables = (runnable: readonly string[], onPath?: string) => ({
    resolve: async () => onPath,
    runnable: async (path: string) => runnable.includes(path),
  });
  const pinned = async () => BINARY;
  test('the pinned copy comes after what the operator named and before PATH', async () => {
    expect(await locateCodex({ searchPaths: [] }, executables([], '/usr/bin/codex'), '/h', [], pinned)).toEqual({
      outcome: 'located',
      path: BINARY,
      rule: 'pinned copy',
      declaredBy: 'the copy Ferretry installed',
    });
    expect(
      await locateCodex({ searchPaths: ['/a'] }, executables(['/a/codex'], '/usr/bin/codex'), '/h', [], pinned),
    ).toMatchObject({ path: '/a/codex', rule: 'extra search path' });
    expect(
      await locateCodex({ binary: '/b/codex', searchPaths: [] }, executables(['/b/codex']), '/h', [], pinned),
    ).toMatchObject({ path: '/b/codex', rule: 'explicit override' });
  });
  test('with nothing pinned PATH still decides', async () => {
    expect(
      await locateCodex({ searchPaths: [] }, executables([], '/usr/bin/codex'), '/h', [], async () => undefined),
    ).toMatchObject({ path: '/usr/bin/codex', rule: 'inherited environment' });
  });
});

describe('the Codex installer the kit offers Runtimes', () => {
  const kit = (w: ReturnType<typeof world>, version: string | undefined = CODEX_VERSION) =>
    codexInstallKit(w.kernel, async () => version, releases);
  test('it says what, from where and how big, with the pinned version', () => {
    const { installer } = kit(world());
    expect(installer.command).toContain(CODEX_VERSION);
    expect(installer.command).toContain('registry.npmjs.org');
    expect(installer.command).toMatch(/\d+ MB/u);
  });
  test('it names the command a person can run by hand for the same pinned version, which is not the download line', () => {
    const { installer } = kit(world());
    expect(installer.manualCommand).toBe(`npm install -g @openai/codex@${CODEX_VERSION}`);
    expect(installer.manualCommand).not.toBe(installer.command);
  });
  test('run installs through the pinned archive and reports installed, and installed() then names the path', async () => {
    const w = world();
    const { installer } = kit(w);
    expect(await installer.installed()).toBeUndefined();
    expect(await installer.run()).toEqual({ installed: true });
    expect(await installer.installed()).toMatch(NEW_BINARY);
  });
  test('a program that prints another version is refused with a reason and nothing is installed', async () => {
    const w = world();
    const { installer } = kit(w, '0.0.1');
    const done = await installer.run();
    expect(done.installed).toBe(false);
    expect(done.reason).toContain(CODEX_VERSION);
    expect(await installer.installed()).toBeUndefined();
  });
  test('run never throws on an expected failure', async () => {
    const w = world({ served: new Uint8Array([1]) });
    const done = await kit(w).installer.run();
    expect(done.installed).toBe(false);
    expect(done.reason).toContain(`npm install -g @openai/codex@${CODEX_VERSION}`);
  });
});

describe('when the disk or the root misbehaves during an install', () => {
  const accept = { accept: async () => true, refusal: 'no' };

  test('a pointer that names a folder with no program in it finds nothing', async () => {
    const w = world({ existing: true });
    w.files.delete(BINARY);
    expect(await pinnedCodexPath(w.kernel)).toBeUndefined();
    expect(await verifiedPinnedCodexPath(w.kernel)).toBeUndefined();
  });

  test('a root that cannot place the pointer says so and downloads and unpacks nothing', async () => {
    const w = world();
    const resolve = w.downloads.resolve;
    w.downloads.resolve = (relative: string) =>
      relative === 'codex/current' ? ({ ok: false as const } as never) : resolve(relative);
    const done = await installPinnedCodex(w.kernel, accept, releases);
    expect(done).toEqual({ installed: false, sentence: 'The Codex install folder could not be placed.' });
    expect(w.spawned.map(call => call.program)).toEqual(['uname']);
    expect(w.files.size).toBe(0);
  });

  test.each([
    ['an error', new Error('disk is full'), 'disk is full'],
    ['something that is not an error', 'nope', 'Codex could not be installed.'],
  ])(
    'a folder that cannot be made (%s) is a sentence and leaves the install in use alone',
    async (_name, thrown, sentence) => {
      const w = world({ existing: true });
      w.downloads.makeDirectory = async () => {
        throw thrown;
      };
      const done = await installPinnedCodex(w.kernel, accept, releases);
      expect(done).toEqual({ installed: false, sentence });
      expect(w.files.get(CURRENT)).toBe(`${OLD}\n`);
    },
  );

  test.each([
    ['an error', new Error('rename failed'), 'rename failed'],
    ['something that is not an error', 42, 'Codex could not be installed.'],
  ])(
    'a publish that fails before the pointer moves (%s) abandons the new folder and keeps the old install',
    async (_name, thrown, sentence) => {
      const w = world({ existing: true });
      w.downloads.publish = async () => {
        throw thrown;
      };
      const done = await installPinnedCodex(w.kernel, accept, releases);
      expect(done).toEqual({ installed: false, sentence });
      expect(w.files.get(CURRENT)).toBe(`${OLD}\n`);
      expect(w.files.has(BINARY)).toBe(true);
      expect(w.removed).toHaveLength(1);
    },
  );

  test('a publish that throws only after the pointer moved still counts: the folder it names is kept and found', async () => {
    const w = world();
    const publish = w.downloads.publish;
    w.downloads.publish = async (path: string, bytes: Uint8Array) => {
      await publish(path, bytes);
      throw new Error('sync of the folder failed');
    };
    const done = await installPinnedCodex(w.kernel, accept, releases);
    expect(done.installed).toBe(true);
    if (!done.installed) return;
    expect(done.binary).toMatch(NEW_BINARY);
    expect(w.removed).toEqual([]);
  });

  test('a program that is gone by the time the install is read back is not reported as installed', async () => {
    const w = world();
    const done = await installPinnedCodex(
      w.kernel,
      {
        accept: async path => {
          w.files.delete(path);
          return true;
        },
        refusal: 'no',
      },
      releases,
    );
    expect(done).toEqual({ installed: false, sentence: 'The Codex release could not be unpacked.' });
  });
});

describe('the Codex installer when the root itself fails', () => {
  test('run reports the failure with the manual command instead of throwing', async () => {
    const w = world();
    w.kernel.roots.root = () => {
      throw new Error('no downloads root');
    };
    const done = await codexInstallKit(w.kernel, async () => CODEX_VERSION, releases).installer.run();
    expect(done).toEqual({
      installed: false,
      reason: `Codex ${CODEX_VERSION} could not be installed. Install it yourself: npm install -g @openai/codex@${CODEX_VERSION}`,
    });
  });
});
