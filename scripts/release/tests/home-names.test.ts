/**
 * The scripts that update an install put whole Ferretry folders, with logins and secrets, beside the live one. A script cannot import
 * the fence's list of names (`packages/core/kernel/contract/home.ts`), so this reads what the scripts call them and asks the fence.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { insideFence, isOtherHome } from '../../../packages/core/kernel/contract/home.ts';

const STAMP = '20260102-030405';
/** The name after the home, as the script writes it, with a date in the place of its variable. */
const NAME = /\$\{home\}(-(?:\$\([^)]*\)|[^"/\s])*)/gu;

const scriptOf = (name: string): string => readFileSync(join(import.meta.dir, '..', name), 'utf8');
/** What the script calls the folders beside the home: `-before-<date>`, … */
const namesIn = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(NAME)].map(([, name = '']) =>
      name.replace(/\$\{stamp\}|\$\(date \+%Y%m%d-%H%M%S\)/gu, STAMP).replace(/[.;,:]+$/u, ''),
    ),
  ),
];

describe('every whole home a script puts beside the live one is inside the fence', () => {
  for (const [script, expected] of [
    ['update.sh', ['-before-', '-newer-', '-back-']],
    ['nix-update.sh', ['-before-', '-newer-', '-back-']],
  ] as const)
    test(script, () => {
      const text = scriptOf(script);
      const names = namesIn(text);
      expect(names.sort()).toEqual(expected.map(word => `${word}${STAMP}`).sort());
      for (const name of names)
        for (const written of [
          name,
          ...(text.includes('"${copy}.part"') && name.startsWith('-before-') ? [`${name}.part`] : []),
        ]) {
          expect(isOtherHome('.ferretry', `.ferretry${written}`), written).toBe(true);
          expect(insideFence('/home/anna/.ferretry', `/home/anna/.ferretry${written}/state`), written).toBe(true);
        }
      // Nothing else is made beside the home, but the folder the downloads come into: it holds no data of the person.
      const beside = [...text.matchAll(/mktemp -d "\$\(dirname "\$\{home\}"\)\/([^"]+)"/gu)].map(([, name]) => name);
      expect(beside).toEqual(script === 'update.sh' ? ['.ferretry-update-XXXXXX'] : []);
    });
});
