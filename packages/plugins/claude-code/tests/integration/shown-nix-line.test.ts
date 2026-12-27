import { describe, it } from 'bun:test';
import should from 'should';
import { commandLine, updateRecipe } from '../../daemon/lib/update/recipes.ts';

describe('the nix line the Claude Code update shows', () => {
  it('is read back by a real shell as exactly the program and arguments that are run (a word with a blank stays one word)', () => {
    const recipe = updateRecipe({ kind: 'nix-profile', element: 'claude-code' }, undefined);
    if (recipe.kind !== 'self') throw new Error('expected self');
    const command = recipe.run[0] as (typeof recipe.run)[number];
    const out = Bun.spawnSync(['sh', '-c', `printf '%s\\0' ${commandLine(command)}`]).stdout.toString();
    should(out.split('\0').slice(0, -1)).eql(['NIXPKGS_ALLOW_UNFREE=1', command.program, ...command.args]);
  });
});
