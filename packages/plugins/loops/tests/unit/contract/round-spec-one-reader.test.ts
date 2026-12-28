import { describe, expect, test } from 'bun:test';
import * as board from '@ferretry/plugin-board/contract';
import * as loops from '../../../contract/index.ts';

// The reader of a make spec's two sections lives in the Board's contract (it refuses an unreadable spec when it is written); Loops reads with
// the SAME functions, never a copy. Its own rule tests are the Board's (`round-spec.test.ts`).
describe('the rounds read a make spec with the Board’s reader', () => {
  test('is the same function, not a copy', () => {
    expect(loops.readMakeSpec).toBe(board.readMakeSpec);
    expect(loops.checkName).toBe(board.checkName);
  });

  test('gives the same answer as the Board for one text', () => {
    const text = '## Done when\n\n- G1: a\n\n## Built check\n\n`bun test`\n';
    expect(loops.readMakeSpec(text)).toEqual(board.readMakeSpec(text));
    expect(board.roundSpecRefusal(text)).toContain('a `Built check` line must be');
  });
});
