/** WHAT CHANGED, read as one consistent pair of documents, and grouped into what a reader sees. */

import { describe, expect, it } from 'bun:test';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { readChanges, readPrevious } from '../../../app/lib/what-changed.ts';
import { segmentsOf } from '../../../app/lib/what-changed-view.ts';

const TAB = { id: 'status', title: 'Status', type: 'status' };
const topic = (premise: string, body = 'On track') => ({
  title: 'T',
  premise,
  context: '',
  tabs: [{ ...TAB, body }],
});
const agenda = (whereWeAre: string) => ({
  title: 'A',
  topic: 'A1',
  premise: 'P',
  context: '',
  whereWeAre,
  rounds: [
    {
      action: { type: 'got-it' },
      after: 'Closed.',
      reply: { at: '2026-12-18T10:00:00.000Z', by: 'host', answer: { effect: 'done' } },
    },
  ],
  links: { tasks: [], artifacts: [] },
});

/** A client that answers each route from a queue, so a test can rewrite the object between two reads. */
const clientOf = (answers: Record<string, unknown[]>, asked: string[] = []): AgendaCall =>
  ({
    call: async (route: string) => {
      asked.push(route);
      const queue = answers[route] as unknown[];
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return next;
    },
  }) as unknown as AgendaCall;

const STAMP = { etag: 'A1.v1', at: '2026-12-18T10:00:00.000Z' };

describe('reading whether there is a previous version', () => {
  it('says when it was written, or nothing for an object written once', async () => {
    const some = clientOf({ 'GET /v1/topics/:id': [{ etag: 'A1.v2', previous: STAMP, topic: topic('P') }] });
    expect(await readPrevious(some, 'topic', 'A1')).toEqual({ at: STAMP.at });
    const none = clientOf({ 'GET /v1/agendas/:id': [{ etag: 'A2.v1', agenda: agenda('W') }] });
    expect(await readPrevious(none, 'agenda', 'A2')).toBeUndefined();
  });
});

describe('reading what changed', () => {
  it('compares a topic with the version it replaced', async () => {
    const client = clientOf({
      'GET /v1/topics/:id': [{ etag: 'A1.v2', previous: STAMP, topic: topic('New premise') }],
      'GET /v1/topics/:id/previous': [{ ...STAMP, of: 'A1.v2', topic: topic('Old premise') }],
    });
    const read = await readChanges(client, 'topic', 'A1');
    expect(read?.at).toBe(STAMP.at);
    expect(read?.changes).toEqual([
      { part: 'premise', key: 'premise', label: 'Premise', before: 'Old premise', after: 'New premise' },
    ]);
  });

  it('compares an agenda with the version it replaced, a reply on its round included', async () => {
    const client = clientOf({
      'GET /v1/agendas/:id': [{ etag: 'A2.v2', previous: STAMP, agenda: agenda('Now') }],
      'GET /v1/agendas/:id/previous': [{ ...STAMP, of: 'A2.v2', agenda: agenda('Before') }],
    });
    const read = await readChanges(client, 'agenda', 'A2');
    expect(read?.changes.map(change => change.key)).toEqual(['where-we-are']);
  });

  it('has nothing to compare for an object written once', async () => {
    const asked: string[] = [];
    const client = clientOf(
      {
        'GET /v1/topics/:id': [{ etag: 'A1.v1', topic: topic('P') }],
        'GET /v1/agendas/:id': [{ etag: 'A2.v1', agenda: agenda('W') }],
      },
      asked,
    );
    expect(await readChanges(client, 'topic', 'A1')).toBeUndefined();
    expect(await readChanges(client, 'agenda', 'A2')).toBeUndefined();
    expect(asked.some(route => route.endsWith('/previous'))).toBe(false);
  });

  it('reads the pair again when the object was rewritten between the two reads', async () => {
    const client = clientOf({
      'GET /v1/topics/:id': [
        { etag: 'A1.v2', previous: STAMP, topic: topic('Two') },
        { etag: 'A1.v3', previous: { ...STAMP, etag: 'A1.v2' }, topic: topic('Three') },
      ],
      'GET /v1/topics/:id/previous': [{ etag: 'A1.v2', of: 'A1.v3', at: STAMP.at, topic: topic('Two') }],
    });
    const read = await readChanges(client, 'topic', 'A1');
    expect(read?.changes[0]).toMatchObject({ before: 'Two', after: 'Three' });
  });

  it('refuses when it keeps moving, and passes a refusal on', async () => {
    const moving = clientOf({
      'GET /v1/topics/:id': [{ etag: 'A1.v9', previous: STAMP, topic: topic('Now') }],
      'GET /v1/topics/:id/previous': [{ ...STAMP, of: 'A1.v8', topic: topic('Old') }],
    });
    await expect(readChanges(moving, 'topic', 'A1')).rejects.toThrow('rewritten while it was read');
    const movingAgenda = clientOf({
      'GET /v1/agendas/:id': [{ etag: 'A2.v9', previous: STAMP, agenda: agenda('Now') }],
      'GET /v1/agendas/:id/previous': [{ ...STAMP, of: 'A2.v8', agenda: agenda('Old') }],
    });
    await expect(readChanges(movingAgenda, 'agenda', 'A2')).rejects.toThrow('rewritten while it was read');
    const refused = clientOf({ 'GET /v1/agendas/:id': [Object.assign(new Error('nope'), { status: 500 })] });
    await expect(readChanges(refused, 'agenda', 'A2')).rejects.toThrow('nope');
  });
});

describe('the groups of a diff', () => {
  it('collapses the blocks both share and pairs the old blocks with the new ones that replace them', () => {
    expect(segmentsOf('a\n\nb\n\nc\n\nd', 'a\n\nB\n\nc\n\nd')).toEqual([
      { kind: 'same', blocks: 1 },
      { kind: 'moved', removed: ['b'], added: ['B'] },
      { kind: 'same', blocks: 2 },
    ]);
    expect(segmentsOf(undefined, 'new')).toEqual([{ kind: 'moved', removed: [], added: ['new'] }]);
    expect(segmentsOf('gone', undefined)).toEqual([{ kind: 'moved', removed: ['gone'], added: [] }]);
    expect(segmentsOf('same', 'same')).toEqual([{ kind: 'same', blocks: 1 }]);
  });
});
