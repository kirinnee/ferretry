import { describe, expect, test } from 'bun:test';
import { untypedStart } from '../../../../daemon/lib/ferrets/untyped-start.ts';

const failing = (deliveryFailure: unknown): Error =>
  Object.assign(new Error('FIXTURE_SECRET pane words'), { name: 'PaneError', deliveryFailure });

describe('a start whose first turn did not get into its pane', () => {
  for (const [failure, says, fields] of [
    [{ kind: 'not_ready', why: 'dialog' }, 'a question of its own', { failure: 'not_ready', detail: 'dialog' }],
    [{ kind: 'not_ready', why: 'busy' }, 'did not come to its prompt', { failure: 'not_ready', detail: 'busy' }],
    [{ kind: 'not_ready', why: 'exited' }, 'ended before', { failure: 'not_ready', detail: 'exited' }],
    [{ kind: 'composer_occupied', draft: 'FIXTURE_SECRET' }, 'input box', { failure: 'composer_occupied' }],
    [{ kind: 'composer_unreadable' }, 'input box', { failure: 'composer_unreadable' }],
    [{ kind: 'held', code: 'holds_unavailable' }, 'on hold', { failure: 'held', detail: 'holds_unavailable' }],
    [{ kind: 'unconfirmed', stranded: true }, 'did not take it', { failure: 'unconfirmed', detail: 'stranded' }],
    [{ kind: 'unconfirmed', stranded: false }, 'did not take it', { failure: 'unconfirmed' }],
  ] as const)
    test(`${JSON.stringify(failure)} is told with its next step and logged in closed words`, () => {
      // Act
      const told = untypedStart('f1', failing(failure));
      // Assert
      expect(told.sentence).toContain(says);
      expect(told.sentence).toMatch(/start/iu);
      expect(told.fields).toEqual({ ferret: 'f1', error: 'PaneError', ...fields });
      expect(JSON.stringify(told)).not.toContain('FIXTURE_SECRET');
    });

  test('an error that names no closed failure keeps the plain sentence', () => {
    const plain = "the ferret's assigned task could not be typed into its pane, so it was not started";
    expect(untypedStart('f1', new Error('FIXTURE_SECRET'))).toEqual({
      sentence: plain,
      fields: { ferret: 'f1', failure: 'unknown', error: 'Error' },
    });
    expect(untypedStart('f1', 'thrown text')).toEqual({
      sentence: plain,
      fields: { ferret: 'f1', failure: 'unknown' },
    });
  });

  test("the harness's own sentence wins and is logged beside the closed failure", () => {
    const told = untypedStart('f1', failing({ kind: 'not_ready', why: 'dialog' }), 'Codex is asking.');
    expect(told.sentence).toBe('Codex is asking.');
    expect(told.fields).toEqual({
      ferret: 'f1',
      failure: 'not_ready',
      detail: 'dialog',
      error: 'PaneError',
      explained: 'Codex is asking.',
    });
  });
});
