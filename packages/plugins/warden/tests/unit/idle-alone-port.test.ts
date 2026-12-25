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
    { bootId: async () => 'boot-1' },
    { bootRecovery: { broughtBack: () => new Set(['asked']) } },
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

describe('the restart read: the boot id now and the ferrets the core was handed', () => {
  it('names both', async () => {
    expect(await withQueue([]).restart?.()).toEqual({ bootId: 'boot-1', broughtBack: new Set(['asked']) });
  });
  it('a daemon that cannot tell its boot id gives none', async () => {
    const port = conversationIdleAlone(
      { queue: async () => ({ messages: [] }), transcriptLog: undefined } as never,
      { feed: async () => ({ items: [] }) },
      {},
      {},
    );
    expect(await port.restart?.()).toEqual({ bootId: undefined, broughtBack: new Set() });
  });
});
