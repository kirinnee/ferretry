import { describe, expect, test } from 'bun:test';
import { absentWhileUnbound } from '../../../daemon/features/files/unbound.ts';
import { FilesRefresh } from '../../../daemon/features/files/refresh.ts';
import type { ProjectIndexCache } from '../../../daemon/features/files/cache.ts';

/**
 * While the kernel is still building plugins, `ctx.uses.<name>.current()` THROWS ("an optional port is unbound during
 * build"). Ferrets announces every ferret's state as the daemon comes up, so the file index's `ferrets.changed`
 * subscriber runs in that window; the kernel logged `a subscriber failed [projects] [TypeError]` for each stopped ferret
 * of a converted home (migration workflow, "Boot v5 on the converted home").
 */
const unboundDuringBuild = (): { readonly folder: string } | undefined => {
  throw new TypeError('projects: an optional port is unbound during build');
};

describe('a port read while the kernel is still building', () => {
  test('reads as absent, not as a throw, and a bound port passes through untouched', () => {
    const port = { folder: '/work/a' };
    expect(absentWhileUnbound(unboundDuringBuild)()).toBeUndefined();
    expect(absentWhileUnbound(() => port)()).toBe(port);
  });

  test('a stopped ferret announced in that window refreshes nothing and does not throw', async () => {
    const invalidated: string[] = [];
    const cache = { invalidate: (id: string) => void invalidated.push(id) } as unknown as ProjectIndexCache;
    const folders = absentWhileUnbound(unboundDuringBuild);
    const refresh = new FilesRefresh(cache, {
      projects: async () => [{ id: 'p', path: '/work/a' }],
      folderOf: async () => folders()?.folder,
      resolve: async path => path,
    });

    await refresh.ferretChanged({ ferret: 'f1', state: 'stopped' });

    expect(invalidated).toEqual([]);
  });
});
