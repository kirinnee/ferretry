import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LinkedStart } from '../../../contract/bus/index.ts';
import type { LinkedPanesFactory } from '../../../contract/host-link.ts';
import type { GeneratedHosted } from '../../../host/generated-registry.ts';
import { linkedFerretsOn, linkedHomes, paneSpawn } from '../../../host/link/adapters/linked-ferrets-real.ts';

const made: string[] = [];
afterEach(async () => {
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true });
});
/** A private folder, as the host's state folder is. */
const stateFolder = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), 'lf-'));
  made.push(folder);
  return folder;
};
const mode = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

describe('the homes of ferrets on a linked machine', () => {
  test('are private, keep only what is asked, and are listed until they are cleared', async () => {
    const state = await stateFolder();
    const root = join(state, 'homes');
    const homes = linkedHomes(state);
    expect(await homes.list()).toEqual([]);
    await homes.clear('f1', []);

    const home = await homes.make('f1', ['projects']);
    await homes.write(home, 'CLAUDE.md', 'Be brief.\n');
    await mkdir(join(home, 'projects'));
    await writeFile(join(home, 'projects', 'conversation'), 'said');

    expect([await mode(root), await mode(home), await mode(join(home, 'CLAUDE.md'))]).toEqual([0o700, 0o700, 0o600]);
    expect(await homes.list()).toEqual(['f1']);
    await homes.clear('f1', ['projects']);
    expect(await readdir(home)).toEqual(['projects']);
    expect(await homes.list()).toEqual([]);

    await writeFile(join(home, 'settings.json'), '{}');
    expect(await homes.make('f1', ['projects'])).toBe(home);
    expect(await readdir(home)).toEqual(['projects']);

    await homes.clear('f1', []);
    expect(await readdir(root)).toEqual([]);
    expect(await homes.list()).toEqual([]);
  });

  test('say so, never "none", when the folder cannot be looked at', async () => {
    const state = await stateFolder();
    await writeFile(join(state, 'a-file'), 'x');

    await expect(linkedHomes(join(state, 'a-file')).list()).rejects.toThrow('ENOTDIR');
  });

  test('never leave the folder of homes, by a name or by a link', async () => {
    const state = await stateFolder();
    const homes = linkedHomes(state);
    const home = await homes.make('f1', []);
    for (const name of ['..', '.', 'a/b', '']) {
      await expect(homes.make(name, [])).rejects.toThrow('not a file name');
      await expect(homes.write(home, name, 'x')).rejects.toThrow('not a file name');
    }
    const outside = join(state, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'mine'), 'x');
    await symlink(outside, join(home, 'link'));
    await symlink(outside, join(state, 'homes', 'f2'));

    await expect(homes.make('f2', [])).rejects.toThrow();
    await homes.clear('f1', []);
    await homes.clear('f2', []);
    await homes.clear('f2', []);

    expect(await readFile(join(outside, 'mine'), 'utf8')).toBe('x');
    expect(await homes.list()).toEqual([]);
  });
});

describe('the spawn of a pane on a linked machine', () => {
  test('gives a program the one environment, whatever the caller passes', async () => {
    const spawn = paneSpawn({ PATH: process.env.PATH ?? '', ONLY: 'this' });
    const passed = { env: { FY_TOKEN: 'x', ONLY: 'that' }, sealed: true as const, inheritEnv: false as const };
    for (const ran of [await spawn.run('env', [], passed), await spawn.run('env', [])]) {
      expect(ran.stdout).toContain('ONLY=this');
      expect(ran.stdout).not.toContain('FY_TOKEN');
    }
    const bytes = await spawn.runBytes('env', [], passed);
    expect(new TextDecoder().decode(bytes.stdout)).toContain('ONLY=this');
    const child = spawn.start('true', [], passed);
    await child.exited;
  });
});

describe('ferrets on a linked machine, put together', () => {
  const asked = (folder: string): LinkedStart => ({
    ferret: 'f1',
    harness: 'stand-in',
    mode: 'interactive',
    conversation: { kind: 'new', id: '0f0e3b4a-1111-4222-8333-944445555666' },
    instructions: 'Be brief.',
    folder: { name: folder, identity: 'i' },
  });

  test('builds in a home of the state folder, finds programs on the machine path and runs panes with the allow list', async () => {
    const state = await stateFolder();
    const seen: Record<string, unknown> = {};
    const panes: LinkedPanesFactory = ports => ({
      start: async pane => {
        seen.socket = ports.socketPath;
        seen.names = [...ports.environmentNames].sort();
        seen.env = (await ports.spawn.run('env', [])).stdout;
        seen.pane = pane;
        return {};
      },
      stop: async () => true,
      alive: async () => true,
    });
    const registry: GeneratedHosted = {
      hostedPrograms: [],
      tailHalves: [],
      linkedLaunches: [
        {
          harness: 'stand-in',
          keeps: [],
          build: async input => {
            seen.which = [input.which('env'), input.which('no-such-program')];
            await input.write('memory', input.instructions);
            return { command: [input.home], execChain: [] };
          },
        },
      ],
    };
    const ferrets = linkedFerretsOn({
      stateFolder: state,
      folder: async () => ({ path: '/srv/work', identity: 'i', harness: ['stand-in'], auto: false }),
      registry,
      panes,
      environment: { PATH: process.env.PATH, HOME: '/home/box', ANTHROPIC_API_KEY: 'x', FY_HOME: 'x' },
      now: () => 0,
      sleep: async () => {},
      say: () => {},
    });
    if ('refused' in ferrets) throw new Error(ferrets.refused);

    expect(await ferrets.start(asked('work'))).toEqual({});

    expect(seen.socket).toBe(`${state}/t.sock`);
    expect(seen.names).toEqual(['HOME', 'PATH']);
    expect(seen.env).not.toMatch(/ANTHROPIC|FY_/u);
    expect((seen.which as unknown[])[0]).toEndWith('/env');
    expect((seen.which as unknown[])[1]).toBeUndefined();
    expect(await readFile(`${state}/homes/f1/memory`, 'utf8')).toBe('Be brief.');
  });

  test('refuses a state folder too long for the socket, and needs no launch half to stand', async () => {
    const machine = {
      folder: async () => ({ refused: 'none' }),
      registry: { hostedPrograms: [], tailHalves: [] },
      panes: (() => ({
        start: async () => ({}),
        stop: async () => true,
        alive: async () => false,
      })) as LinkedPanesFactory,
      environment: {},
      now: () => 0,
      sleep: async () => {},
      say: () => {},
    };
    expect(linkedFerretsOn({ ...machine, stateFolder: `/tmp/${'a'.repeat(120)}` })).toMatchObject({
      refused: expect.stringContaining('too long'),
    });
    const ferrets = linkedFerretsOn({ ...machine, stateFolder: '/tmp/short' });
    if ('refused' in ferrets) throw new Error(ferrets.refused);
    expect(await ferrets.start(asked('work'))).toEqual({ failed: 'this machine cannot run stand-in' });
  });
});
