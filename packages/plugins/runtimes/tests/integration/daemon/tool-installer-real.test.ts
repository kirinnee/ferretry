/**
 * The tool installer composed over a REAL package-manager run: a stand-in `npm` (a small script in a temp folder) that
 * puts a `claude` program next to itself, started by the kernel's own `bunSpawn`, with the real command cache looking
 * on the real folder. What it pins is that the check after the manager ran is made from a fresh lookup of the real disk.
 */
import { afterEach, describe, it } from 'bun:test';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import should from 'should';
import { CommandCache } from '../../../daemon/adapters/command-cache.ts';
import { HostPlatform } from '../../../daemon/adapters/host-platform.ts';
import { toolInstaller } from '../../../daemon/adapters/tool-installer.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const OWNER: CallerGovernance = { governed: false, decide: () => ({ allowed: true, refusal: 'granted' as const }) };
const PATH = '/usr/bin:/bin';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function machine() {
  const bin = await realpath(await mkdtemp(`${tmpdir()}/fy-installer-`));
  roots.push(bin);
  const npm = join(bin, 'npm');
  // The stand-in manager: "installs" claude beside itself, and says what it was asked.
  await writeFile(
    npm,
    `#!/bin/sh\necho "npm $*"\nprintf '#!/bin/sh\\nexit 0\\n' > "${join(bin, 'claude')}"\nchmod 755 "${join(bin, 'claude')}"\n`,
  );
  await chmod(npm, 0o755);
  const commands = new CommandCache({ which: async name => Bun.which(name, { PATH: bin }) ?? undefined }, () =>
    Date.now(),
  );
  const spawn = bunSpawn({ PATH });
  const platform = new HostPlatform(() => spawn);
  return { bin, commands, platform, spawn };
}

describe('toolInstaller over a real manager run', () => {
  it('should run the manager, then find the tool it put on the real disk although "not found" was cached before', async () => {
    // Arrange
    const { bin, commands, platform, spawn } = await machine();
    const installer = toolInstaller({
      commands,
      kits: () => REAL_KITS,
      platform,
      spawn: () => spawn,
      clock: systemClock(),
    });
    await commands.prime(['claude', 'codex', 'npm', 'brew', 'apt-get']);
    await platform.prime();
    should(installer.plans(['claude'])[0]?.installed).equal(false);

    // Act
    const [outcome] = await installer.install({ harnesses: ['claude'] }, OWNER);

    // Assert
    should(outcome?.outcome).equal('installed');
    if (outcome?.outcome !== 'installed') return;
    should(outcome.path).equal(join(bin, 'claude'));
    should(outcome.output).eql(['npm install -g @anthropic-ai/claude-code']);
  });

  it('should say a daemon that gives no way to start a program could not start the manager', async () => {
    // Arrange
    const { commands, platform } = await machine();
    const installer = toolInstaller({
      commands,
      kits: () => REAL_KITS,
      platform,
      spawn: () => undefined,
      clock: systemClock(),
    });

    // Act
    const [outcome] = await installer.install({ harnesses: ['claude'] }, OWNER);

    // Assert
    should(outcome?.outcome).equal('failed');
    if (outcome?.outcome !== 'failed') return;
    should(outcome.cause).equal('could-not-start');
    should(outcome.reason).containEql('this daemon gives no way to start a program');
  });
});
