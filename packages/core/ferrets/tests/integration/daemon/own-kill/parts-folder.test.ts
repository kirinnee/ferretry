import { describe, expect, it } from 'bun:test';
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWN_KILL_NAMES, ownKillLaunchParts, type OwnKillPorts } from '../../../../daemon/lib/own-kill/parts.ts';

/** The ports of the real folder test: only what the part asks for, the rest made up. */
function portsOver(over: Partial<OwnKillPorts>): OwnKillPorts {
  return {
    folder: '/unused',
    isPrivate: async () => true,
    present: async () => true,
    publish: async () => undefined,
    daemon: async () => ({ pid: 4242, start: '987654' }),
    daemonPath: () => '/usr/local/bin:/usr/bin:/bin',
    warn: () => undefined,
    ...over,
  };
}

describe('the folder holds only the two programs', () => {
  it('after boot and any number of launches, a real folder lists exactly the two programs and nothing else, both plain executable files', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'fy-own-kill-folder-'));
    try {
      const source = ownKillLaunchParts(
        portsOver({
          folder,
          publish: async (name, text, mode) => {
            await writeFile(join(folder, name), text);
            await chmod(join(folder, name), mode);
          },
          present: async () => (await readdir(folder)).length === OWN_KILL_NAMES.length,
        }),
      );
      await source.refresh();
      await source.parts({} as never);
      await source.parts({} as never);
      expect(await source.folder()).toBe(folder);
      expect((await readdir(folder)).sort()).toEqual([...OWN_KILL_NAMES].sort());
      for (const name of OWN_KILL_NAMES) {
        const info = await stat(join(folder, name));
        expect(info.isFile()).toBe(true);
        expect(info.mode & 0o777).toBe(0o755);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
