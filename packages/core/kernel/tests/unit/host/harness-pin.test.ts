import { describe, expect, test } from 'bun:test';
import type { HostFs } from '../../../host/adapters/node-fs.ts';
import { pinnedHome } from '../../../host/harness-pin.ts';

const PIN = '/home/owner/.claude/.credentials.json';
const fsWith = (real: Readonly<Record<string, string>>): HostFs =>
  ({
    realpath: async (path: string) => {
      const found = real[path];
      if (found === undefined) throw new Error('ENOENT');
      return found;
    },
  }) as unknown as HostFs;

describe('pinnedHome', () => {
  test('the real folder is the pin’s own folder under the home’s real path: the answer is that real home', async () => {
    expect(await pinnedHome(fsWith({ '/home/owner': '/home/owner' }), PIN, '/home/owner/.claude')).toBe('/home/owner');
    // A home reached through a link still holds: only the folder name is compared under the home's real path.
    expect(await pinnedHome(fsWith({ '/home/owner': '/data/owner' }), PIN, '/data/owner/.claude')).toBe('/data/owner');
  });

  test('a folder that is really somewhere else holds nothing', async () => {
    expect(await pinnedHome(fsWith({ '/home/owner': '/home/owner' }), PIN, '/elsewhere')).toBeUndefined();
    expect(await pinnedHome(fsWith({ '/home/owner': '/data/owner' }), PIN, '/home/owner/.claude')).toBeUndefined();
  });

  test('a file in the home itself is held by the home’s own real path, and by no other folder', async () => {
    const pin = '/home/owner/.claude.json';
    expect(await pinnedHome(fsWith({ '/home/owner': '/data/owner' }), pin, '/data/owner', '/home/owner')).toBe(
      '/data/owner',
    );
    expect(await pinnedHome(fsWith({ '/home/owner': '/data/owner' }), pin, '/home', '/home/owner')).toBeUndefined();
    expect(await pinnedHome(fsWith({}), pin, '/home/owner', '/home/owner')).toBeUndefined();
  });

  test('a home that cannot be resolved holds nothing', async () => {
    expect(await pinnedHome(fsWith({}), PIN, '/home/owner/.claude')).toBeUndefined();
  });
});
