import { describe, expect, test } from 'bun:test';
import { withOffer } from '../../../tail/lib/offer.ts';

const host = {
  methods: { 'tails.read': { effect: 'none' as const } },
  handlers: { 'tails.read': async () => ({ ok: true as const, value: null }) },
};

describe('`tails.offer`', () => {
  test('a Tail host with nothing to offer (the one the daemon launched) does not serve it', () => {
    expect(withOffer(host, undefined)).toEqual(host);
  });

  test('a Tail host on a linked machine serves it beside its own methods, asked fresh each time', async () => {
    // Arrange
    let asked = 0;
    const served = withOffer(host, async () => {
      asked += 1;
      return { folders: [{ name: 'work', harness: ['claude-code'], auto: false }], logins: [] };
    });

    // Act
    const first = await served.handlers['tails.offer']?.(null as never);
    await served.handlers['tails.offer']?.(null as never);

    // Assert
    expect(Object.keys(served.methods).sort()).toEqual(['tails.offer', 'tails.read']);
    expect(served.handlers['tails.read']).toBe(host.handlers['tails.read']);
    expect(first).toEqual({
      ok: true,
      value: { folders: [{ name: 'work', harness: ['claude-code'], auto: false }], logins: [] },
    });
    expect(asked).toBe(2);
  });
});
