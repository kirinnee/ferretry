import { describe, expect, it } from 'bun:test';
import { cutByTheMove, ferretAtBreak, turnWasCut } from '../../daemon/step-break.ts';
import { betweenSteps, cutAtRest, cutCallWords, type StepEvent } from '../../daemon/lib/step-break.ts';

const told: StepEvent = { kind: 'message', role: 'user' };
const said: StepEvent = { kind: 'message', role: 'assistant' };
const call = (id: string): StepEvent => ({ kind: 'tool-call', role: 'assistant', call: { id } });
const answer = (callId: string): StepEvent => ({ kind: 'tool-result', role: 'user', result: { callId } });

describe('the break between two steps', () => {
  it('should be one when every call is answered and the answer is the newest word, or the turn has just begun', () => {
    expect(betweenSteps([told, said, call('1'), answer('1')])).toBe(true);
    expect(betweenSteps([call('1'), call('2'), answer('2'), answer('1')])).toBe(true);
    expect(betweenSteps([said, told])).toBe(true);
  });

  it('should be none while a call waits for its answer, also one of several', () => {
    expect(betweenSteps([told, call('1')])).toBe(false);
    expect(betweenSteps([call('1'), call('2'), answer('2')])).toBe(false);
  });

  it('should be none when the ferret spoke last (its next call or the end of its turn follows), or nothing is known', () => {
    expect(betweenSteps([told, call('1'), answer('1'), said])).toBe(false);
    expect(betweenSteps([])).toBe(false);
    expect(betweenSteps([{ kind: 'message' }])).toBe(false);
  });

  it('should not wait for a call whose turn is over: nothing answers it any more', () => {
    expect(betweenSteps([{ ...call('old'), turnEnded: true }, call('1'), answer('1')])).toBe(true);
  });
});

describe('a call that began between the last look and the end of the pane', () => {
  const open = async (text: string) => text;
  const named = (id: string, input: unknown): StepEvent => ({ ...call(id), call: { id, name: 'Bash', input } });

  it('should be named to the ferret, with the advice to look before it is made again', async () => {
    const words = (await cutCallWords([call('1'), answer('1'), named('2', { command: 'make release' })], open)) ?? '';
    expect(words).toContain('this call began just as you were moved');
    expect(words).toContain('Bash {"command":"make release"}');
    expect(words).toContain('Look whether it was done before you make it again.');
  });

  it('should name each of several, a nameless one too, and no more of one than tells which it was', async () => {
    const words = (await cutCallWords([named('1', { command: 'x'.repeat(5_000) }), call('2')], open)) ?? '';
    expect(words).toContain('these calls began');
    expect(words).toContain('a tool {}');
    expect(words.length).toBeLessThan(600);
  });

  it('should be nothing when every call is answered', async () => {
    expect(await cutCallWords([call('1'), answer('1')], open)).toBeUndefined();
  });

  it('should never show a key a call carries: masked first, then cut, and only the tool when the mask fails', async () => {
    const key = 'made-up-key-of-forty-letters-and-some-more';
    const hide = async (text: string) => text.replaceAll(key, '[hidden]');
    // The key stands across the 160th letter: cut first, and half of it would stand there unmasked.
    const events = [named('1', { command: `${'x'.repeat(125)} ${key} and the rest` })];
    const words = (await cutCallWords(events, hide)) ?? '';
    expect(words).not.toContain('made-up');
    expect(words).toContain('[hidden]');
    const failed = await cutCallWords(events, async () => {
      throw new Error('the vault is closed');
    });
    expect(failed).toContain('done or half done: Bash. Look');
    const read = { transcriptEvents: async () => ({ ok: true, value: { events } }) } as never;
    expect(await cutByTheMove(read, 'f', hide)).not.toContain('made-up');
  });

  it('should be said as not checked when the conversation cannot be read, never passed over', async () => {
    const unread = { transcriptEvents: async () => ({ ok: false, error: {} }) } as never;
    expect(await cutByTheMove(unread, 'f', open)).toContain('could not be checked');
    const read = { transcriptEvents: async () => ({ ok: true, value: { events: [call('1')] } }) } as never;
    expect(await cutByTheMove(read, 'f', open)).toContain('may have been cut');
  });
});

describe('a ferret at rest whose last turn was cut', () => {
  const LOOK = Date.parse('2027-01-04T20:00:00.000Z');
  const at = (ms: number) => new Date(LOOK + ms).toISOString();
  const words = (role: string, text: string, inputSource?: string, timestamp = at(500)): StepEvent => ({
    kind: 'message',
    role,
    text,
    timestamp,
    ...(inputSource === undefined ? {} : { inputSource }),
  });
  /** The same events as Codex's transcript gives them: each names its turn. */
  const marked = (events: readonly StepEvent[]) => events.map(event => ({ ...event, turnId: 'turn-1' }));
  const LINE = "You've hit your 5-hour limit";

  it('should be one when the line about a full login stands where its answer would', () => {
    for (const line of [
      LINE,
      'You’ve hit your weekly limit · resets Jan 4 at 9pm',
      "You're out of extra usage",
      'Claude usage limit reached',
    ])
      expect([line, cutAtRest([words('user', 'Begin.'), words('assistant', line, 'harness')], LOOK)]).toEqual([
        line,
        true,
      ]);
    // A note the tool wrote after it hides nothing.
    const noted = [words('assistant', LINE, 'harness'), words('user', 'A background task ended.', 'harness')];
    expect(cutAtRest(noted, LOOK)).toBe(true);
  });

  it('should be none for a cut of long ago, which nobody asks to go on with, nor for one without a time', () => {
    const line = (timestamp: string | undefined) =>
      ({ ...words('assistant', LINE, 'harness'), timestamp }) as StepEvent;
    const twoDays = -2 * 24 * 60 * 60_000;
    expect([at(0), at(-1), at(twoDays), 'some day', undefined].map(time => cutAtRest([line(time)], LOOK))).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    const old = [words('user', 'Look at the gate.', undefined, at(twoDays))];
    expect(cutAtRest(marked(old), LOOK)).toBe(false);
    // The tool's note is new, the cut before it is not.
    expect(cutAtRest([line(at(twoDays)), words('user', 'A task ended.', 'harness')], LOOK)).toBe(false);
  });

  it('should be one for a message nobody answered with Codex alone, unless its owner stopped that turn', () => {
    const asked = [words('assistant', 'Done.'), words('user', 'And look at the gate.')];
    expect([cutAtRest(marked(asked), LOOK), cutAtRest(asked, LOOK)]).toEqual([true, false]);
    const stopped = [
      ...asked,
      words('user', '<turn_aborted>\nThe user interrupted the previous turn.\n</turn_aborted>'),
    ];
    expect(cutAtRest(marked(stopped), LOOK)).toBe(false);
  });

  it('should be none when it finished, or the tool only spoke for itself', () => {
    for (const newest of [
      words('assistant', 'All of it is done.'),
      words('assistant', "You've hit your 5-hour limit, it says in the log."),
      words('assistant', 'No response requested.', 'harness'),
      words('user', '[Request interrupted by user]'),
      answer('1'),
      { kind: 'message', role: 'user', timestamp: at(500) } as const,
    ])
      expect([newest, cutAtRest([words('user', 'Begin.'), newest], LOOK)]).toEqual([newest, false]);
    expect([cutAtRest([], LOOK), cutAtRest(marked([]), LOOK)]).toEqual([false, false]);
  });

  it('should claim nothing of a conversation that cannot be read', async () => {
    const events = [words('assistant', LINE, 'harness')];
    const read = { transcriptEvents: async () => ({ ok: true, value: { events } }) } as never;
    const unread = { transcriptEvents: async () => ({ ok: false, error: {} }) } as never;
    expect([await turnWasCut(read, 'f', LOOK), await turnWasCut(unread, 'f', LOOK)]).toEqual([true, false]);
  });
});

describe('the break as it is read of a ferret', () => {
  const conversation = (sends: readonly object[] | Error, events: readonly StepEvent[] | 'unread' = [answer('1')]) =>
    ({
      transcriptEvents: async () =>
        events === 'unread' ? { ok: false, error: {} } : { ok: true, value: { v: 1, ferret: 'f', events } },
      sends: async () => {
        if (sends instanceof Error) throw sends;
        return { sends };
      },
    }) as never;

  it('should be none while a message is only in its pane: being typed, not sent, or held by the harness for the next step', async () => {
    expect(await ferretAtBreak(conversation([{ fate: 'delivered' }, { fate: 'timed_out' }]), 'f')).toBe(true);
    expect(await ferretAtBreak(conversation([{ fate: 'accepted' }]), 'f')).toBe(false);
    expect(await ferretAtBreak(conversation([{ fate: 'queued' }, { fate: 'delivered' }]), 'f')).toBe(false);
    expect(await ferretAtBreak(conversation([{ fate: 'delivered', typedNotSent: true }]), 'f')).toBe(false);
  });

  it('should be no break when the conversation or the messages cannot be read', async () => {
    expect(await ferretAtBreak(conversation(new Error('unread')), 'f')).toBe(false);
    expect(await ferretAtBreak(conversation([], 'unread'), 'f')).toBe(false);
    expect(await ferretAtBreak(conversation([], [call('1')]), 'f')).toBe(false);
  });
});
