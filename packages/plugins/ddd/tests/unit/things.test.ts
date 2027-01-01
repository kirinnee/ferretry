import { describe, expect, test } from 'bun:test';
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

/** The spec of F1, as each test sets it. */
let spec: { readonly markdown?: string; readonly approved?: object } | undefined;
const NAMED = '- Stands in Orders.\n- Crosses into Stock: needs the free amount (new)\n';

const reads: ThingReads = {
  task: async id =>
    id === 'F1'
      ? { owner: LEAD, assignee: HELPER, effectiveTopic: { ferret: LEAD, id: 'A7' } as never, work: { spec } as never }
      : id === 'F2'
        ? { owner: LEAD, assignee: null, effectiveTopic: null, work: {} as never }
        : undefined,
  ask: async ref =>
    ({
      A3: { type: 'choice', raisedBy: 'agent', from: HELPER, about: { kind: 'task', ref: 'F1' } },
      A5: { type: 'choice', raisedBy: 'daemon', raiser: 'gate', from: HELPER, about: { kind: 'task', ref: 'F1' } },
      A6: { type: 'choice', raisedBy: 'agent', request: { kind: 'x' }, from: HELPER, about: { kind: 'machine' } },
      A4: { type: 'choice', about: { kind: 'machine' } },
      A7: { type: 'topic', raisedBy: 'human', from: LEAD, about: { kind: 'machine' } },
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
  test('never an item Ferretry asks about the ferret, nor a Request: its words would stand above the owner’s yes', async () => {
    for (const id of ['A5', 'A6']) {
      expect([id, await things.reach(id, HELPER), await things.reach(id, LEAD)]).toEqual([id, undefined, undefined]);
      expect(await things.reach(id, undefined)).toEqual({});
    }
    expect(await things.reach('A7', LEAD)).toEqual({});
  });
});

describe('the mark a thing shows, by its id alone', () => {
  const things = new Things(reads, book());
  test('its own, that of the tasks an item is about, that of a topic’s tasks, or none', async () => {
    const shown = async (id: string) => (await things.shownById(id))?.contexts.map(each => each.name);
    expect([await shown('F1'), await shown('F3')]).toEqual([['Orders'], undefined]);
    expect([await shown('A3'), await shown('A4'), await shown('A7')]).toEqual([
      ['Orders'],
      ['Orders', 'Stock'],
      ['Orders'],
    ]);
    expect(await shown('A99')).toBeUndefined();
  });

  test('an item and a topic say each crossing of their tasks: the owner decides there, and none may go unsaid', async () => {
    for (const id of ['A3', 'A4', 'A7'])
      expect((await things.shownById(id))?.crossings).toEqual([{ context: 'Stock', why: 'needs the free amount' }]);
    expect((await things.shownById('F2'))?.crossings).toEqual([]);
  });
});

describe('what ddd adds in the general places', () => {
  let files: ContextsRead = { contexts: known, notes: [] };
  const places = () => dddPlaces(new Things(reads, book()), { read: async () => files }, 'fy');
  const thing = (kind: 'task' | 'topic' | 'item', id: string) => ({ kind, id });

  test('the plan lines and both border texts, only where a mark stands', async () => {
    const source = places();
    const plan = (id: string) => ({ task: thing('task', id), version: 1, markdown: '' });
    expect((await source.planLines?.(plan('F1')))?.map(line => line.decision)).toEqual([undefined, true]);
    expect(await source.planLines?.(plan('F3'))).toEqual([]);
    expect(await source.border?.(thing('task', 'F1'), 'work')).toContain('Stay inside it.');
    expect(await source.border?.(thing('task', 'F1'), 'review')).toContain('is a finding');
    expect(await source.border?.(thing('task', 'F3'), 'work')).toBeUndefined();
  });

  test('a reviewer reads a crossing as agreed only when the plan somebody said yes to names it', async () => {
    const reviewed = async () => await places().border?.(thing('task', 'F1'), 'review');
    for (const each of [undefined, { markdown: NAMED }, { markdown: '- Stays in Orders.', approved: {} }]) {
      spec = each;
      expect(await reviewed()).not.toContain('Named crossings');
    }
    spec = { markdown: NAMED, approved: {} };
    expect(await reviewed()).toContain('Named crossings: Stock (needs the free amount)');
    spec = undefined;
  });

  test('after a plan that does not name a crossing, its ferret is asked to write it again', async () => {
    const say = async (verb: 'triage' | 'spec') =>
      await places().says?.({ verb, stage: verb, task: thing('task', 'F1'), ferret: HELPER });
    spec = { markdown: NAMED };
    expect(await say('spec')).toBeUndefined();
    spec = { markdown: '- Stays in Orders.' };
    expect(await say('spec')).toContain('Missing: Stock');
    expect(await say('triage')).toBeUndefined();
    spec = undefined;
    expect(await say('spec')).toBeUndefined();
  });

  test('after triage and after a plan, a ferret whose task names no context is asked for one', async () => {
    const source = places();
    const say = async (verb: 'triage' | 'spec' | 'built', id = 'F3', ferret: string | undefined = HELPER) =>
      await source.says?.({ verb, stage: verb, task: thing('task', id), ...(ferret === undefined ? {} : { ferret }) });
    expect(await say('triage')).toContain('Name where F3 stands before its plan');
    expect(await say('spec')).toContain('write the plan again');
    expect(await say('built')).toBeUndefined();
    expect(await say('triage', 'F1')).toBeUndefined();
    expect(await source.says?.({ verb: 'triage', stage: 'triage', task: thing('task', 'F3') })).toBeUndefined();
  });

  test('a project with no file gets its one piece of advice once, and nothing waits', async () => {
    files = { contexts: [], notes: ['This project names no contexts.', 'more'] };
    const source = places();
    const say = async (project?: string) =>
      await source.says?.({
        verb: 'triage',
        stage: 'triage',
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

  test('a project with no file is told once, a file that cannot be read after that is told once, and then nothing is told again', async () => {
    const source = places();
    const say = async (project: string) =>
      await source.says?.({
        verb: 'triage',
        stage: 'triage',
        task: { ...thing('task', 'F3'), project },
        ferret: HELPER,
      });
    const NONE = 'This project names no contexts.';
    const BROKEN = 'This project’s CONTEXTS.yaml is not readable, so no context is known here.';
    files = { contexts: [], notes: [NONE] };
    const none = [await say('shop'), await say('shop')];
    files = { contexts: [], notes: [BROKEN] };
    const broken = [await say('shop'), await say('shop'), await say('garden'), await say('garden')];
    files = { contexts: [], notes: [NONE] };
    const again = [await say('shop'), await say('garden')];
    files = { contexts: [], notes: [] };
    const nothing = [await say('shop')];
    expect([none, broken, again, nothing]).toEqual([
      [NONE, undefined],
      [BROKEN, undefined, BROKEN, undefined],
      [undefined, NONE],
      [undefined],
    ]);
    files = { contexts: known, notes: [] };
  });
});
