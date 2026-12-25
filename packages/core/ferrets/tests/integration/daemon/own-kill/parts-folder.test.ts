import { describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownFyScript } from '../../../../daemon/lib/own-kill/fy-script.ts';
import { ownKillLaunchParts, ownKillNames, type OwnKillPorts } from '../../../../daemon/lib/own-kill/parts.ts';

/** The ports of the real folder test: only what the part asks for, the rest made up. */
function portsOver(over: Partial<OwnKillPorts>): OwnKillPorts {
  return {
    folder: '/unused',
    isPrivate: async () => true,
    present: async () => true,
    clientProgram: () => '/opt/ferretry/bin/fz',
    runnable: async () => true,
    clientName: () => 'fz',
    publish: async () => undefined,
    daemon: async () => ({ pid: 4242, start: '987654' }),
    daemonPath: () => '/usr/local/bin:/usr/bin:/bin',
    warn: () => undefined,
    ...over,
  };
}

describe('the folder holds only pkill, killall and fy', () => {
  it('after boot and any number of launches, a real folder lists exactly the three programs and nothing else, all plain executable files', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'fy-own-kill-folder-'));
    try {
      const source = ownKillLaunchParts(
        portsOver({
          folder,
          publish: async (name, text, mode) => {
            await writeFile(join(folder, name), text);
            await chmod(join(folder, name), mode);
          },
          present: async names => (await readdir(folder)).length === names.length,
        }),
      );
      await source.refresh();
      await source.parts({} as never);
      await source.parts({} as never);
      expect(await source.folder()).toBe(folder);
      expect((await readdir(folder)).sort()).toEqual([...ownKillNames('fz')].sort());
      for (const name of ownKillNames('fz')) {
        const info = await stat(join(folder, name));
        expect(info.isFile()).toBe(true);
        expect(info.mode & 0o777).toBe(0o755);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('after an update moves the install link, the SAME file starts the new client: nothing is written again, arguments and exit code pass through', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fy-own-fy-link-'));
    try {
      for (const [dir, tag, code] of [
        ['v1', 'CLIENT-V1', 0],
        ['v2', 'CLIENT-V2', 3],
      ] as const) {
        await mkdir(join(root, dir));
        await writeFile(join(root, dir, 'fy'), `#!/bin/sh\necho ${tag} "$@"\nexit ${code}\n`);
        await chmod(join(root, dir, 'fy'), 0o755);
      }
      await symlink('v1', join(root, 'current'));
      // The daemon is started from the link (argv0), so the file names the link's path, not the folder behind it.
      const file = join(root, 'own-fy');
      await writeFile(file, ownFyScript(join(root, 'current', 'fy')) ?? '');
      await chmod(file, 0o755);
      const before = await readFile(file, 'utf8');
      const ask = async (): Promise<{ out: string; code: number }> => {
        const child = Bun.spawn([file, 'two words'], { stdout: 'pipe', stderr: 'ignore' });
        const out = (await new Response(child.stdout).text()).trim();
        return { out, code: await child.exited };
      };
      expect(await ask()).toEqual({ out: 'CLIENT-V1 two words', code: 0 });
      await rm(join(root, 'current'));
      await symlink('v2', join(root, 'current'));
      expect(await ask()).toEqual({ out: 'CLIENT-V2 two words', code: 3 });
      expect(await readFile(file, 'utf8')).toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
