import { describe, expect, test } from 'bun:test';
import { nixFolders, withNixFolders } from '../../../host/nix-path.ts';

describe('the search path with Nix at the end', () => {
  test('only folders that exist, behind the path that was there', () => {
    const folders = nixFolders('/h/.ferretry', '/h');
    const got = withNixFolders('/usr/bin:/bin', '/h/.ferretry', '/h', f => f === folders[1]);
    expect(got).toBe('/usr/bin:/bin:/h/.nix-profile/bin');
  });
  test('nothing exists: the path is left as it was; a folder already on it is not added again', () => {
    expect(withNixFolders('/usr/bin', '/h/.ferretry', '/h', () => false)).toBe('/usr/bin');
    expect(withNixFolders('/h/.nix-profile/bin:/usr/bin', '/h/.ferretry', '/h', () => true)).toBe(
      '/h/.nix-profile/bin:/usr/bin:/h/.ferretry/nix/now/bin:/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin',
    );
  });
});
