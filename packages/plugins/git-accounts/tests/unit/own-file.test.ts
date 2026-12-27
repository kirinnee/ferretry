/** Which file a ferret may name for a text: decided on a made-up disk. */
import { expect, test } from 'bun:test';
import { MAX_CLIMB, type OwnFilePorts, ownFile } from '../../cli/own-file.ts';

const DEEP = '/work/app/src/main/java/com/acme/shop/apples/sorted/by';
const disk = (
  over: Partial<OwnFilePorts> = {},
  links: readonly string[] = [],
  git: readonly string[] = ['/work/app'],
) => ({
  exists: async (path: string) => git.some(folder => path === `${folder === '/' ? '' : folder}/.git`),
  isRegularFile: async (path: string) => path.endsWith('.md'),
  isLink: async (path: string) => links.includes(path),
  liesIn: async () => false,
  home: '/home/ferret',
  temp: '/var/t/',
  ...over,
});

test('a file of the checkout, from any folder in it, and one of a temp folder', async () => {
  for (const cwd of ['/work/app', '/work/app/', DEEP])
    expect(await ownFile('/work/app/notes.md', cwd, disk())).toBe('/work/app/notes.md');
  for (const draft of ['/var/t/a.md', '/tmp/x/a.md', '/private/tmp/a.md'])
    expect(await ownFile(draft, '/work/app', disk())).toBe(draft);
  expect(await ownFile('/tmp/a.md', '/work/app', disk({ temp: undefined }))).toBe('/tmp/a.md');
});

test('nothing elsewhere, no folder, and no way out by ".." or a name that only begins alike', async () => {
  for (const path of [
    '/home/ferret/key.md',
    '/work/app/../key.md',
    '/work/app-two/a.md',
    '/work/app/src',
    '/tmp',
    '/tmpa.md',
  ])
    expect(await ownFile(path, '/work/app', disk()), path).toBeUndefined();
  // What is read is the path that was judged, not the one that was typed.
  expect(await ownFile('/work/app/linked/../a.md', '/work/app', disk({}, ['/work/app/linked']))).toBe('/work/app/a.md');
  // A temp folder that is the whole disk, the home folder or one that holds it opens nothing, /tmp included.
  for (const [temp, file] of [
    ['/', '/etc/a.md'],
    ['/home', '/home/a.md'],
    ['/home/ferret', '/home/ferret/a.md'],
  ] as const)
    expect(await ownFile(file, '/work/app', disk({ temp })), temp).toBeUndefined();
  expect(await ownFile('/tmp/a.md', '/work/app', disk({ home: '/tmp/ferret' }))).toBeUndefined();
  // One below the home is a temp folder as any.
  expect(await ownFile('/home/ferret/t/a.md', '/work/app', disk({ temp: '/home/ferret/t' }))).toBe(
    '/home/ferret/t/a.md',
  );
});

test('a link below the folder, the file itself or a folder on the way, is not followed; the folder may be one', async () => {
  for (const link of ['/work/app/docs/a.md', '/work/app/docs'])
    expect(await ownFile('/work/app/docs/a.md', '/work/app', disk({}, [link])), link).toBeUndefined();
  expect(await ownFile('/work/app/docs/a.md', '/work/app', disk({}, ['/work/app', '/work']))).toBe(
    '/work/app/docs/a.md',
  );
});

test('a checkout that is the home folder, or holds it, is none; a draft is still one', async () => {
  const at = async (home: string, git: string) =>
    await ownFile('/work/app/a.md', '/work/app', disk({ home }, [], [git]));
  for (const [home, git] of [
    ['/work/app/', '/work/app'],
    ['/work/app/me', '/work/app'],
    ['/work/app/me', '/'],
  ] as const)
    expect(await at(home, git), `${home} ${git}`).toBeUndefined();
  expect(await at('/work/app-two', '/work/app')).toBe('/work/app/a.md');
  expect(await ownFile('/tmp/a.md', '/work/app', disk({}, [], ['/']))).toBe('/tmp/a.md');
  // The same folder under another name: only the disk knows.
  const asked: string[][] = [];
  const liesIn = async (...folders: string[]) => asked.push(folders) > 0;
  expect(await ownFile('/work/app/a.md', '/work/app', disk({ liesIn }))).toBeUndefined();
  expect(asked).toEqual([['/home/ferret', '/work/app']]);
});

test('the checkout is looked for so many folders up and no further', async () => {
  const below = (count: number) => `/work/app${'/d'.repeat(count)}`;
  expect(await ownFile('/work/app/a.md', below(MAX_CLIMB - 1), disk())).toBe('/work/app/a.md');
  expect(await ownFile('/work/app/a.md', below(MAX_CLIMB), disk())).toBeUndefined();
});
