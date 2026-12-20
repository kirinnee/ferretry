import { describe, expect, test } from 'bun:test';
import { canonicalFolder, canonicalHome } from '../../../../daemon/lib/ferrets/folder-spelling.ts';

describe('canonical folder spelling', () => {
  test.each(['/work', '/work/a', '/home/x/y z'])('should accept %p as a folder and as a home', path => {
    // Arrange / Act / Assert
    expect(canonicalFolder(path)).toBe(true);
    expect(canonicalHome(path)).toBe(true);
  });

  test.each(['', 'work', '/', '/work/', '/work//a', '/work/./a', '/work/../a', '/wo\0rk', '/wörk'])(
    'should refuse %p as a home',
    path => {
      // Arrange / Act / Assert
      expect(canonicalHome(path)).toBe(false);
    },
  );

  test('should refuse a folder with a dot, dotdot, empty or NUL segment, and anything not absolute', () => {
    // Arrange / Act / Assert
    for (const path of ['work', '/', '/work/', '/work//a', '/work/./a', '/work/../a', '/wo\0rk'])
      expect(canonicalFolder(path)).toBe(false);
    expect(canonicalHome(42)).toBe(false);
  });
});
