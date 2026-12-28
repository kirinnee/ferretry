import { describe, it } from 'bun:test';
import should from 'should';
import { codexUpdateRecipe, harnessCommandLine } from '../../daemon/lib/index.ts';

describe('the nix line the Codex update shows', () => {
  it('is read back by a real shell as exactly the program and arguments that are run (a word with a blank stays one word)', () => {
    const recipe = codexUpdateRecipe({ kind: 'nix-profile', element: 'codex' }, undefined);
    if (recipe.kind !== 'self') throw new Error('expected self');
    const command = recipe.run[0] as (typeof recipe.run)[number];
    const out = Bun.spawnSync(['sh', '-c', `printf '%s\\0' ${harnessCommandLine(command)}`]).stdout.toString();
    should(out.split('\0').slice(0, -1)).eql([command.program, ...command.args]);
  });
});
