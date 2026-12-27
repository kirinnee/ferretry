import { describe, expect, test } from 'bun:test';
import { nixBinDirs } from '../../../../../plugins/onboarding/daemon/lib/nix-path.ts';
import { nixFolders, withNixFolders } from '../../../host/nix-path.ts';

describe('the search path with Nix at the end', () => {
  test('the kernel and Onboarding name the same folders (each holds its own copy of the fact)', () => {
    // Onboarding is given the Ferretry data home (~/.local/share/ferretry); the kernel names it from the person's home.
    expect(nixBinDirs('/h/.local/share/ferretry', '/h')).toEqual([...nixFolders('/h')]);
  });
  test("the folders are added always, at the end, whether they exist or not; Ferretry's own is outside its home", () => {
    expect(withNixFolders('/usr/bin:/bin', '/h')).toBe(
      '/usr/bin:/bin:/h/.local/share/ferretry/nix/now/bin:/h/.nix-profile/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
    expect(nixFolders('/h')).toHaveLength(4);
    expect(nixFolders('/h').every(folder => !folder.startsWith('/h/.ferretry'))).toBe(true);
  });
  test("a daemon with a home of its own does not name the default home's folder (a second Ferretry neither writes nor searches there)", () => {
    expect(nixFolders('/h', false)).toEqual([
      '/h/.nix-profile/bin',
      '/nix/var/nix/profiles/default/bin',
      '/run/current-system/sw/bin',
    ]);
    expect(withNixFolders('/usr/bin', '/h', false)).not.toContain('.local/share/ferretry');
  });
  test('a folder already on the path is not added again; a name with a colon is left out', () => {
    expect(withNixFolders('/h/.nix-profile/bin:/usr/bin', '/h')).toBe(
      '/h/.nix-profile/bin:/usr/bin:/h/.local/share/ferretry/nix/now/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
    expect(withNixFolders('/usr/bin', '/h:x')).toBe(
      '/usr/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
  });
});
