import { describe, it } from 'bun:test';
import should from 'should';
import { buildLeadReport, causeDetail, leadMessage } from '../../daemon/lib/lead-report.ts';
import { type SpendCapEvent, spendCapRequests } from '../../daemon/lib/spend-cap-leads.ts';
import type { WardenSessionView } from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

/** A login hit its hard spend cap and Usage stopped its ferrets: each stopped ferret's live lead is told ONCE. */

type Spec = {
  readonly id: string;
  readonly parent?: string;
  readonly status?: 'running' | 'stopped';
  readonly mode?: 'auto' | 'interactive';
};

const fleetOf = (...specs: readonly Spec[]): ReadonlyMap<string, WardenSessionView> =>
  new Map(
    specs.map(spec => {
      const base = session({ id: spec.id, status: spec.status ?? 'stopped', mode: spec.mode ?? 'auto' });
      return [
        spec.id,
        { ...base, config: { ...base.config, ...(spec.parent === undefined ? {} : { parent: spec.parent }) } },
      ];
    }),
  );

const event = (...ids: readonly string[]): SpendCapEvent => ({
  ref: 'budget:work:daily:2026-12-23T00:00:00.000Z',
  login: 'work',
  period: 'daily',
  limit: '$50.00',
  resets: 'Wed 00:00 (America/Los_Angeles)',
  stopped: ids.map(id => ({ id, name: `n-${id}` })),
});

describe('spendCapRequests', () => {
  it('should make ONE request per lead, naming every one of that lead’s stopped ferrets', () => {
    const fleet = fleetOf(
      { id: 'boss', status: 'running' },
      { id: 'a', parent: 'boss' },
      { id: 'b', parent: 'boss' },
      { id: 'other', status: 'running' },
      { id: 'c', parent: 'other' },
    );

    const requests = spendCapRequests(event('a', 'b', 'c'), fleet);

    should(requests.map(request => [request.sessionId, request.causeKey, request.leadOnly])).eql([
      ['a', 'budget:work:daily:2026-12-23T00:00:00.000Z:boss', true],
      ['c', 'budget:work:daily:2026-12-23T00:00:00.000Z:other', true],
    ]);
    should(requests[0]?.cause).match({ kind: 'spend_cap', ferrets: [{ id: 'a' }, { id: 'b' }] });
    // What tells one occurrence from another is the period it resets: a new period is a new line.
    should(requests.map(request => causeDetail(request.cause))).eql(Array(2).fill('Wed 00:00 (America/Los_Angeles)'));
  });

  it('should skip a ferret with no live lead, a top-level one or one whose lead finished, and tell a lead the owner chats with', () => {
    const fleet = fleetOf(
      { id: 'top' },
      { id: 'chat', status: 'running', mode: 'interactive' },
      { id: 'under-chat', parent: 'chat' },
      { id: 'gone' },
      { id: 'orphan', parent: 'gone' },
    );

    should(spendCapRequests(event('top', 'orphan'), fleet)).eql([]);
    should(spendCapRequests(event('top', 'under-chat', 'orphan'), fleet).map(each => each.sessionId)).eql([
      'under-chat',
    ]);
  });

  it('should make nothing when no ferret was stopped', () => {
    should(spendCapRequests(event(), fleetOf({ id: 'boss', status: 'running' }))).eql([]);
  });
});

describe('the lead’s line for a spend cap', () => {
  it('should name the login, the limit, the reset and each stopped ferret, and offer resume, a move or leaving it', () => {
    const [request] = spendCapRequests(
      event('a', 'b'),
      fleetOf({ id: 'boss', status: 'running' }, { id: 'a', parent: 'boss' }, { id: 'b', parent: 'boss' }),
    );
    if (request === undefined) throw new Error('no request');

    const text = leadMessage(buildLeadReport({ id: 'a', name: 'n-a' }, request.cause));

    should(text).match(/Login "work" reached its \$50\.00 daily spend limit/u);
    should(text).match(/n-a \(a\), n-b \(b\)/u);
    should(text).match(/resets Wed 00:00 \(America\/Los_Angeles\)/u);
    should(text).match(/`fy resume a`, then `fy resume b`/u);
    should(text).match(/`fy ferret move a -a <runtime>`/u);
    should(text).match(/No reply is needed/u);
  });
});
