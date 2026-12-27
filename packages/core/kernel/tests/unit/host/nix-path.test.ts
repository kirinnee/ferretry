import { describe, expect, test } from 'bun:test';
import { nixFolders, withNixFolders } from '../../../host/nix-path.ts';

describe('the search path with Nix at the end', () => {
  test("the folders are added always, at the end, whether they exist or not; Ferretry's own is outside its home", () => {
    expect(withNixFolders('/usr/bin:/bin', '/h')).toBe(
      '/usr/bin:/bin:/h/.local/share/ferretry/nix/now/bin:/h/.nix-profile/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
    expect(nixFolders('/h')).toHaveLength(4);
    expect(nixFolders('/h').every(folder => !folder.startsWith('/h/.ferretry'))).toBe(true);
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
