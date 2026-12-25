import { describe, it } from 'bun:test';
import should from 'should';
import { movedAfterReset } from '../../daemon/lib/moved-after-reset.ts';

const RESET = Date.parse('2026-12-25T10:00:00.000Z');
const at = (offsetSeconds: number): string => new Date(RESET + offsetSeconds * 1000).toISOString();

describe('movedAfterReset', () => {
  it('should read quiet when the newest work of the transcript is from before the reset', () => {
    // Arrange
    const events = [
      { kind: 'message', at: at(-600) },
      { kind: 'usage', at: at(-30) },
    ];

    // Act / Assert
    should(movedAfterReset(events, RESET)).equal('quiet');
  });

  it('should read moved for a model message, a tool call or a tool result after the reset', () => {
    // Assert
    for (const kind of ['message', 'tool-call', 'tool-result'])
      should(
        movedAfterReset(
          [
            { kind: 'message', at: at(-60) },
            { kind, at: at(31) },
          ],
          RESET,
        ),
      ).equal('moved');
  });

  it('should not read a usage line or a note after the reset as work', () => {
    // Assert
    should(
      movedAfterReset(
        [
          { kind: 'message', at: at(-60) },
          { kind: 'usage', at: at(40) },
        ],
        RESET,
      ),
    ).equal('quiet');
  });

  it('should read unread when there is no work, or the newest work has no time', () => {
    // Assert
    should(movedAfterReset([], RESET)).equal('unread');
    should(movedAfterReset([{ kind: 'usage', at: at(10) }], RESET)).equal('unread');
    should(movedAfterReset([{ kind: 'message', at: at(-60) }, { kind: 'tool-call' }], RESET)).equal('unread');
  });
});
