/** WHAT THE TOPICS PLACE KNOWS OF EACH TOPIC, and the dot a device keeps per topic. */

import { describe, expect, it } from 'bun:test';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { MAX_TOPICS_READ, TOPIC_READ_CONCURRENCY, TopicIndex } from '../../../app/lib/topic-index.ts';
import { TopicSeen } from '../../../app/lib/topic-seen.ts';

const clientOf = (answer: (id: string) => unknown | Promise<unknown>, seen: string[] = []): AgendaCall =>
  ({
    call: async (route: string, init?: { params?: { id?: string } }) => {
      expect(route).toBe('GET /v1/topics/:id');
      seen.push(init?.params?.id ?? '');
      return await answer(init?.params?.id ?? '');
    },
  }) as unknown as AgendaCall;

describe('the topic index', () => {
  it('counts the open agendas of each topic and maps each agenda to its topic', async () => {
    const index = new TopicIndex();
    let heard = 0;
    index.subscribe(() => (heard += 1));
    await index.refresh(
      clientOf(id => ({
        id,
        agendas: [
          { id: `${id}1`, state: 'open' },
          { id: `${id}2`, state: 'answered' },
        ],
      })),
      ['A10', 'A20'],
      'one',
    );
    const snapshot = index.getSnapshot();
    expect(snapshot.facts.get('A10')).toEqual({ openAgendas: 1 });
    expect(snapshot.facts.get('A20')).toEqual({ openAgendas: 1 });
    expect(snapshot.topicOfAgenda.get('A101')).toBe('A10');
    expect(snapshot.topicOfAgenda.get('A202')).toBe('A20');
    expect(heard).toBe(1);
  });

  it('reads again only when what it saw changed', async () => {
    const index = new TopicIndex();
    const seen: string[] = [];
    const client = clientOf(id => ({ id, agendas: [] }), seen);
    await index.refresh(client, ['A10'], 'one');
    await index.refresh(client, ['A10'], 'one');
    expect(seen).toEqual(['A10']);
    await index.refresh(client, ['A10'], 'two');
    expect(seen).toEqual(['A10', 'A10']);
  });

  it('leaves out a topic it could not read or that answered something else, and keeps the rest', async () => {
    const index = new TopicIndex();
    await index.refresh(
      clientOf(id => {
        if (id === 'A10') throw Object.assign(new Error('gone'), { status: 404 });
        if (id === 'A20') return { nonsense: true };
        return { id, agendas: [] };
      }),
      ['A10', 'A20', 'A30'],
      'one',
    );
    expect([...index.getSnapshot().facts.keys()]).toEqual(['A30']);
  });

  it('reads a bounded number of topics, a few at a time', async () => {
    const index = new TopicIndex();
    let running = 0;
    let most = 0;
    const ids = Array.from({ length: MAX_TOPICS_READ + 10 }, (_, n) => `A${n + 1}`);
    const read: string[] = [];
    await index.refresh(
      clientOf(async id => {
        read.push(id);
        running += 1;
        most = Math.max(most, running);
        await Promise.resolve();
        running -= 1;
        return { id, agendas: [] };
      }),
      ids,
      'one',
    );
    expect(read).toHaveLength(MAX_TOPICS_READ);
    expect(most).toBeLessThanOrEqual(TOPIC_READ_CONCURRENCY);
  });

  it('shows only the newest read when one began while an older one was still reading', async () => {
    const index = new TopicIndex();
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => (release = resolve));
    const first = index.refresh(
      clientOf(async id => {
        await slow;
        return { id, agendas: [{ id: 'A901', state: 'open' }] };
      }),
      ['A9'],
      'old',
    );
    await index.refresh(
      clientOf(id => ({ id, agendas: [] })),
      ['A9'],
      'new',
    );
    release();
    await first;
    expect(index.getSnapshot().facts.get('A9')).toEqual({ openAgendas: 0 });
  });
});

describe('a topic’s dot, per device', () => {
  const memory = (initial?: string) => {
    const values = new Map<string, string>(initial === undefined ? [] : [['k', initial]]);
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      values,
    };
  };

  it('is on for a topic never opened or changed since it was, and off once it is opened', () => {
    const storage = memory();
    const seen = new TopicSeen(storage, 'k');
    let heard = 0;
    seen.subscribe(() => (heard += 1));
    const before = seen.getSnapshot();
    expect(seen.changed('A1', '2026-12-09T10:00:00.000Z')).toBe(true);
    seen.markOpened('A1', '2026-12-09T10:00:00.000Z');
    expect(seen.changed('A1', '2026-12-09T10:00:00.000Z')).toBe(false);
    expect(seen.changed('A1', '2026-12-09T10:05:00.000Z')).toBe(true);
    expect(seen.getSnapshot()).not.toBe(before);
    expect(heard).toBe(1);
    // A later load of the same device remembers it.
    expect(new TopicSeen(storage, 'k').changed('A1', '2026-12-09T10:00:00.000Z')).toBe(false);
  });

  it('reads storage that is missing, broken or throwing as nothing opened, and never throws', () => {
    expect(new TopicSeen(undefined, 'k').changed('A1', '2026-12-09T10:00:00.000Z')).toBe(true);
    expect(new TopicSeen(memory('not json'), 'k').changed('A1', '2026-12-09T10:00:00.000Z')).toBe(true);
    expect(new TopicSeen(memory('{"A1":5}'), 'k').changed('A1', '2026-12-09T10:00:00.000Z')).toBe(true);
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const seen = new TopicSeen(throwing, 'k');
    expect(() => seen.markOpened('A1', '2026-12-09T10:00:00.000Z')).not.toThrow();
    expect(seen.changed('A1', '2026-12-09T10:00:00.000Z')).toBe(false);
  });
});
