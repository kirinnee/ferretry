import { describe, expect, test } from 'bun:test';
import { nixFolders, ownDataHome, trustedFolders } from '../../../contract/program-folders.ts';

const paths = (held: (path: string) => string | undefined) => ({
  home: () => '/h',
  stateHomeHolding: async (path: string) => held(path),
});
const standard = paths(path => (path.startsWith('/h/.ferretry') ? '/h/.ferretry' : undefined));

describe("Ferretry's own programs", () => {
  test('are named only by the daemon whose home is the default folder', async () => {
    expect(await ownDataHome(standard)).toBe('/h/.local/share/ferretry');
    expect(await ownDataHome(paths(() => undefined))).toBeUndefined();
    // The default folder lies inside ANOTHER home: that home is not the default one.
    expect(await ownDataHome(paths(() => '/h'))).toBeUndefined();
  });

  test('are not named when the kernel cannot say which home this is', async () => {
    const broken = { home: () => '/h', stateHomeHolding: async () => Promise.reject(new Error('fence')) };
    expect(await ownDataHome(broken)).toBeUndefined();
  });
});

describe('the folders a program with a credential may come from', () => {
  test('package managers, Nix (our own first), the system; every Nix folder of the search path is one of them', async () => {
    const folders = await trustedFolders(standard, 'sam');
    expect(folders.all).toEqual([
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/home/linuxbrew/.linuxbrew/bin',
      '/h/.local/share/ferretry/nix/now/bin',
      '/h/.nix-profile/bin',
      '/nix/var/nix/profiles/default/bin',
      '/run/current-system/sw/bin',
      '/etc/profiles/per-user/sam/bin',
      '/usr/bin',
      '/bin',
    ]);
    expect(folders.nix).toEqual(folders.all.slice(3, 8));
    for (const folder of nixFolders('/h')) expect(folders.nix).toContain(folder);
  });

  test('a second Ferretry on the computer does not take the first one’s programs', async () => {
    const folders = await trustedFolders(
      paths(() => undefined),
      'sam',
    );
    expect(folders.all).not.toContain('/h/.local/share/ferretry/nix/now/bin');
    expect(folders.nix).toContain('/h/.nix-profile/bin');
  });
});
