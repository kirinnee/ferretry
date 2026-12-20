/**
 * Round 7: a command, argument or environment value is classified in linear time. The whole-value scan used to normalize a full
 * suffix at every `/`, so a committed `.mcp.json` with a long slash-heavy value stalled the daemon's event loop at approval and
 * launch. What is classified is tests/unit/catalog/repo-files.test.ts; this file holds only the time.
 */
import { describe, it } from 'bun:test';
import { callProblems, timeCallsSync } from '@ferretry/std/testing/gaps';
import should from 'should';
import { isPlaceOnly, MAX_VALUE_LENGTH, MAX_VALUE_SLASHES } from '../../../daemon/lib/catalog/repo-files.ts';
import type { McpDeclaration } from '../../../daemon/lib/inventory/declarations.ts';

const PLACES = ['/ws/repo', '/ws/repo/.worktrees/a'];
const DEADLINE_MS = 50;
const MIB = 1024 * 1024;
const stdio = (command: string, args: readonly string[] = [], env: Record<string, string> = {}) =>
  ({ name: 'x', transport: 'stdio', command, args, env }) as McpDeclaration;

describe('R7 isPlaceOnly — a huge value is refused before any scan', () => {
  for (const [name, value] of [
    ['slashes', '/'.repeat(MIB)],
    ['a/ pairs', 'a/'.repeat(MIB / 2)],
  ] as const)
    for (const [where, declaration] of [
      ['environment value', stdio('npx', ['pkg'], { K: value })],
      ['argument', stdio('npx', [value])],
      ['command', stdio(`/usr/bin/${value}`)],
    ] as const)
      it(`R7 should answer a 1 MiB ${where} of ${name} place-only inside the deadline`, () => {
        const { durations, last: actual } = timeCallsSync(() => isPlaceOnly(declaration, PLACES));

        should(actual).be.true();
        should(callProblems(durations, DEADLINE_MS)).deepEqual([]);
      });

  it('R7 should read the worst value under both bounds inside the deadline', () => {
    const value = `${'a/'.repeat(MAX_VALUE_SLASHES - 1)}${'b'.repeat(MAX_VALUE_LENGTH - 2 * MAX_VALUE_SLASHES)}`;
    const declaration = stdio('npx', ['pkg'], { K: value });

    const { durations, last: actual } = timeCallsSync(() => isPlaceOnly(declaration, PLACES));

    should(actual).be.true();
    should(callProblems(durations, DEADLINE_MS)).deepEqual([]);
  });
});
