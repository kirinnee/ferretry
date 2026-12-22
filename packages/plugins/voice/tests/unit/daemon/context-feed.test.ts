import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { ContextFeed, recentMessages } from '../../../daemon/lib/stream/context-feed.ts';
import { nextTurn } from '../../support/turns.ts';

const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await nextTurn();
};

const feedOver = (read: (ferretId: string) => Promise<readonly string[] | undefined>, enabled = () => true) => {
  const clock = fixedClock();
  const feed = new ContextFeed({ read, clock, ttlMs: 5_000, enabled });
  return { clock, feed };
};

describe('the conversation snapshot a turn reads (never fetched in the turn path)', () => {
  test('even an async reader with synchronous work starts only after terms returns', async () => {
    let invoked = false;
    let reads = 0;
    const feed = new ContextFeed({
      clock: { nowMs: () => 0, after: () => () => undefined },
      enabled: () => true,
      read: async () => {
        invoked = true;
        reads += 1;
        return [];
      },
    });
    expect(feed.terms('review-ferret')).toBeUndefined();
    expect(invoked).toBe(false);
    feed.terms('review-ferret');
    await settle();
    expect(invoked).toBe(true);
    expect(reads).toBe(1);
  });

  test('the first read is nothing, at once, while the conversation is fetched in the background', async () => {
    let release: (messages: readonly string[]) => void = () => undefined;
    const pending = new Promise<readonly string[]>(resolve => (release = resolve));
    let reads = 0;
    const { feed } = feedOver(() => {
      reads += 1;
      return pending;
    });
    expect(feed.terms('fer-1')).toBeUndefined();
    expect(feed.terms('fer-1')).toBeUndefined();
    expect(reads).toBe(0);
    await settle();
    expect(reads).toBe(1);
    release(['We asked Kokoro about parakeet-session.ts.']);
    await settle();
    expect(feed.terms('fer-1')?.terms.map(t => t.text)).toEqual(
      expect.arrayContaining(['Kokoro', 'parakeet-session.ts']),
    );
  });

  test('a ready snapshot is not re-read inside its freshness window; after it the OLD one is served while a new one is fetched', async () => {
    let reads = 0;
    let said = 'We asked Kokoro about it.';
    const { feed, clock } = feedOver(async () => {
      reads += 1;
      return [said];
    });
    feed.terms('fer-1');
    await settle();
    await clock.advance(4_000);
    feed.terms('fer-1');
    await settle();
    expect(reads).toBe(1);
    said = 'We asked Quillonwick about it.';
    await clock.advance(2_000);
    expect(feed.terms('fer-1')?.terms.map(t => t.text)).toEqual(['Kokoro']);
    await settle();
    expect(reads).toBe(2);
    expect(feed.terms('fer-1')?.terms.map(t => t.text)).toEqual(['Quillonwick']);
  });

  test('each ferret has its own snapshot', async () => {
    const { feed } = feedOver(async id => [`We asked ${id === 'a' ? 'Kokoro' : 'Quillonwick'} about it.`]);
    feed.terms('a');
    feed.terms('b');
    await settle();
    expect(feed.terms('a')?.terms.map(t => t.text)).toEqual(['Kokoro']);
    expect(feed.terms('b')?.terms.map(t => t.text)).toEqual(['Quillonwick']);
  });

  test('a read that fails or finds nothing keeps what was known, never throws, and is tried again later', async () => {
    let fail = false;
    let reads = 0;
    const { feed, clock } = feedOver(async () => {
      reads += 1;
      if (fail) throw new Error('boom');
      return ['We asked Kokoro about it.'];
    });
    feed.terms('fer-1');
    await settle();
    fail = true;
    await clock.advance(6_000);
    expect(() => feed.terms('fer-1')).not.toThrow();
    await settle();
    expect(feed.terms('fer-1')?.terms.map(t => t.text)).toEqual(['Kokoro']);
    await clock.advance(6_000);
    feed.terms('fer-1');
    await settle();
    expect(reads).toBe(3);
  });

  test('switched off: nothing is read and nothing is returned', async () => {
    let reads = 0;
    const { feed } = feedOver(
      async () => {
        reads += 1;
        return ['We asked Kokoro about it.'];
      },
      () => false,
    );
    expect(feed.terms('fer-1')).toBeUndefined();
    await settle();
    expect(reads).toBe(0);
  });

  test('only the newest few ferrets are remembered', async () => {
    const { feed } = feedOver(async () => ['We asked Kokoro about it.']);
    for (let at = 0; at < 40; at += 1) feed.terms(`fer-${String(at)}`);
    await settle();
    expect(feed.size()).toBeLessThanOrEqual(16);
  });

  test('a pending refresh is not evicted into a second read of the same ferret', async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const asked: string[] = [];
    const { feed } = feedOver(async id => {
      asked.push(id);
      await pending;
      return ['We asked Kokoro about it.'];
    });
    feed.terms('review-ferret');
    await settle();
    for (let at = 0; at < 40; at += 1) feed.terms(`fer-${String(at)}`);
    feed.terms('review-ferret');
    await settle();
    expect(asked.filter(id => id === 'review-ferret')).toHaveLength(1);
    release();
    await settle();
    expect(feed.terms('review-ferret')?.terms.map(term => term.text)).toEqual(['Kokoro']);
    feed.terms('new-ferret');
    await settle();
    expect(asked).toContain('new-ferret');
  });
});

describe('how the daemon reads a ferret’s last messages', () => {
  const page = (messages: readonly { role: string; text: string }[]) => ({
    ok: true as const,
    value: { v: 1 as const, ferret: 'fer-1', messages, nextCursor: null },
  });

  test('asks for the newest 40 rows and keeps what the owner and the ferret said, oldest first', async () => {
    const asked: unknown[] = [];
    const read = recentMessages({
      transcript: async (ferret: string, options: unknown) => {
        asked.push([ferret, options]);
        return page([
          { role: 'system', text: 'ignore me' },
          { role: 'user', text: 'one' },
          { role: 'developer', text: 'ignore me too' },
          { role: 'assistant', text: 'two' },
        ]) as never;
      },
    });
    expect(await read('fer-1')).toEqual(['one', 'two']);
    expect(asked).toEqual([['fer-1', { limit: 40 }]]);
  });

  test('a refusal is nothing, not an error', async () => {
    const read = recentMessages({
      transcript: async () => ({ ok: false, error: { code: 'not_found', message: 'x' } }) as never,
    });
    expect(await read('fer-1')).toBeUndefined();
  });

  test('Conversation not loaded is nothing', async () => {
    expect(await recentMessages(undefined)('fer-1')).toBeUndefined();
  });
});

describe('a read that never answers', () => {
  test('a run of helper messages after the talk leaves the last eight said ones, newest last', async () => {
    const said = Array.from({ length: 10 }, (_, n) => ({
      role: n % 2 === 0 ? 'user' : 'assistant',
      text: `said ${n}`,
    }));
    const helpers = Array.from({ length: 12 }, (_, n) => ({ role: 'developer', text: `helper ${n}` }));
    const read = recentMessages({
      transcript: async () => ({ ok: true, value: { messages: [...said, ...helpers] } }) as never,
    });
    expect(await read('fer-1')).toEqual(said.slice(2).map(message => message.text));
  });

  test('is given up on, frees its slot, and the ferret is read again after the wait', async () => {
    let reads = 0;
    const clock = fixedClock();
    const feed = new ContextFeed({
      clock,
      ttlMs: 50,
      readTimeoutMs: 5,
      enabled: () => true,
      read: () => {
        reads += 1;
        return reads === 1 ? new Promise<never>(() => undefined) : Promise.resolve(['We asked Kokoro about it.']);
      },
    });
    feed.terms('fer-1');
    await settle();
    expect(reads).toBe(1);
    await clock.advance(100);
    feed.terms('fer-1');
    await settle();
    expect(reads).toBe(2);
    expect(feed.terms('fer-1')?.terms.map(t => t.text)).toEqual(['Kokoro']);
  });
});
