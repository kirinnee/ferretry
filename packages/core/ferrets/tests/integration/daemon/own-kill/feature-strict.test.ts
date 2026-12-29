import { afterEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeHostFacts, undeclaredHostFacts } from '../../../../../kernel/host/adapters/host-facts.ts';
import { nodeFs } from '../../../../../kernel/host/adapters/node-fs.ts';
import { launchGuardFor } from '../../../../../kernel/host/adapters/launch-guard.ts';
import { rootsPortFor } from '../../../../../kernel/host/roots.ts';
import feature from '../../../../daemon/features/own-kill.feature.ts';
import { OWN_KILL_PAIR, ownKillNames } from '../../../../daemon/lib/own-kill/parts.ts';
import manifest from '../../../../manifest.ts';

/**
 * The FEATURE itself, built with a kernel as strict as the real one: the roots Ferrets' own manifest names and the host facts only
 * when Ferrets' own manifest declares them. A fake client lookup once hid that the real kernel refused the part its answer.
 */
const cleanup: string[] = [];
afterEach(async () => {
  for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true });
});

async function folderAfterBoot(
  declared: boolean,
  which?: (name: string) => Promise<string | undefined>,
): Promise<string[]> {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-own-feature-`));
  cleanup.push(parent);
  const home = `${parent}/home`;
  const beside = `${parent}/install`;
  await mkdir(`${home}/state/ferrets/agent-homes`, { recursive: true, mode: 0o700 });
  await mkdir(beside);
  await writeFile(`${beside}/fz`, '#!/bin/sh\n');
  await chmod(`${beside}/fz`, 0o755);
  const guard = launchGuardFor({
    home,
    binary: 'fz',
    environment: { PATH: '/usr/bin:/bin' },
    program: { argv0: `${beside}/fzd`, execPath: `${beside}/fzd` },
    main: '/$bunfs/root/fzd',
  });
  const base = nodeHostFacts({ launchGuard: guard });
  const hostFacts = declared ? base : undeclaredHostFacts('ferrets', base);
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'ferrets', worktrees: `${parent}/worktrees` },
    manifest.permissions.roots,
    () => undefined,
  );
  const said: string[] = [];
  const late: Record<string, { refresh(): Promise<void> }> = {};
  const f = {
    kernel: {
      roots,
      hostFacts,
      ...(which === undefined ? {} : { paths: { which } }),
      identity: { binaries: { client: 'fz' } },
    },
    log: { warn: (message: string, fields: unknown) => said.push(`${message} ${JSON.stringify(fields)}`) },
    late,
    service: { effectiveLimits: async () => ({ enabled: false }) },
  };
  feature.register(f as never);
  await late.ownKill?.refresh();
  const folder = await findFolder(home);
  if (folder === undefined)
    throw new Error(
      `no own-kill folder under ${home}: ${said.join(' | ')} | tree: ${(await readdir(home, { recursive: true })).join(' ')}`,
    );
  // The boot also refreshes by itself: a half-written temporary file of that other writer is not a program of the folder.
  return (await readdir(folder)).filter(name => !name.startsWith('.')).sort();
}

async function findFolder(home: string): Promise<string | undefined> {
  for (const candidate of [`${home}/state/ferrets/agent-homes/own-kill`]) {
    try {
      await readFile(`${candidate}/${OWN_KILL_PAIR[0]}`);
      return candidate;
    } catch {
      /* try the next place */
    }
  }
  return undefined;
}

describe('the own-kill feature under the real kernel gates (Ferrets’ own manifest)', () => {
  it('declares what the third file needs: the host facts', () => {
    expect(manifest.permissions.hostFacts).toBe(true);
  });

  it("a compiled daemon with its client beside it: the folder holds the pair and the client's file", async () => {
    expect(await folderAfterBoot(true)).toEqual([...ownKillNames('fz')].sort());
  });

  it('where a real direnv is, the folder also holds ours; a look that fails counts as none', async () => {
    const found = async (name: string) => (name === 'direnv' ? '/opt/direnv/bin/direnv' : undefined);
    expect(await folderAfterBoot(true, found)).toEqual([...ownKillNames('fz'), 'direnv'].sort());
    expect(await folderAfterBoot(true, async () => undefined)).toEqual([...ownKillNames('fz')].sort());
    const broken = async (): Promise<string | undefined> => {
      throw new Error('no look');
    };
    expect(await folderAfterBoot(true, broken)).toEqual([...ownKillNames('fz')].sort());
  });

  it('a plugin that declared no host facts is refused them: the pair only, and no failed start', async () => {
    expect(await folderAfterBoot(false)).toEqual([...OWN_KILL_PAIR].sort());
  });
});
