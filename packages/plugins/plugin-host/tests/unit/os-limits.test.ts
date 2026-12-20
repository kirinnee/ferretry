import { describe, expect, test } from 'bun:test';
import { limitedPluginArgs, readPluginLimits } from '../../daemon/lib/os-limits.ts';

describe('optional added-plugin OS limits', () => {
  test('are off by default, and enabled defaults have a real memory budget and no extra folders', () => {
    // Arrange / Act / Assert
    expect(readPluginLimits({})).toBeUndefined();
    expect(readPluginLimits({ osLimits: false })).toBeUndefined();
    expect(readPluginLimits({ osLimits: true })).toEqual({ memoryMiB: 512, folders: [] });
    expect(readPluginLimits({ osLimits: true, limits: { memoryMiB: 256, folders: [{ path: '/srv/data' }] } })).toEqual({
      memoryMiB: 256,
      folders: [{ path: '/srv/data', write: false }],
    });
  });

  test('refuses ambiguous or invalid policies before launching anything', () => {
    expect(() => readPluginLimits({ limits: {} })).toThrow('set osLimits: true');
    expect(() => readPluginLimits({ osLimits: 'true' })).toThrow();
    expect(() => readPluginLimits({ osLimits: true, limits: { memoryMiB: 0 } })).toThrow();
    expect(() =>
      readPluginLimits({ osLimits: true, limits: { folders: [{ path: '/srv/data' }, { path: '/srv/data' }] } }),
    ).toThrow('declared twice');
    for (const path of [
      '/',
      'relative',
      '/srv//data',
      '/srv/../data',
      '/srv/./data',
      '/proc',
      '/proc/self',
      '/sys',
      '/dev',
      '/srv/back\\slash',
      '/srv/\0',
    ])
      expect(() => readPluginLimits({ osLimits: true, limits: { folders: [{ path }] } })).toThrow();
  });

  test('builds a cgroup launch around a namespace with only declared folders and read-only runtime files', () => {
    const input = {
      scope: 'plugin-test.scope',
      executable: '/nix/store/bun/bin/bun',
      args: ['run', '/copy/entry.js'],
      cwd: '/copy/source',
      limits: readPluginLimits({
        osLimits: true,
        limits: { memoryMiB: 128, folders: [{ path: '/srv/read' }, { path: '/srv/write', write: true }] },
      })!,
      runtimeFolders: ['/nix/store'],
      files: ['/copy/entry.js', '/host/child.mjs'],
      path: '/nix/store/bun/bin:/usr/bin',
    };
    const actual = limitedPluginArgs(input);
    expect(actual[0]).toBe('--user');
    expect(actual).toContain('--unit=plugin-test.scope');
    expect(actual).not.toContain('--system');
    expect(actual).toContain('--property=MemoryMax=128M');
    expect(actual).toContain('--property=MemorySwapMax=0');
    expect(actual).toContain('--property=KillMode=control-group');
    expect(actual.join(' ')).toContain('env -i PATH=/nix/store/bun/bin:/usr/bin bwrap');
    expect(actual.join(' ')).toContain(
      '--ro-bind /nix/store /nix/store --ro-bind /srv/read /srv/read --bind /srv/write /srv/write',
    );
    expect(actual.join(' ')).toContain(
      '--ro-bind /copy/entry.js /copy/entry.js --ro-bind /host/child.mjs /host/child.mjs',
    );
    expect(actual.slice(-3)).toEqual(['/nix/store/bun/bin/bun', 'run', '/copy/entry.js']);
    const spaced = limitedPluginArgs({
      ...input,
      limits: { memoryMiB: 128, folders: [{ path: '/srv/shared reports', write: false }] },
    });
    expect(spaced.slice(spaced.indexOf('/srv/shared reports') - 1, spaced.indexOf('/srv/shared reports') + 2)).toEqual([
      '--ro-bind',
      '/srv/shared reports',
      '/srv/shared reports',
    ]);
    expect(
      limitedPluginArgs({ ...input, folderSources: new Map([['/srv/read', '/data/reports']]) }).join(' '),
    ).toContain('--ro-bind /data/reports /srv/read --bind /srv/write /srv/write');
    expect(() => limitedPluginArgs({ ...input, runtimeFolders: ['/home'] })).toThrow('unknown plugin runtime folder');
    expect(() => limitedPluginArgs({ ...input, executable: 'bun' })).toThrow();
    expect(() => limitedPluginArgs({ ...input, files: ['relative'] })).toThrow();
    expect(() => limitedPluginArgs({ ...input, cwd: '/' })).toThrow();
    expect(() => limitedPluginArgs({ ...input, scope: '../wrong.scope' })).toThrow();
    expect(() => limitedPluginArgs({ ...input, bubblewrap: 'relative' })).toThrow();
    expect(limitedPluginArgs({ ...input, bubblewrap: '/nix/store/candidate/bin/bwrap' })).toContain(
      '/nix/store/candidate/bin/bwrap',
    );
  });
});
