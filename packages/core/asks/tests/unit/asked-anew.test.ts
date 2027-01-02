/** The questions of the program's that a ferret can bring back: each raiser on the list asks anew in its own files, and nobody else does. */
import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { ASKED_ANEW, canAskAnew } from '../../contract/v2/asked-anew.ts';

const ROOT = `${import.meta.dir}/../../../../..`;
/** Where a raiser's code is. */
const folderOf = (raiser: string): string =>
  raiser === 'kernel' ? 'packages/core/kernel/' : `packages/plugins/${raiser}/`;

test('each raiser whose ferret runs a command again calls askedAgain, and no other package does', () => {
  const files = [...new Bun.Glob('packages/*/*/**/*.ts').scanSync({ cwd: ROOT })].filter(
    file => !/\/(?:tests|node_modules|generated)\//u.test(file) && !file.startsWith('packages/core/asks/'),
  );
  expect(files.length).toBeGreaterThan(1_000);
  const calling = files.filter(file => readFileSync(`${ROOT}/${file}`, 'utf8').includes('.askedAgain?.('));
  const named = [...ASKED_ANEW].filter(([, { by }]) => by === 'command').map(([raiser]) => folderOf(raiser));
  for (const folder of named)
    expect(
      calling.some(file => file.startsWith(folder)),
      folder,
    ).toBe(true);
  expect(calling.filter(file => !named.some(folder => file.startsWith(folder)))).toEqual([]);
});

test('a question that is not on the list stays the owner’s', () => {
  expect(canAskAnew({ raiser: 'git-accounts', raiseKey: 'git-accounts.gh:1' })).toBe(true);
  expect(canAskAnew({ raiser: 'kernel', raiseKey: 'bypass:f-wren:a1' })).toBe(true);
  for (const raiseKey of ['config-held:1', null, undefined])
    expect(canAskAnew({ raiser: 'kernel', raiseKey })).toBe(false);
  for (const raiser of ['mcp', 'warden', 'loops', 'a-new-one', null, undefined])
    expect(canAskAnew({ raiser, raiseKey: 'x' })).toBe(false);
});
