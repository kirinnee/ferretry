import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import { BEHIND_BOX_CODE, type TurnOutcome } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { type DeliverHost, Deliverer } from '../../../daemon/lib/stream/deliver.ts';

/** A spoken message that the queue keeps because the ferret's own box holds text is sent, and the person is told why nobody answers. */

const answered = (value: object) => ({
  send: async () => ok({ ferret: 'f1', disposition: 'queued', ...value } as never),
});

describe('a spoken message that waits', () => {
  test.each([
    ['its box holds text', { waitReason: 'draft' }, { ok: true, behindBox: true }],
    ['the ferret works', { waitReason: 'busy' }, { ok: true }],
    ['nothing', {}, { ok: true }],
  ])('because %s: only text in the box is worth a word', async (_why, value, expected) => {
    expect(await conversationSend(answered(value))('f1', 'words', 'abc-1')).toEqual(expected as never);
  });

  test('is a sent turn that carries the reason, and is recorded as sent', async () => {
    const outcomes: TurnOutcome[] = [];
    const recorded: string[] = [];
    const said = { carry: () => ({}), delivered: () => undefined, failed: () => undefined, note: () => undefined };
    const deliverer = new Deliverer({
      parts: {
        send: conversationSend(answered({ waitReason: 'draft' })),
        mayChat: () => true,
        recordSent: (ferret: string) => void recorded.push(ferret),
        clock: { nowMs: () => 0, after: () => () => undefined },
        streamId: 'abc123',
        log: { info: () => undefined },
      },
      announcer: { claim: () => false, release: () => undefined },
      out: { said, onCut: () => undefined },
      ended: () => false,
      ferretId: () => 'f1',
      idle: () => true,
      refuse: () => undefined,
      settle: (outcome: TurnOutcome) => void outcomes.push(outcome),
    } as unknown as DeliverHost);
    await deliverer.deliver('check the build', 1);
    expect(outcomes).toEqual([{ turn: 1, outcome: 'sent', sendId: 'abc123-1', code: BEHIND_BOX_CODE }]);
    expect(recorded).toEqual(['f1']);
  });
});
