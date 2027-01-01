import { describe, expect, test } from 'bun:test';
import { userHere } from '../../../agent/commands/user.ts';

describe('the user the commands run as', () => {
  test('is looked for where systems keep the program, and told by its number when there is no name', () => {
    expect(userHere(file => (file === '/run/current-system/sw/bin/id' ? 'sam' : undefined), 1_234)).toBe('sam');
    expect(userHere(() => undefined, 1_234)).toBe('number 1234');
  });

  test('number 0 is root, whatever its name is here', () => {
    expect(userHere(() => 'ann', 0)).toBe('root');
  });
});
