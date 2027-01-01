import { describe, it } from 'bun:test';
import should from 'should';
import { RequestMetaSchema } from '../../../contract/v2/index.ts';
import { RulesAgenda } from '../../../daemon/lib/rules/agenda.ts';
import type { AsksService } from '../../../daemon/lib/service.ts';

const own = { id: 'A1', state: 'open', raisedBy: 'agent', raiser: 'lead', from: 'lead', version: 3 };
const world = () => {
  const rows = new Map<string, object>([['A1', own]]);
  const closed: unknown[][] = [];
  const queries: unknown[] = [];
  let consumed = true;
  const pages: { rows: { id: string }[]; next: string | null }[] = [];
  const asks = {
    show: async (id: string) => rows.get(id),
    closeIfRevision: async (...args: unknown[]) => {
      RequestMetaSchema.parse(args[4]);
      closed.push(args);
      return { consumed };
    },
    find: async (...args: unknown[]) => {
      queries.push(args);
      return pages.shift() ?? { rows: [], next: null };
    },
  } as unknown as Pick<AsksService, 'show' | 'find' | 'closeIfRevision'>;
  return {
    subject: new RulesAgenda(asks),
    rows,
    closed,
    queries,
    pages,
    moved: () => {
      consumed = false;
    },
  };
};

describe('the one item showing a ferret’s rules', () => {
  it('should accept only an open item the ferret itself raised for itself', async () => {
    const w = world();
    should(await w.subject.isOwnOpen('lead', 'A1')).be.true();
    for (const over of [{ state: 'answered' }, { raisedBy: 'daemon' }, { raiser: 'other' }, { from: 'other' }]) {
      w.rows.set('A1', { ...own, ...over });
      should(await w.subject.isOwnOpen('lead', 'A1')).be.false();
      await w.subject.close('lead', 'A1');
    }
    should(await w.subject.isOwnOpen('lead', 'A2')).be.false();
    await w.subject.close('lead', 'A2');
    should(w.closed).deepEqual([]);
  });

  it('should settle the version read, quietly, and refuse to consume a changed item', async () => {
    const w = world();
    await w.subject.close('lead', 'A1');
    should(w.closed).deepEqual([
      [
        'asks',
        'A1',
        3,
        { reason: 'approved' },
        {
          by: 'host',
          requestId: 'rules-settled:A1:3',
        },
      ],
    ]);
    w.moved();
    await should(w.subject.close('lead', 'A1')).be.rejectedWith('the item changed while its rules were being settled');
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
    should(w.closed[0]).deepEqual([
      'asks',
      'A2',
      2,
      { reason: 'superseded' },
      {
        requestId: 'rules-shown:A2:2',
      },
    ]);
  });
  it('should settle an item for the longest ferret id without exceeding the request-id limit', async () => {
    const w = world();
    const ferret = 'f'.repeat(128);
    w.rows.set('A1', { ...own, raiser: ferret, from: ferret });
    await w.subject.close(ferret, 'A1');
    should(w.closed).have.length(1);
  });
});
