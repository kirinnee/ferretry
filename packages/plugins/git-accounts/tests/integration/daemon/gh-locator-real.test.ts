/**
 * The one `gh` locator case that needs a real process: the `gh` the locator bound really starts the git it was bound to,
 * through the child `PATH` the locator built, and a file swapped in afterwards fails the binding's own verify. The pure
 * cases are tests/unit/gh-locator.test.ts.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ghLocator } from '../../../daemon/lib/gh-locator.ts';
import { noOwnGh } from '../../support/no-own-gh.ts';
import { testClient } from '../../unit/run-folder.ts';

describe('which gh runs with a token', () => {
  test('R2: gh can start identity-bound git when fixed profiles resolve to separate Nix-store directories', async () => {
    const home = mkdtempSync(join(tmpdir(), 'g21-nix-'));
    try {
      const ghBin = join(home, 'nix/store/gh/bin');
      const gitBin = join(home, 'nix/store/git/bin');
      mkdirSync(ghBin, { recursive: true });
      mkdirSync(gitBin, { recursive: true });
      const git = `${gitBin}/git`;
      const gh = `${ghBin}/gh`;
      writeFileSync(git, '#!/bin/sh\nprintf "synthetic-git\\n"\n', { mode: 0o755 });
      // Do not execute any real system git even on red: check its resolved name before calling it.
      writeFileSync(gh, `#!/bin/sh\n[ "$(command -v git)" = '${git}' ] || exit 42\nexec git\n`, { mode: 0o755 });
      const bound: string[] = [];
      const namedGh = '/nix/store/synthetic-gh/bin/gh';
      const namedGit = '/nix/store/synthetic-git/bin/git';
      const launch = await ghLocator(
        {
          home: () => '/home/synthetic',
          daemonPath: () => '/pane-untrusted:/nix/store/synthetic-gh/bin:/nix/store/synthetic-git/bin',
          which: async name => `/home/synthetic/.nix-profile/bin/${name}`,
          stateHomeHolding: async () => undefined,
          bindProgram: async program => {
            bound.push(program);
            const isGh = program.endsWith('/gh');
            return { ...testClient(isGh ? gh : git), program: isGh ? namedGh : namedGit };
          },
        },
        noOwnGh,
      )();
      // Map the synthetic kernel's canonical store names onto this test's temporary filesystem.
      const childPath = launch.path
        .replace('/nix/store/synthetic-gh/bin', ghBin)
        .replace('/nix/store/synthetic-git/bin', gitBin);
      const result = Bun.spawnSync([gh], { env: { HOME: home, PATH: childPath } });
      expect(result.exitCode).toBe(0);
      expect(new TextDecoder().decode(result.stdout)).toBe('synthetic-git\n');
      expect(launch.program).toBe(namedGh);
      expect(launch.path).toBe('/nix/store/synthetic-git/bin:/nix/store/synthetic-gh/bin:/usr/bin:/bin');
      expect(bound).toEqual(['/home/synthetic/.nix-profile/bin/gh', '/home/synthetic/.nix-profile/bin/git']);
      expect(await launch.verify()).toBe(true);
      writeFileSync(git, '#!/bin/sh\nexit 99\n', { mode: 0o755 });
      expect(await launch.verify()).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
