import { describe, expect, test } from 'bun:test';
import { liveRepliesOn, REPLY_DRAFTS_KEY } from '../../../contract/hooks/reply-drafts.hook.ts';

const kernel = (...entries: { id: string; on: boolean }[]) => ({ plugins: { inventory: () => entries } });

describe('liveRepliesOn is the applied Live replies plugin switch', () => {
  test('on only when the streaming plugin is in the inventory and serving', () => {
    expect(liveRepliesOn(kernel({ id: REPLY_DRAFTS_KEY, on: true }))).toBe(true);
    expect(liveRepliesOn(kernel({ id: REPLY_DRAFTS_KEY, on: false }))).toBe(false);
    expect(liveRepliesOn(kernel({ id: 'runtimes', on: true }))).toBe(false);
    expect(liveRepliesOn(kernel())).toBe(false);
  });
});
