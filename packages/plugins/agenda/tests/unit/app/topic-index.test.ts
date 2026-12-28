/** WHAT THE TOPICS PLACE KNOWS OF EACH TOPIC, and the dot a device keeps per topic. */

import { describe, expect, it } from 'bun:test';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { MAX_ROUNDS_READ, MAX_TOPICS_READ, TOPIC_READ_CONCURRENCY, TopicIndex } from '../../../app/lib/topic-index.ts';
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
    // The chips and counts draw once; the answer buttons, once their rounds are read.
    expect(heard).toBe(2);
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

/** A daemon with topics and agendas: each agenda read answers `rounds[id]`. */
const worldOf = (
  agendas: readonly { id: string; action: string; waiting?: string; state?: string }[],
  rounds: Record<string, unknown>,
  log: string[] = [],
): AgendaCall =>
  ({
    call: async (route: string, init?: { params?: { id?: string } }) => {
      const id = init?.params?.id ?? '';
      log.push(`${route} ${id}`);
      if (route === 'GET /v1/topics/:id')
        return { id, agendas: agendas.map(each => ({ state: 'open', waiting: 'owner', ...each })) };
      if (id in rounds) return rounds[id];
      throw new Error('gone');
    },
  }) as unknown as AgendaCall;

describe('the round each answer button stands for', () => {
  it('reads each agenda on the owner’s turn that a tap can answer or open, once, and keeps its etag, type and default', async () => {
    const index = new TopicIndex();
    const log: string[] = [];
    await index.refresh(
      worldOf(
        [
          { id: 'A1', action: 'got-it' },
          { id: 'A2', action: 'choice' },
          { id: 'A3', action: 'form' },
          { id: 'A4', action: 'got-it', waiting: 'ferret' },
          { id: 'A5', action: 'got-it', state: 'answered' },
          { id: 'A6', action: 'choice' },
          { id: 'A7', action: 'got-it' },
        ],
        {
          A1: { etag: 'A1.v1', action: { type: 'got-it' } },
          A2: { etag: 'A2.v4', action: { type: 'choice', recommended: 'first' } },
          // A6 has no default now: no button. A7 cannot be read: no button.
          A6: { etag: 'A6.v1', action: { type: 'choice' } },
          // A3 is an item's form: its row says Open.
          A3: { etag: 'A3.v2', action: { type: 'form' }, page: { type: 'form' } },
        },
        log,
      ),
      ['A40'],
      'one',
    );
    const { shown } = index.getSnapshot();
    expect([...shown.entries()]).toEqual([
      ['A1', { type: 'got-it', etag: 'A1.v1' }],
      ['A2', { type: 'choice', etag: 'A2.v4', recommended: 'first' }],
      ['A3', { type: 'page', etag: 'A3.v2' }],
    ]);
    expect(log.filter(line => line.startsWith('GET /v1/agendas/:id')).sort()).toEqual([
      'GET /v1/agendas/:id A1',
      'GET /v1/agendas/:id A2',
      'GET /v1/agendas/:id A3',
      'GET /v1/agendas/:id A6',
      'GET /v1/agendas/:id A7',
    ]);
  });

  it('draws the chips and counts first, then the buttons, and keeps the old buttons between the two', async () => {
    const index = new TopicIndex();
    const rounds = { A1: { etag: 'A1.v1', action: { type: 'got-it' } } };
    await index.refresh(worldOf([{ id: 'A1', action: 'got-it' }], rounds), ['A40'], 'one');
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => (release = resolve));
    const seen: (readonly string[])[] = [];
    index.subscribe(() => seen.push([...index.getSnapshot().shown.keys()]));
    const second = index.refresh(
      {
        call: async (route: string) => {
          if (route === 'GET /v1/topics/:id')
            return { id: 'A40', agendas: [{ id: 'A1', state: 'open', waiting: 'owner', action: 'got-it' }] };
          await slow;
          return { etag: 'A1.v2', action: { type: 'got-it' } };
        },
      } as unknown as AgendaCall,
      ['A40'],
      'two',
    );
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    // The first publish kept the button the owner already had; the second carries the fresh round.
    expect(seen).toEqual([['A1']]);
    release();
    await second;
    expect(seen).toEqual([['A1'], ['A1']]);
    expect(index.getSnapshot().shown.get('A1')).toEqual({ type: 'got-it', etag: 'A1.v2' });
  });

  it('reads a bounded number of rounds, a few at a time', async () => {
    const index = new TopicIndex();
    const agendas = Array.from({ length: MAX_ROUNDS_READ + 10 }, (_, n) => ({ id: `A${n + 1000}`, action: 'got-it' }));
    let running = 0;
    let most = 0;
    const read: string[] = [];
    await index.refresh(
      {
        call: async (route: string, init?: { params?: { id?: string } }) => {
          if (route === 'GET /v1/topics/:id')
            return { id: 'A40', agendas: agendas.map(each => ({ state: 'open', waiting: 'owner', ...each })) };
          read.push(init?.params?.id ?? '');
          running += 1;
          most = Math.max(most, running);
          await Promise.resolve();
          running -= 1;
          return { etag: 'x.v1', action: { type: 'got-it' } };
        },
      } as unknown as AgendaCall,
      ['A40'],
      'one',
    );
    expect(read).toHaveLength(MAX_ROUNDS_READ);
    expect(most).toBeLessThanOrEqual(TOPIC_READ_CONCURRENCY);
  });

  it('shows only the newest read when one began while an older one was still reading its rounds', async () => {
    const index = new TopicIndex();
    let release: () => void = () => undefined;
    const slow = new Promise<void>(resolve => (release = resolve));
    const first = index.refresh(
      {
        call: async (route: string) => {
          if (route === 'GET /v1/topics/:id')
            return { id: 'A9', agendas: [{ id: 'A1', state: 'open', waiting: 'owner', action: 'got-it' }] };
          await slow;
          return { etag: 'old.v1', action: { type: 'got-it' } };
        },
      } as unknown as AgendaCall,
      ['A9'],
      'old',
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    await index.refresh(
      worldOf([{ id: 'A1', action: 'got-it' }], { A1: { etag: 'new.v1', action: { type: 'got-it' } } }),
      ['A9'],
      'new',
    );
    release();
    await first;
    expect(index.getSnapshot().shown.get('A1')).toEqual({ type: 'got-it', etag: 'new.v1' });
  });

  it('takes one row’s button away when its round changed, and tells its listeners once', async () => {
    const index = new TopicIndex();
    await index.refresh(
      worldOf(
        [
          { id: 'A1', action: 'got-it' },
          { id: 'A2', action: 'got-it' },
        ],
        {
          A1: { etag: 'A1.v1', action: { type: 'got-it' } },
          A2: { etag: 'A2.v1', action: { type: 'got-it' } },
        },
      ),
      ['A40'],
      'one',
    );
    let heard = 0;
    index.subscribe(() => (heard += 1));
    index.drop('A1');
    expect([...index.getSnapshot().shown.keys()]).toEqual(['A2']);
    expect(heard).toBe(1);
    // A row with no button is nothing to take away.
    index.drop('A1');
    expect(heard).toBe(1);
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

describe('an answer button of an item that no topic holds (topics off, or an item on no topic)', () => {
  const rounds = {
    A1: { etag: 'A1.v1', action: { type: 'got-it' } },
    A2: { etag: 'A2.v1', action: { type: 'got-it' } },
  };
  const row = (id: string, over: Record<string, string> = {}) => ({
    id,
    type: 'agenda',
    state: 'open',
    waiting: 'owner',
    ...over,
  });

  it('draws the button from the open row itself when there is no topic to read at all', async () => {
    const index = new TopicIndex();
    const log: string[] = [];
    await index.refresh(worldOf([], rounds, log), [], 'one', [row('A1')]);
    expect(index.getSnapshot().shown.get('A1')).toEqual({ type: 'got-it', etag: 'A1.v1' });
    expect(log).toEqual(['GET /v1/agendas/:id A1']);
    expect(index.getSnapshot().topicOfAgenda.has('A1')).toBe(false);
  });

  it('reads an item beside the topic-held ones, and each only once', async () => {
    const index = new TopicIndex();
    const log: string[] = [];
    await index.refresh(worldOf([{ id: 'A1', action: 'got-it' }], rounds, log), ['A40'], 'one', [row('A1'), row('A2')]);
    expect([...index.getSnapshot().shown.keys()].sort()).toEqual(['A1', 'A2']);
    expect(log.filter(line => line.startsWith('GET /v1/agendas/:id')).sort()).toEqual([
      'GET /v1/agendas/:id A1',
      'GET /v1/agendas/:id A2',
    ]);
  });

  it('reads nothing for a row that is not on the owner’s turn, not open, or not an agenda', async () => {
    const index = new TopicIndex();
    const log: string[] = [];
    await index.refresh(worldOf([], rounds, log), [], 'one', [
      row('A1', { waiting: 'ferret' }),
      row('A2', { state: 'answered' }),
      row('A3', { type: 'ask' }),
    ]);
    expect(log).toEqual([]);
    expect(index.getSnapshot().shown.size).toBe(0);
  });
});
