import { describe, expect, test } from 'bun:test';
import { placeKey } from '@ferretry/core-asks/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { Mark } from '../../contract/index.ts';
import { type ContextsRead, readContextsFile } from '../../daemon/lib/contexts-file.ts';
import { MarkBook } from '../../daemon/lib/mark-book.ts';
import { dddPlaces } from '../../daemon/lib/place-source.ts';
import { type ThingReads, Things } from '../../daemon/lib/things.ts';
import { SHOP } from '../support/shop.ts';

const known = readContextsFile(SHOP).contexts;
const orders = known[0] as Mark['contexts'][0];
const stock = known[1] as Mark['contexts'][0];
const LEAD = 'f-lead' as FerretId;
const HELPER = 'f-helper' as FerretId;

const reads: ThingReads = {
  task: async id =>
    id === 'F1'
      ? { owner: LEAD, assignee: HELPER, effectiveTopic: { ferret: LEAD, id: 'A7' } as never }
      : id === 'F2'
        ? { owner: LEAD, assignee: null, effectiveTopic: null }
        : undefined,
  ask: async ref =>
    ({
      A3: { type: 'choice', from: HELPER, about: { kind: 'task', ref: 'F1' } },
      A4: { type: 'choice', about: { kind: 'machine' } },
      A7: { type: 'topic', from: LEAD, about: { kind: 'machine' } },
    })[ref as string] as never,
  itemTasks: async ref => (ref === ('A4' as never) ? ['F1', 'F2', 'F9'] : []),
  mayTouch: (caller, target) => caller === target || (caller === LEAD && target === HELPER),
};
const book = () => {
  const kept = new Map<string, Mark>([
    ['F1', { contexts: [orders], crossings: [{ context: 'Stock', why: 'needs the free amount' }], topic: 'A7' }],
    ['F2', { contexts: [stock], crossings: [] }],
  ]);
  return new MarkBook({
    all: async () => kept,
    write: async () => undefined,
    remove: async () => undefined,
  });
};

describe('who may name the context of a thing', () => {
  const things = new Things(reads, book());
  test('the ferret that holds a task or works on it, its lead, and the owner; the topic of the task comes with it', async () => {
    for (const ferret of [LEAD, HELPER, undefined]) expect(await things.reach('F1', ferret)).toEqual({ topic: 'A7' });
    expect(await things.reach('F2', LEAD)).toEqual({});
    expect(await things.reach('F2', HELPER)).toBeUndefined();
    expect(await things.reach('F9', undefined)).toBeUndefined();
  });
  test('an item or a topic: the ferret that raised it, its lead, and the owner', async () => {
    expect(await things.reach('A3', HELPER)).toEqual({});
    expect(await things.reach('A3', LEAD)).toEqual({});
    expect(await things.reach('A7', HELPER)).toBeUndefined();
    expect(await things.reach('A4', LEAD)).toBeUndefined();
    expect(await things.reach('A4', undefined)).toEqual({});
    expect(await things.reach('A99', undefined)).toBeUndefined();
  });
});

describe('what ddd adds in the general places', () => {
  let files: ContextsRead = { contexts: known, notes: [] };
  const places = () => dddPlaces(new Things(reads, book()), { read: async () => files }, 'fy');
  const thing = (kind: 'task' | 'topic' | 'item', id: string) => ({ kind, id });

  test('a tag on a task, on the items about it and on its topic; none on a thing nobody named one for', async () => {
    const asked = [
      thing('task', 'F1'),
      thing('task', 'F3'),
      thing('item', 'A3'),
      thing('item', 'A4'),
      thing('topic', 'A7'),
    ];
    const tags = await places().tags?.(asked);
    expect([...(tags ?? [])].map(([key, tag]) => [key, tag.text])).toEqual([
      ['task:F1', 'Orders'],
      ['item:A3', 'Orders'],
      ['item:A4', 'Orders, …'],
      ['topic:A7', 'Orders'],
    ]);
    expect(placeKey(thing('task', 'F1'))).toBe('task:F1');
  });

  test('a part on the page, the plan lines and both border texts, only where a mark stands', async () => {
    const source = places();
    expect((await source.segment?.(thing('task', 'F1')))?.lines.at(-1)?.text).toBe(
      'Crosses into Stock: needs the free amount',
    );
    expect(await source.segment?.(thing('task', 'F3'))).toBeUndefined();
    const plan = (id: string) => ({ task: thing('task', id), version: 1, markdown: '' });
    expect((await source.planLines?.(plan('F1')))?.map(line => line.decision)).toEqual([undefined, true]);
    expect(await source.planLines?.(plan('F3'))).toEqual([]);
    expect(await source.border?.(thing('task', 'F1'), 'work')).toContain('Stay inside it.');
    expect(await source.border?.(thing('task', 'F1'), 'review')).toContain('is a finding');
    expect(await source.border?.(thing('task', 'F3'), 'work')).toBeUndefined();
  });

  test('after triage and after a plan, a ferret whose task names no context is asked for one', async () => {
    const source = places();
    const say = async (verb: 'triage' | 'spec' | 'built', id = 'F3', ferret: string | undefined = HELPER) =>
      await source.says?.({ verb, task: thing('task', id), ...(ferret === undefined ? {} : { ferret }) });
    expect(await say('triage')).toContain('Name where F3 stands before its plan');
    expect(await say('spec')).toContain('write the plan again');
    expect(await say('built')).toBeUndefined();
    expect(await say('triage', 'F1')).toBeUndefined();
    expect(await source.says?.({ verb: 'triage', task: thing('task', 'F3') })).toBeUndefined();
  });

  test('a project with no file gets its one piece of advice once, and nothing waits', async () => {
    files = { contexts: [], notes: ['This project names no contexts.', 'more'] };
    const source = places();
    const say = async (project?: string) =>
      await source.says?.({
        verb: 'triage',
        task: { ...thing('task', 'F3'), ...(project === undefined ? {} : { project }) },
        ferret: HELPER,
      });
    expect([await say('shop'), await say('shop'), await say('garden'), await say(), await say()]).toEqual([
      'This project names no contexts.',
      undefined,
      'This project names no contexts.',
      'This project names no contexts.',
      undefined,
    ]);
    files = { contexts: known, notes: [] };
  });
});
