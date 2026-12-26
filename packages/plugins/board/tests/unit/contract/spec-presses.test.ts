import { describe, expect, test } from 'bun:test';
import {
  readSpecPress,
  SPEC_CHANGES_END,
  SPEC_CHANGES_NO_WORDS,
  specApprovedOpening,
  specChangesOpening,
  specParkedOpening,
  specPlanWords,
} from '../../../contract/index.ts';

/**
 * The Board's words to a task's lead about a plan's decision, and the ONE reader of them. The writer (`daemon/spec-wiring.ts`) builds each opening
 * with these same functions, so a row here that makes the sentence with the writer's pieces and reads it back keeps the two together; every
 * other text is no press. Invented words only.
 */

const plan = specPlanWords('F7', 2);

describe('readSpecPress: what the owner decided, read back from the Board’s message', () => {
  test('a yes, in each ending the writer gives it, is read as approved (with its task and version)', () => {
    for (const rest of [
      'the board starts it.',
      'it still waits for &F3, and the board starts it when it is free.',
      'now start the rounds of &F7 and build nothing yourself.',
      'go on with it.',
    ])
      expect(readSpecPress(`${specApprovedOpening(plan)}: ${rest}`)).toEqual({
        kind: 'approved',
        task: 'F7',
        version: 2,
        noLoop: false,
      });
  });

  test('a yes to a plan that says no loop says so', () => {
    expect(readSpecPress(`${specApprovedOpening(plan, true)}: now build it yourself.`)).toEqual({
      kind: 'approved',
      task: 'F7',
      version: 2,
      noLoop: true,
    });
  });

  test('a wish for changes carries the owner’s own words, whole and several lines too, and without any, none', () => {
    expect(readSpecPress(`${specChangesOpening(plan)}: Make it smaller.${SPEC_CHANGES_END}`)).toEqual({
      kind: 'changes',
      task: 'F7',
      version: 2,
      words: 'Make it smaller.',
    });
    expect(
      readSpecPress(`${specChangesOpening(plan)}: Smaller,\nand only the porch.${SPEC_CHANGES_END}`),
    ).toMatchObject({
      words: 'Smaller,\nand only the porch.',
    });
    expect(
      readSpecPress(
        `${specChangesOpening(plan)}${SPEC_CHANGES_NO_WORDS}: ask the owner what to change, then write a new version.`,
      ),
    ).toEqual({ kind: 'changes', task: 'F7', version: 2, words: '' });
  });

  test('"Not now" is read as parked, with its task', () => {
    expect(readSpecPress(`${specParkedOpening('F9')}: do not go on with it until the owner asks for it.`)).toEqual({
      kind: 'parked',
      task: 'F9',
    });
  });

  test('anything else is no press: another Board line, an item reply, an opening with no colon, words with no order behind them', () => {
    for (const text of [
      '',
      'The owner asked you to take over task &F7. Its last ferret has finished.',
      '^A12 Go with the blue one, please.',
      `The owner answered ^A2 (Which colour?): approve`,
      `${specApprovedOpening(plan)} and then some words`,
      `The owner approved the spec of F7 (version 2): go on.`,
      `${specChangesOpening(plan)}: words with no order behind them`,
      `${specParkedOpening('F9')} and the rest`,
      `The owner approved the spec of &F7 (version x): go on.`,
    ])
      expect([text, readSpecPress(text)]).toEqual([text, undefined]);
  });
});
