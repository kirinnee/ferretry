import { describe, expect, test } from 'bun:test';
import { nixFolders, withNixFolders } from '../../../host/nix-path.ts';

describe('the search path with Nix at the end', () => {
  test('the folders are added always, at the end, whether they exist or not', () => {
    expect(withNixFolders('/usr/bin:/bin', '/h/.ferretry', '/h')).toBe(
      '/usr/bin:/bin:/h/.ferretry/nix/now/bin:/h/.nix-profile/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
    expect(nixFolders('/h/.ferretry', '/h')).toHaveLength(4);
  });
  test('a folder already on the path is not added again; a name with a colon is left out', () => {
    expect(withNixFolders('/h/.nix-profile/bin:/usr/bin', '/h/.ferretry', '/h')).toBe(
      '/h/.nix-profile/bin:/usr/bin:/h/.ferretry/nix/now/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
    expect(withNixFolders('/usr/bin', '/h:x/.ferretry', '/h:x')).toBe(
      '/usr/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
  });
});
