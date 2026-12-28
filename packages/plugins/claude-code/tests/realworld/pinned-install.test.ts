/**
 * The REAL pinned install, on a clean throwaway HOME: the real registry, the real `tar`, the real kernel `downloads` root
 * and the real `claude --version`, with nothing signed in and no credential anywhere. It downloads ~200 MB, so it runs only
 * when `FY_REALWORLD_PINNED_CLAUDE` names a fresh empty folder to use as the machine (the folder is left for the caller to
 * delete). Without it the test is skipped, with the reason printed.
 */
import { describe, expect, test } from 'bun:test';
import { mkdir, readdir } from 'node:fs/promises';
import { bunSpawn } from '@ferretry/kernel/host';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { pinnedClaude } from '../../daemon/adapters/pinned-claude.ts';
import { locationSource } from '../../daemon/adapters/update-ports.ts';
import { CLAUDE_VERSION } from '../../daemon/lib/release.ts';

const machine = process.env['FY_REALWORLD_PINNED_CLAUDE'];
if (machine === undefined) console.log('skipped: FY_REALWORLD_PINNED_CLAUDE names no throwaway folder');

describe.skipIf(machine === undefined)('the pinned Claude Code install on a clean machine', () => {
  test('nothing is found before, the install runs, and the copy is then found as pinned and prints its version', async () => {
    const home = `${machine}/home`;
    // The daemon makes the plugin's empty `downloads` folder at boot; nothing else exists on this machine.
    await mkdir(`${home}/state/claude-code/downloads`, { recursive: true });
    expect(await readdir(`${home}/state/claude-code/downloads`)).toEqual([]);
    // PATH holds only the basics: no claude, no npm, no node.
    const spawn = bunSpawn({ PATH: '/usr/bin:/bin', HOME: `${machine}/user` });
    const kernel = {
      fetch: { request: async (url: string | URL, init?: RequestInit) => await fetch(url, init) },
      roots: rootsPortFor(
        nodeFs(() => 'r'),
        { home, plugin: 'claude-code', worktrees: `${home}-worktrees` },
        ['downloads'],
        () => undefined,
      ),
      spawn,
    } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
    const pinned = pinnedClaude(kernel, undefined, { now: () => Date.now() });
    const locate = () =>
      locationSource(
        spawn,
        () => undefined,
        { home: async () => `${machine}/user`, platform: async () => 'linux', stateHome: async () => '' },
        { path: pinned.located },
      ).locate();

    expect(await pinned.installer.installed()).toBeUndefined();
    expect(await locate()).toMatchObject({ outcome: 'absent' });

    const done = await pinned.installer.run();
    expect(done).toEqual({ installed: true });

    const path = (await pinned.installer.installed()) ?? '';
    expect(path).toContain(`/claude-code/${CLAUDE_VERSION}/package/claude`);
    expect(await locate()).toEqual({ outcome: 'located', path, rule: 'pinned copy', declaredBy: 'Ferretry install' });
    const version = await spawn.run(path, ['--version'], {});
    expect(version.stdout).toContain(CLAUDE_VERSION);
  }, 600_000);
});
