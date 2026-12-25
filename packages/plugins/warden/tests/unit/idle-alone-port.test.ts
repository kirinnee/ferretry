import { describe, expect, it } from 'bun:test';
import { conversationIdleAlone } from '../../daemon/idle-alone-port.ts';

/** The REAL port over a conversation whose queue lists what was DELIVERED too (inbox-stuck.ts counts only queued and typing). */
const withQueue = (states: readonly string[]) =>
  conversationIdleAlone(
    {
      queue: async () => ({ messages: states.map((state, index) => ({ id: `m${index}`, state })) }),
      transcriptLog: undefined,
    } as never,
    { feed: async () => ({ items: [] }) },
  );

describe('a message "on its way" is one that is not yet delivered', () => {
  it('a ferret that was once sent messages is NOT "queued" for ever: delivered and read ones do not count', async () => {
    expect(await withQueue(['delivered', 'read', 'delivered']).queued('child')).toBe(0);
  });
  it('a queued one and one being typed count', async () => {
    expect(await withQueue(['delivered', 'queued']).queued('child')).toBe(1);
    expect(await withQueue(['typing', 'queued', 'read']).queued('child')).toBe(2);
  });
});
