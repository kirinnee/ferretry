/** What a hosted process may read folders with, over a real disk and a real `git` (a made-up home; never a real one). */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HARDENED_GIT_ARGUMENTS, TREE_GIT_READS } from '../../../contract/index.ts';
import { readingPorts } from '../../../host/hosted/adapters/reading.ts';
import { decodePlaces, encodePlaces } from '../../../host/hosted/lib/reading.ts';

const made: string[] = [];
afterEach(async () => {
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function machine() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-reading-')));
  made.push(parent);
  const home = join(parent, 'fy');
  const project = join(parent, 'me', 'work');
  await mkdir(join(home, 'state', 'vault'), { recursive: true });
  await writeFile(join(home, 'state', 'vault', 'store.json'), 'x');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'a.ts'), '');
  Bun.spawnSync(['git', 'init', '-q'], { cwd: project, env: { PATH: process.env.PATH ?? '', HOME: parent } });
  const places = {
    plugin: 'projects',
    home,
    ownerHome: join(parent, 'me'),
    worktrees: `${home}-worktrees`,
    privateFiles: ['state/vault/store.json'],
  };
  const told = decodePlaces(encodePlaces(places));
  if (told === undefined) throw new Error('the places were not read back');
  return { parent, home, project, reading: readingPorts(told, { PATH: process.env.PATH, HOME: places.ownerHome }) };
}
const LS_FILES = TREE_GIT_READS.find(read => read.args.includes('ls-files') && read.env.GIT_CONFIG_NOSYSTEM === '1');

describe('reading folders in a hosted process', () => {
  test('a project folder is held and Git’s fixed list question is answered in it', async () => {
    const { project, reading } = await machine();
    expect(reading.home()).toBe(join(project, '..'));
    const root = reading.roots.root('imports', { subfolder: project });
    const at = root.resolve('');
    if (!at.ok) throw new Error('refused');
    const held = await root.pin(at.value, { fence: 'none' });
    try {
      const listed = await reading.spawn.runBytes('git', (LS_FILES?.args ?? []) as string[], {
        cwd: held.policyCwd,
        env: { ...LS_FILES?.env },
      });
      expect(new TextDecoder().decode(listed.stdout)).toBe('a.ts\0');
    } finally {
      await held.close();
    }
  });

  test('Ferretry’s own home is refused there as in the daemon, and so is every other root', async () => {
    const { home, reading } = await machine();
    const root = reading.roots.root('imports', { subfolder: join(home, 'state', 'vault') });
    const at = root.resolve('');
    expect(
      at.ok
        ? await root.realPath(at.value).then(
            () => 'read',
            () => 'refused',
          )
        : 'refused',
    ).toBe('refused');
    expect(() => reading.roots.root('credentials')).toThrow();
    expect(() => reading.roots.root('sessions', { subfolder: 'x' })).toThrow();
  });

  test('nothing but those questions runs, and nothing outside a held folder', async () => {
    const { project, reading } = await machine();
    const root = reading.roots.root('imports', { subfolder: project });
    const at = root.resolve('');
    if (!at.ok) throw new Error('refused');
    const held = await root.pin(at.value, { fence: 'none' });
    const cwd = held.policyCwd;
    const refused = async (program: string, args: readonly string[], options: object) =>
      await reading.spawn.run(program, args, options).then(
        () => 'ran',
        () => 'refused',
      );
    try {
      expect(await refused('git', [...HARDENED_GIT_ARGUMENTS, 'commit', '--allow-empty', '-m', 'x'], { cwd })).toBe(
        'refused',
      );
      expect(await refused('sh', ['-c', 'true'], { cwd })).toBe('refused');
      expect(await refused('git', LS_FILES?.args as string[], { env: LS_FILES?.env })).toBe('refused');
      expect(await refused('git', LS_FILES?.args as string[], { cwd: at.value, env: LS_FILES?.env })).toBe('refused');
      expect(
        held.withWritePin === undefined
          ? 'refused'
          : await held.withWritePin(async () => 'wrote').catch(() => 'refused'),
      ).toBe('refused');
      expect('start' in reading.spawn).toBe(false);
    } finally {
      await held.close();
    }
  });

  test('places that cannot be read are none at all', () => {
    for (const text of [
      undefined,
      '',
      '{',
      'null',
      '{"plugin":"projects"}',
      JSON.stringify({ plugin: 'p', home: 'x', ownerHome: '/h', worktrees: '/w', privateFiles: [] }),
    ])
      expect(decodePlaces(text)).toBeUndefined();
  });
});
