import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toolsSystem } from '../../daemon/adapters/tools-system.ts';

/**
 * The look for a font as a REAL shell runs it over REAL folders. The machine's own folders are moved below a workspace (the arguments
 * are what names them), so the answer never depends on the computer the test runs on.
 */
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const machine = async (path = process.env.PATH ?? '') => {
  const root = await mkdtemp(join(tmpdir(), 'fy-fonts-'));
  roots.push(root);
  const calls: { program: string; args: readonly string[]; sealed: unknown }[] = [];
  const system = toolsSystem({
    home: () => '/home/sam',
    spawn: {
      run: async (program: string, args: readonly string[], options?: { readonly sealed?: boolean }) => {
        calls.push({ program, args, sealed: options?.sealed });
        const [dash, text, name, ...folders] = args as [string, string, string, ...string[]];
        const child = Bun.spawnSync(['/bin/sh', dash, text, name, ...folders.map(folder => root + folder)], {
          env: { PATH: path, LC_ALL: 'C' },
        });
        return { exitCode: child.exitCode, signal: null, stdout: child.stdout.toString(), stderr: '' };
      },
      start: () => {
        throw new Error('nothing is started to look for a font');
      },
    } as never,
  });
  const put = async (file: string, text = 'x'): Promise<void> => {
    await mkdir(join(root, file, '..'), { recursive: true });
    await writeFile(join(root, file), text);
  };
  return { root, calls, put, fonts: system.fonts };
};

describe('whether a Linux machine has a font', () => {
  test('no folder at all, and folders with other files only: missing', async () => {
    const bare = await machine();
    expect(await bare.fonts()).toBe('missing');
    await bare.put('/usr/share/fonts/truetype/README.txt');
    await bare.put('/etc/fonts/conf.d/10-hinting.conf', '<dir>/usr/share/fonts</dir>');
    expect(await bare.fonts()).toBe('missing');
  });

  for (const file of [
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    '/usr/local/share/fonts/A.OTF',
    '/home/sam/.local/share/fonts/with a space/b.ttc',
    '/home/sam/.fonts/c.ttf',
  ])
    test(`a font in ${file}: present`, async () => {
      const box = await machine();
      await box.put(file);
      expect(await box.fonts()).toBe('present');
    });

  test('Nix: a link in the home folder to the profile’s fonts counts; one that leads nowhere does not', async () => {
    const box = await machine();
    await mkdir(join(box.root, 'home/sam/.local/share/fonts'), { recursive: true });
    await symlink(join(box.root, 'store'), join(box.root, 'home/sam/.local/share/fonts/nix'));
    expect(await box.fonts()).toBe('missing');
    await box.put('/store/truetype/LiberationSans-Regular.ttf');
    expect(await box.fonts()).toBe('present');
  });

  test('NixOS: fontconfig’s own list of store folders counts', async () => {
    const box = await machine();
    await box.put('/etc/fonts/conf.d/00-nixos-cache.conf', '<dir>/nix/store/abc-dejavu-fonts</dir>');
    expect(await box.fonts()).toBe('present');
  });

  test('a machine without `find` is "unknown", never "missing"', async () => {
    expect(await (await machine('/nowhere')).fonts()).toBe('unknown');
  });

  test('the child is sealed and its text is the same whatever the home folder is called', async () => {
    const box = await machine();
    await box.fonts();
    expect(box.calls.map(call => [call.program, call.sealed])).toEqual([['sh', true]]);
    expect(box.calls[0]?.args[1]).not.toContain('sam');
  });
});
