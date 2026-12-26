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

/** The records a real Claude 2.1.353 writes at a 5-hour limit, as the events Conversation's Claude reader hands over for them (fixed events: this plugin never imports another plugin's daemon code). */
describe('the cancel of the automatic continue, over the events of the limit records', () => {
  const RESET_AT = Date.parse('2026-12-25T16:27:17.000Z');
  const at = (hms: string): string => `2026-12-25T${hms}Z`;
  const user = (text: string, timestamp: string) => ({
    type: 'user',
    message: { role: 'user', content: text },
    timestamp,
    uuid: `u-${timestamp}`,
  });
  const limited = (timestamp: string) => ({
    type: 'assistant',
    message: {
      role: 'assistant',
      model: '<synthetic>',
      content: [{ type: 'text', text: 'You have hit your 5-hour limit · resets 4:27pm (UTC)' }],
    },
    apiError: 'usage_limit_reached',
    isApiErrorMessage: true,
    timestamp,
    uuid: `a-${timestamp}`,
  });
  const note = (content: string, timestamp: string) => ({
    type: 'system',
    subtype: 'informational',
    content,
    isMeta: false,
    level: 'notice',
    timestamp,
    uuid: `s-${timestamp}`,
  });
  /** A real line of the model (not the harness's limit message). */
  const worked = (timestamp: string) => ({
    type: 'assistant',
    message: { role: 'assistant', model: 'made-up-model', content: [{ type: 'text', text: 'Done with that part.' }] },
    timestamp,
    uuid: `w-${timestamp}`,
  });
  /** A slash command the person types: Claude writes its name as a user record. */
  const command = (name: string, timestamp: string) =>
    user(`<command-name>${name}</command-name>\n<command-message>${name.slice(1)}</command-message>`, timestamp);
  const WAITING = 'Usage limit reached · set to continue automatically at 4:27pm';
  const CANCELLED = 'Automatic continue cancelled · /rate-limit-options to wait again';
  /** What Warden's port hands over: one event per record, oldest first (a system note, the harness's own limit message, a line of the model, a person's line). */
  const read = (records: readonly object[]) =>
    records.map(record => {
      const line = record as {
        type: string;
        timestamp: string;
        content?: string;
        message?: { model?: string; content: unknown };
      };
      if (line.type === 'system')
        return { kind: 'message', role: 'system', text: line.content, timestamp: line.timestamp };
      const text = typeof line.message?.content === 'string' ? line.message.content : 'words';
      if (line.type === 'assistant')
        return {
          kind: 'message',
          role: 'assistant',
          text,
          timestamp: line.timestamp,
          ...(line.message?.model === '<synthetic>' ? { inputSource: 'harness' } : {}),
        };
      return { kind: 'message', role: 'user', text, timestamp: line.timestamp };
    });
  const first = [user('go', at('16:22:19.939')), limited(at('16:22:19.980')), note(WAITING, at('16:22:19.981'))];

  it('should type nothing for a limit the person cancelled (Esc on "Continuing automatically")', () => {
    // Act / Assert: the reset passes, the cancel is the newest word of the transcript
    should(movedAfterReset(read([...first, note(CANCELLED, at('16:23:03.002'))]), RESET_AT)).equal('cancelled');
  });

  it("should read Claude's own waiting when the person cancelled and then chose to wait again (the newest note decides)", () => {
    // Arrange
    const records = [...first, note(CANCELLED, at('16:23:03.002')), note(WAITING, at('16:23:40.000'))];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('waiting');
  });

  it("should read Claude's own waiting for a limit with no cancel line: it goes on by itself", () => {
    // Act / Assert
    should(movedAfterReset(read(first), RESET_AT)).equal('waiting');
  });

  it("should read quiet for a limit that has no note of Claude's own waiting at all (an older Claude)", () => {
    // Act / Assert
    should(movedAfterReset(read(first.slice(0, 2)), RESET_AT)).equal('quiet');
  });

  it('should not count a cancel of an EARLIER limit: a later limit with its waiting note stands after it (waiting, not cancelled)', () => {
    // Arrange: cancelled once, the ferret worked on, hit the limit again and waits
    const records = [
      ...first,
      note(CANCELLED, at('16:23:03.002')),
      user('go on', at('16:24:00.000')),
      limited(at('16:24:01.000')),
      note(WAITING, at('16:24:01.001')),
    ];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('waiting');
  });

  it('should still read cancelled after the person types a slash command (/rate-limit-options is the one the cancel line offers)', () => {
    // Arrange
    const records = [...first, note(CANCELLED, at('16:23:03.002')), command('/rate-limit-options', at('16:23:30.000'))];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('cancelled');
  });

  it('should still read cancelled after the person types a word and gets the limit line back', () => {
    // Arrange
    const records = [
      ...first,
      note(CANCELLED, at('16:23:03.002')),
      user('hello?', at('16:24:00.000')),
      limited(at('16:24:00.500')),
    ];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('cancelled');
  });

  it("should still read Claude's own waiting after a slash command or another system note", () => {
    // Arrange
    const records = [...first, command('/status', at('16:23:30.000')), note('Status: all fine', at('16:23:31.000'))];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('waiting');
  });

  it('should read waiting again when the person cancelled, the model worked, and a new limit wrote its own waiting note', () => {
    // Arrange
    const records = [
      ...first,
      note(CANCELLED, at('16:23:03.002')),
      user('go on', at('16:24:00.000')),
      worked(at('16:24:05.000')),
      limited(at('16:25:00.000')),
      note(WAITING, at('16:25:00.001')),
    ];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('waiting');
  });

  it('should read quiet, not cancelled, when the model worked after the cancel and no new limit followed', () => {
    // Arrange: the person went on by hand before the reset
    const records = [
      ...first,
      note(CANCELLED, at('16:23:03.002')),
      user('go on', at('16:24:00.000')),
      worked(at('16:24:05.000')),
    ];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('quiet');
  });

  it('should read moved, not cancelled, when anything was written after the reset', () => {
    // Arrange: cancelled, then the person wrote after the reset
    const records = [...first, note(CANCELLED, at('16:23:03.002')), user('please go on', at('16:31:00.000'))];

    // Act / Assert
    should(movedAfterReset(read(records), RESET_AT)).equal('moved');
  });
});
