/**
 * `fy rm -rf a` is typed from habit: -r, -f and -rf are accepted and ignored, and never eat the path after them.
 * This reads the REAL generated registry the way the dispatch does (`run.ts`): resolve the verb, parse with its own
 * declared switches, refuse an undeclared option.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { declaredSwitches, parseArgs } from '../../src/lib/argv.ts';
import { undeclaredOption } from '../../src/lib/option-guard.ts';
import { buildVerbTable, resolveVerb } from '../../src/lib/verbs.ts';

function dispatch(...argv: string[]) {
  const resolved = resolveVerb(buildVerbTable(registry), ['rm', ...argv]);
  if (resolved.kind !== 'verb') throw new Error(`rm did not resolve: ${resolved.kind}`);
  const { entry } = resolved;
  const invocation = parseArgs(resolved.rest, declaredSwitches(entry.options));
  return { invocation, stray: undeclaredOption(entry.owner, entry.line, entry.options, invocation) };
}

describe('fy rm accepts -r, -f and -rf and ignores them', () => {
  for (const [argv, path] of [
    [['-rf', 'a'], 'a'],
    [['-r', '-f', 'a'], 'a'],
    [['-f', 'a'], 'a'],
    [['-r', 'a'], 'a'],
    [['--', '-f'], '-f'],
  ] as const)
    it(`should keep only the path for: fy rm ${argv.join(' ')}`, () => {
      const { invocation, stray } = dispatch(...argv);
      should(stray).be.undefined();
      should(invocation.args).deepEqual([path]);
    });

  it('should still refuse an undeclared option', () => {
    should(dispatch('-x', 'a').stray).equal('-x');
  });
});
