import { expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { topLevelWorld } from './support/top-level-world.ts';

/**
 * WHAT A FILE SAYS REACHES THE CLAUDE A PERSON STARTS BY HAND, by a real daemon: its home is written again when a settings or an instructions
 * file changes, saved in Ferretry or on the disk, and once for one change.
 */
setDefaultTimeout(120_000);

const world = topLevelWorld();
const save = async (path: string, text: string): Promise<void> => {
  const done = await world.daemon.call('PUT', '/v1/config/file', { path, text });
  expect(done.status, `${path}: ${done.text}`).toBe(200);
};
const denies = (...tools: string[]): string =>
  tools.length === 0 ? 'settings:\n  theme: dark\n' : `settings:\n  permissions:\n    deny: [${tools.join(', ')}]\n`;
const manifest = async () =>
  JSON.parse(await readFile(join(world.daemon.home, 'fleet/manifest.json'), 'utf8').catch(() => '{}')) as {
    readonly generatedAt?: string;
    readonly runtimes?: readonly { readonly name: string; readonly id: string }[];
  };
const inHome = async (name: string): Promise<string> => {
  const id = (await manifest()).runtimes?.find(row => row.name === 'rb')?.id;
  return id === undefined
    ? ''
    : await readFile(join(world.daemon.home, 'fleet/homes', id, name), 'utf8').catch(() => '');
};
/** `undefined` while there is no file: one that changes is taken aside and made anew, and a moment without it is not one that denies nothing. */
const denied = async (): Promise<readonly string[] | undefined> => {
  const text = await inHome('settings.json');
  return text === ''
    ? undefined
    : ((JSON.parse(text) as { permissions?: { deny?: string[] } }).permissions?.deny ?? []);
};
async function until<T>(look: () => Promise<T>, wanted: T): Promise<void> {
  const end = Date.now() + 30_000;
  for (let seen = await look(); ; seen = await look()) {
    if (Bun.deepEquals(seen, wanted) || Date.now() > end) return expect(seen as unknown).toEqual(wanted);
    await Bun.sleep(50);
  }
}

it('a denial saved in Ferretry, one written on the disk, one taken away and a changed rule each reach the home; the same words saved twice write nothing', async () => {
  await save('claude-code/settings/guard.yaml', denies('Glob'));
  await save('instructions/house.yaml', 'text: Be brief.\n');
  await save('profiles/pb.yaml', 'contents:\n  - modelSets/set-a\n  - settings/guard\n  - instructions/house\n');
  await save('runtimes/rb.yaml', 'login: la\nprofile: pb\n');
  await until(denied, ['Glob']);

  const first = (await manifest()).generatedAt;
  await save('claude-code/settings/guard.yaml', denies('Glob', 'Grep'));
  await until(denied, ['Glob', 'Grep']);
  // The homes are written before the manifest: this change is over when a new one stands there, not while there is none.
  let generatedAt = first;
  await until(async () => {
    generatedAt = (await manifest()).generatedAt;
    return generatedAt !== undefined && generatedAt !== first;
  }, true);
  // The same words again: heard within the time the change before took, and nothing is written for them.
  await save('claude-code/settings/guard.yaml', `${denies('Glob', 'Grep')}\n`);

  await Bun.sleep(1_500);
  expect((await manifest()).generatedAt).toBe(generatedAt);

  await writeFile(join(world.daemon.home, 'config/claude-code/settings/guard.yaml'), denies('Glob', 'Grep', 'LS'));
  await until(denied, ['Glob', 'Grep', 'LS']);

  await save('claude-code/settings/guard.yaml', denies());
  await until(denied, []);

  await save('instructions/house.yaml', 'text: Be kind.\n');
  await until(async () => (await inHome('CLAUDE.md')).includes('Be kind.'), true);
});
