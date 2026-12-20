import { describe, expect, test } from 'bun:test';
import type { HostFs } from '../../../host/adapters/node-fs.ts';
import { pinnedFolderHolds } from '../../../host/harness-pin.ts';

const PIN = '/home/owner/.claude/.credentials.json';
const fsWith = (real: Readonly<Record<string, string>>): HostFs =>
  ({
    realpath: async (path: string) => {
      const found = real[path];
      if (found === undefined) throw new Error('ENOENT');
      return found;
    },
  }) as unknown as HostFs;

describe('pinnedFolderHolds', () => {
  test('the real folder is the pin’s own folder under the home’s real path', async () => {
    expect(await pinnedFolderHolds(fsWith({ '/home/owner': '/home/owner' }), PIN, '/home/owner/.claude')).toBe(true);
    // A home reached through a link still holds: only the folder name is compared under the home's real path.
    expect(await pinnedFolderHolds(fsWith({ '/home/owner': '/data/owner' }), PIN, '/data/owner/.claude')).toBe(true);
  });

  test('a folder that is really somewhere else holds nothing', async () => {
    expect(await pinnedFolderHolds(fsWith({ '/home/owner': '/home/owner' }), PIN, '/elsewhere')).toBe(false);
    expect(await pinnedFolderHolds(fsWith({ '/home/owner': '/data/owner' }), PIN, '/home/owner/.claude')).toBe(false);
  });

  test('a home that cannot be resolved holds nothing', async () => {
    expect(await pinnedFolderHolds(fsWith({}), PIN, '/home/owner/.claude')).toBe(false);
  });
});
