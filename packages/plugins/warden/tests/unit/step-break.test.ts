import { describe, expect, it } from 'bun:test';
import { cutByTheMove, ferretAtBreak } from '../../daemon/step-break.ts';
import { betweenSteps, cutCallWords, type StepEvent } from '../../daemon/lib/step-break.ts';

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
