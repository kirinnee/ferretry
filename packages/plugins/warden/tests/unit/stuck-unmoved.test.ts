import { describe, it } from 'bun:test';
import should from 'should';
import { cardUnmoved } from '../../daemon/lib/stuck-unmoved.ts';
import { taskView } from './board-fixtures.ts';

const SINCE = '2026-07-31T00:00:00.000Z';
const before = '2026-07-30T23:00:00.000Z';
const after = '2026-07-31T01:00:00.000Z';

const card = (over: Parameters<typeof taskView>[1] = {}, at: string = before) =>
  taskView(
    { owner: 'worker', assignee: 'worker' },
    {
      activity: 'active',
      history: [{ seq: 1, at, actor: { kind: 'ferret', ferret: 'lead' }, type: 'created', laneId: 'doing' } as never],
      ...over,
    },
  );

describe('a remembered card that has not moved', () => {
  it('should be unmoved while it is open, in its lane, unblocked and with no event after it was first seen stuck', () => {
    should(cardUnmoved(card(), { since: SINCE, lane: 'doing' })).be.true();
    should(cardUnmoved(card(), { since: SINCE, lane: undefined })).be.true();
  });

  it('should have moved when it is dropped, or in a lane that is never stale (closed)', () => {
    should(
      cardUnmoved(card({ dropped: { at: SINCE, by: 'owner', reason: 'x' } as never }), { since: SINCE, lane: 'doing' }),
    ).be.false();
    should(cardUnmoved(card({ lane: 'done' as never }), { since: SINCE, lane: 'doing' })).be.false();
  });

  it('should have moved when it stands in another lane than when it was first seen stuck', () => {
    should(cardUnmoved(card({ lane: 'spec' as never }), { since: SINCE, lane: 'doing' })).be.false();
  });

  it('should have moved when it is blocked', () => {
    should(cardUnmoved(card({ blockedBy: [{ id: 'F9' }] as never }), { since: SINCE, lane: 'doing' })).be.false();
    should(cardUnmoved(card({ blocked: { reason: 'waits' } as never }), { since: SINCE, lane: 'doing' })).be.false();
  });

  it('should have moved when an event of its own came after the Warden first saw it stuck', () => {
    should(cardUnmoved(card({}, after), { since: SINCE, lane: 'doing' })).be.false();
  });

  it('should count an event time that cannot be read, or a first sight that cannot be read, as moved', () => {
    should(cardUnmoved(card({}, 'not a time'), { since: SINCE, lane: 'doing' })).be.false();
    should(cardUnmoved(card(), { since: 'not a time', lane: 'doing' })).be.false();
  });
});
