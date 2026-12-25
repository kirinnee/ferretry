import { describe, it } from 'bun:test';
import should from 'should';
import { TranscriptEventTailSchema } from '@ferretry/plugin-conversation/contract';
import { movedAfterReset } from '../../daemon/lib/moved-after-reset.ts';
import { movedSinceReset } from '../../daemon/request-coach.ts';

const RESET = Date.parse('2026-12-25T10:00:00.000Z');
const at = (offsetSeconds: number): string => new Date(RESET + offsetSeconds * 1000).toISOString();

/** Events exactly as Conversation hands them: parsed by its own schema, the time under `timestamp`. */
const tailOf = (events: readonly unknown[]) =>
  TranscriptEventTailSchema.parse({ v: 1, ferret: 'ryu', events: events as never });
const said = (role: string, timestamp?: string) => ({
  kind: 'message',
  role,
  text: 'words',
  ...(timestamp === undefined ? {} : { timestamp }),
});
const called = (timestamp?: string) => ({
  kind: 'tool-call',
  role: 'assistant',
  call: { id: 'c1', name: 'Bash', input: {} },
  ...(timestamp === undefined ? {} : { timestamp }),
});
const resulted = (timestamp?: string) => ({
  kind: 'tool-result',
  role: 'tool',
  result: { callId: 'c1', content: 'ok', isError: false },
  ...(timestamp === undefined ? {} : { timestamp }),
});

describe('movedAfterReset, over events as Conversation gives them', () => {
  it('should read quiet when the newest work of the transcript is from before the reset', () => {
    // Arrange
    const { events } = tailOf([said('user', at(-900)), said('assistant', at(-600))]);

    // Act / Assert
    should(movedAfterReset(events, RESET)).equal('quiet');
  });

  it('should read moved for a model message, a tool call, a tool result or the owner’s own line after the reset', () => {
    // Assert
    for (const later of [said('assistant', at(31)), called(at(31)), resulted(at(31)), said('user', at(31))])
      should(movedAfterReset(tailOf([said('assistant', at(-60)), later]).events, RESET)).equal('moved');
  });

  it('should read unread when there is no work, or the newest work has no time', () => {
    // Assert
    should(movedAfterReset(tailOf([]).events, RESET)).equal('unread');
    should(movedAfterReset(tailOf([said('assistant', at(-60)), called()]).events, RESET)).equal('unread');
  });
});

describe('movedSinceReset, over the port the Warden reads', () => {
  const portOf = (answer: unknown) =>
    ({ transcriptEvents: async () => await Promise.resolve(answer) }) as unknown as Parameters<
      typeof movedSinceReset
    >[0];

  it('should read a real tail through the port: moved after the reset, quiet before it', async () => {
    // Assert
    should(await movedSinceReset(portOf({ ok: true, value: tailOf([said('assistant', at(45))]) }), 'ryu', RESET)).equal(
      'moved',
    );
    should(
      await movedSinceReset(portOf({ ok: true, value: tailOf([said('assistant', at(-45))]) }), 'ryu', RESET),
    ).equal('quiet');
  });

  it('should read unread when Conversation refuses or throws', async () => {
    // Assert
    should(await movedSinceReset(portOf({ ok: false, error: { code: 'not_found' } }), 'ryu', RESET)).equal('unread');
    should(
      await movedSinceReset(
        { transcriptEvents: async () => await Promise.reject(new Error('no transcript')) } as never,
        'ryu',
        RESET,
      ),
    ).equal('unread');
  });
});
