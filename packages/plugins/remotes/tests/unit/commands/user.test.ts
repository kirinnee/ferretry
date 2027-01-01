import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { userHere } from '../../../agent/commands/user.ts';

describe('the user the commands run as', () => {
  test('is the system’s own word, whatever the USER variable says', () => {
    const file = fileURLToPath(new URL('../../../agent/commands/user.ts', import.meta.url));
    const said = (env: Record<string, string>) =>
      spawnSync(
        process.execPath,
        ['-e', `import { userHere } from ${JSON.stringify(file)}; console.log(userHere());`],
        {
          encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
        },
      ).stdout.trim();
    const name = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
    expect(name).not.toBe('');
    expect([said({}), said({ USER: 'guest', LOGNAME: 'guest' })]).toEqual([name, name]);
  });

  test('is looked for where systems keep the program, and told by its number when there is no name', () => {
    expect(userHere(file => (file === '/run/current-system/sw/bin/id' ? 'sam' : undefined), 1_234)).toBe('sam');
    expect(userHere(() => undefined, 1_234)).toBe('number 1234');
  });

  test('number 0 is root, whatever its name is here', () => {
    expect(userHere(() => 'ann', 0)).toBe('root');
  });
});
