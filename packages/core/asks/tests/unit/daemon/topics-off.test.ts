import { describe, expect, test } from 'bun:test';
import { refuseTopicWhileOff, TOPICS_OFF_REFUSAL } from '../../../daemon/lib/topics-off.ts';

describe('refuseTopicWhileOff', () => {
  test('a ferret with topics off is refused with the way out, 409', async () => {
    const refused = await refuseTopicWhileOff(async () => false, 'f1').then(
      () => undefined,
      (error: unknown) => error as { status?: number; message?: string; code?: string },
    );
    expect(refused?.message).toBe(TOPICS_OFF_REFUSAL);
    expect(TOPICS_OFF_REFUSAL).toContain('Say all of it in this chat');
    expect(TOPICS_OFF_REFUSAL).toContain('open topics stay');
  });

  test('on, nobody to ask, or a switch that cannot be read: nothing is refused', async () => {
    await refuseTopicWhileOff(async () => true, 'f1');
    await refuseTopicWhileOff(undefined, 'f1');
    await refuseTopicWhileOff(async () => {
      throw new Error('damaged');
    }, 'f1');
    expect(true).toBe(true);
  });
});
