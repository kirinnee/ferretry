import { describe, it } from 'bun:test';
import should from 'should';
import { RequestMetaSchema, type AgendaRead } from '../../../contract/v2/index.ts';
import { RulesAgenda } from '../../../daemon/lib/rules/agenda.ts';
import type { AsksService } from '../../../daemon/lib/service.ts';

const own = { id: 'A1', type: 'agenda', state: 'open', raisedBy: 'agent', raiser: 'lead', from: 'lead', version: 3 };
const information = { page: { type: 'got-it' }, action: { type: 'got-it' } };
const world = () => {
  const rows = new Map<string, object>([['A1', own]]);
  const reads = new Map<string, object>([['A1', information]]);
  const closed: unknown[][] = [];
  const queries: unknown[] = [];
  let attempts: (() => boolean) | undefined;
  const pages: { rows: { id: string }[]; next: string | null }[] = [];
  const asks = {
    show: async (id: string) => rows.get(id),
    closeIfRevision: async (...args: unknown[]) => {
      RequestMetaSchema.parse(args[4]);
      closed.push(args);
      return { consumed: attempts?.() ?? true };
    },
    find: async (...args: unknown[]) => {
      queries.push(args);
      return pages.shift() ?? { rows: [], next: null };
    },
  } as unknown as Pick<AsksService, 'show' | 'find' | 'closeIfRevision'>;
  return {
    subject: new RulesAgenda(asks, async ref => reads.get(ref) as AgendaRead | undefined),
    rows,
    reads,
    closed,
    queries,
    pages,
    closing: (run: () => boolean) => {
      attempts = run;
    },
  };
};

describe('the one item showing a ferret’s rules', () => {
  it('should accept only an open item the ferret itself raised for itself', async () => {
    const w = world();
    should(await w.subject.isOwnOpen('lead', 'A1')).be.true();
    for (const over of [
      { state: 'answered' },
      { raisedBy: 'daemon' },
      { raiser: 'other' },
      { from: 'other' },
      { type: 'notice' },
    ]) {
      w.rows.set('A1', { ...own, ...over });
      should(await w.subject.isOwnOpen('lead', 'A1')).be.false();
      await w.subject.close('lead', 'A1', 'approved');
    }
    should(await w.subject.isOwnOpen('lead', 'A2')).be.false();
    await w.subject.close('lead', 'A2', 'approved');
    should(w.closed).deepEqual([]);
  });

  it('should refuse an item that asks anything else, by its structured type, action and attached requests', async () => {
    const w = world();
    for (const over of [
      { page: { type: 'choice', options: [{ label: 'Yes' }, { label: 'No' }] } },
      { page: { type: 'form', fields: [{ id: 'answer' }] } },
      { page: { type: 'todo' } },
      { page: { type: 'long-form' } },
      { page: undefined },
      { action: { type: 'choice' } },
      { request: {} },
      { answering: true },
      { hungMore: true },
      { hung: [{ state: 'waiting' }] },
      { requests: [{ state: 'open' }] },
    ]) {
      w.reads.set('A1', { ...information, ...over });
      should(await w.subject.isOwnOpen('lead', 'A1')).be.false();
      await w.subject.close('lead', 'A1', 'approved');
    }
    w.reads.delete('A1');
    should(await w.subject.isOwnOpen('lead', 'A1')).be.false();
    should(w.closed).deepEqual([]);
    w.reads.set('A1', { ...information, hung: [{ state: 'ended' }], requests: [{ state: 'dismissed' }] });
    should(await w.subject.isOwnOpen('lead', 'A1')).be.true();
  });

  it('should settle the version read quietly with the outcome it was given', async () => {
    const w = world();
    await w.subject.close('lead', 'A1', 'approved');
    should(w.closed).deepEqual([
      ['asks', 'A1', 3, { reason: 'approved' }, { by: 'host', requestId: 'rules-settled:A1:3' }],
    ]);
    await w.subject.close('lead', 'A1', 'withdrawn');
    should(w.closed[1]?.[3]).deepEqual({ reason: 'withdrawn' });
  });

  it('should read a moved version afresh and close it once, then stop if the version moves twice', async () => {
    const w = world();
    let attempts = 0;
    w.closing(() => {
      attempts++;
      w.rows.set('A1', { ...own, version: 4 });
      return attempts > 1;
    });
    await w.subject.close('lead', 'A1', 'approved');
    should(w.closed.map(args => args[2])).deepEqual([3, 4]);
    w.closing(() => false);
    await should(w.subject.close('lead', 'A1', 'approved')).be.rejectedWith(
      'the item changed twice while its rules were being settled',
    );
    should(w.closed).have.length(4);
  });

  it('should leave a question open when it appears between the first look and the close retry', async () => {
    const w = world();
    w.closing(() => {
      w.rows.set('A1', { ...own, version: 4 });
      w.reads.set('A1', { ...information, page: { type: 'choice' } });
      return false;
    });
    await w.subject.close('lead', 'A1', 'approved');
    should(w.closed).have.length(1);
  });

  it('should remove only notices for rules shown on the item, across pages', async () => {
    const w = world();
    const notices = [
      { id: 'A2', raiseKey: 'rule-notice:lead:add:R1:stamp' },
      { id: 'A3', raiseKey: 'rule-notice:lead:replace:R2:stamp' },
      { id: 'A4', raiseKey: 'rule-notice:lead:drop:R1:stamp' },
      { id: 'A5', raiseKey: 'rule-notice:lead:add:R9:stamp' },
      { id: 'A6' },
    ];
    for (const notice of notices) w.rows.set(notice.id, { ...notice, version: 2 });
    w.pages.push({ rows: [...notices, { id: 'A7' }], next: 'next-page' }, { rows: [], next: null });
    await w.subject.clearNotices('lead', ['R1', 'R2']);
    should(w.closed.map(args => args[1])).deepEqual(['A2', 'A3']);
    should(w.queries).deepEqual([
      ['asks', { state: ['open'], keyPrefix: 'rule-notice:lead:', limit: 200 }],
      ['asks', { state: ['open'], keyPrefix: 'rule-notice:lead:', limit: 200, cursor: 'next-page' }],
    ]);
    should(w.closed[0]).deepEqual(['asks', 'A2', 2, { reason: 'superseded' }, { requestId: 'rules-shown:A2:2' }]);
  });

  it('should settle an item for the longest ferret id without exceeding the request-id limit', async () => {
    const w = world();
    const ferret = 'f'.repeat(128);
    w.rows.set('A1', { ...own, raiser: ferret, from: ferret });
    await w.subject.close(ferret, 'A1', 'approved');
    should(w.closed).have.length(1);
  });
});
