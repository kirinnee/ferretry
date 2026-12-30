import { describe, expect, it } from 'bun:test';
import { ferretAtBreak } from '../../daemon/step-break.ts';
import { betweenSteps, type StepEvent } from '../../daemon/lib/step-break.ts';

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

describe('the break as it is read of a ferret', () => {
  const conversation = (sends: readonly object[] | Error, events: readonly StepEvent[] | undefined = [answer('1')]) =>
    ({
      transcriptEvents: async () =>
        events === undefined ? { ok: false, error: {} } : { ok: true, value: { v: 1, ferret: 'f', events } },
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
    expect(await ferretAtBreak(conversation([], undefined), 'f')).toBe(false);
    expect(await ferretAtBreak(conversation([], [call('1')]), 'f')).toBe(false);
  });
});
