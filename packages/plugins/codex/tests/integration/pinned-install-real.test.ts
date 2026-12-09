import { createHash } from 'node:crypto';
import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickRelease } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { bunSpawn } from '../../../../core/kernel/host/adapters/process.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { CODEX_RELEASES, CODEX_TRIPLES, CODEX_VERSION } from '../../daemon/lib/release.ts';
import { pinnedCodexPath, pinnedLaunchPrefix } from '../../daemon/lib/pinned.ts';
import { codexInstallKit } from '../../daemon/lib/runtimes-kit/install.ts';
import { locateCodex, parseCodexVersion } from '../../daemon/lib/index.ts';

/**
 * The pinned Codex install against the REAL thing: the production roots over a real folder, the production spawn adapter and
 * the real system `tar`, with a tarball in the real layout (`vendor/<triple>/bin/codex`, `codex-path/rg`, ...) whose program is
 * a script that prints the pinned version. Only the registry is faked. No sign-in, no real network.
 */
const parents: string[] = [];
afterAll(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function run(program: string, args: readonly string[]): Promise<Uint8Array> {
  const child = Bun.spawn([program, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, , code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${program} failed`);
  return new Uint8Array(out);
}

/** The pinned releases with this machine's one replaced by the synthetic tarball (so the test runs on any supported host). */
async function world(printed: string = CODEX_VERSION) {
  const uname = new TextDecoder().decode(await run('uname', ['-sm']));
  const real = pickRelease(uname, CODEX_RELEASES);
  if (real === undefined) return undefined;
  const triple = CODEX_TRIPLES[real.target] as string;
  const parent = await mkdtemp(join(tmpdir(), 'fy-codex-pin-'));
  parents.push(parent);
  const tree = join(parent, 'tree/package/vendor', triple);
  await mkdir(join(tree, 'bin'), { recursive: true });
  await mkdir(join(tree, 'codex-path'), { recursive: true });
  await writeFile(join(tree, 'bin/codex'), `#!/bin/sh\necho "codex-cli ${printed}"\n`);
  await writeFile(join(tree, 'codex-path/rg'), '#!/bin/sh\necho rg\n');
  await chmod(join(tree, 'bin/codex'), 0o755);
  await chmod(join(tree, 'codex-path/rg'), 0o755);
  const archive = await run('tar', ['-czf', '-', '-C', join(parent, 'tree'), 'package']);
  const releases = CODEX_RELEASES.map(release =>
    release.target === real.target
      ? { ...release, bytes: archive.byteLength, sha256: createHash('sha256').update(archive).digest('hex') }
      : release,
  );
  const home = join(parent, 'home');
  // The kernel makes each internal root's base at boot, private.
  await mkdir(join(home, 'state/codex/downloads'), { recursive: true, mode: 0o700 });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'codex', worktrees: `${home}-w` },
    ['downloads'],
    () => undefined,
  );
  const spawn = bunSpawn({ PATH: process.env.PATH ?? '' }, () => undefined, {}, { PATH: process.env.PATH ?? '' });
  const kernel = {
    fetch: { request: async () => new Response(archive as unknown as BodyInit) },
    roots,
    spawn,
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  const version = async (path: string) => {
    const out = await spawn.run(path, ['--version'], { sealed: true }).catch(() => undefined);
    return out === undefined ? undefined : parseCodexVersion(`${out.stdout}\n${out.stderr}`);
  };
  return { kernel, version, releases, downloads: join(home, 'state/codex/downloads'), triple };
}

describe('the pinned Codex install, for real', () => {
  test('tick: it installs, is found as the pinned copy, runs, and leaves only the live install behind', async () => {
    const w = await world();
    if (w === undefined) return;
    const { installer } = codexInstallKit(w.kernel, w.version, w.releases);
    expect(await installer.installed()).toBeUndefined();
    expect(await installer.run()).toEqual({ installed: true });
    const path = (await installer.installed()) as string;
    const folder = (await readdir(join(w.downloads, 'codex'))).find(name => name !== 'current') as string;
    expect(folder.startsWith(`${CODEX_VERSION}-`)).toBe(true);
    expect(path).toBe(join(w.downloads, `codex/${folder}/vendor/${w.triple}/bin/codex`));
    expect((await stat(path)).mode & 0o111).not.toBe(0);
    expect((await readdir(join(w.downloads, 'codex'))).toSorted()).toEqual([folder, 'current']);
    expect(await w.version(path)).toBe(CODEX_VERSION);
    // Discovery picks it ahead of PATH, and a launch puts its codex-path first.
    const located = await locateCodex(
      { searchPaths: [] },
      { resolve: async () => '/usr/bin/codex', runnable: async () => false },
      '/h',
      [],
      async () => await pinnedCodexPath(w.kernel),
    );
    expect(located).toMatchObject({ outcome: 'located', path, rule: 'pinned copy' });
    expect(pinnedLaunchPrefix(path).at(-1)).toBe(join(w.downloads, `codex/${folder}/vendor/${w.triple}/codex-path`));
    // A second install keeps the first as the previous generation (wrappers baked at boot and running ferrets still point into it).
    expect(await installer.run()).toEqual({ installed: true });
    const second = (await readdir(join(w.downloads, 'codex'))).filter(name => name !== 'current');
    expect(second).toHaveLength(2);
    expect(second).toContain(folder);
    const newest = second.find(name => name !== folder) as string;
    // A third install sweeps the first and keeps the second as the previous generation.
    expect(await installer.run()).toEqual({ installed: true });
    const third = (await readdir(join(w.downloads, 'codex'))).filter(name => name !== 'current');
    expect(third).toHaveLength(2);
    expect(third).toContain(newest);
    expect(third).not.toContain(folder);
  });

  test('a program that prints another version is refused: nothing is found and no folder stays', async () => {
    const w = await world('0.0.1');
    if (w === undefined) return;
    const { installer } = codexInstallKit(w.kernel, w.version, w.releases);
    const done = await installer.run();
    expect(done.installed).toBe(false);
    expect(await installer.installed()).toBeUndefined();
    expect(await readdir(join(w.downloads, 'codex'))).toEqual([]);
  });
});
