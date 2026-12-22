import { describe, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { PACK_STATUS_MAX, PackEventsSchema, type PackRow } from '../../../contract/index.ts';
import { buildPackEvents, eventLimit, type PackEventFact } from '../../../daemon/lib/pack-events.ts';

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const at = (minutesAgo: number): Instant => new Date(NOW - minutesAgo * 60_000).toISOString() as Instant;
const ROOT = { id: 'lead', name: 'lead' };
/** A member born `born` minutes ago whose state last changed `changed` minutes ago. */
const fact = (id: string, born: number, changed: number, extra: Partial<PackEventFact> = {}): PackEventFact => ({
  id,
  name: id,
  state: 'running',
  createdAt: at(born),
  stateAt: at(changed),
  ...extra,
});
const pr = (extra: Partial<NonNullable<PackRow['pr']>>): NonNullable<PackRow['pr']> => ({
  number: 7,
  url: 'https://example.test/7',
  state: 'open',
  draft: false,
  checks: 'passing',
  ...extra,
});

describe('eventLimit', () => {
  it('should default, clamp and ignore junk', () => {
    should(eventLimit(undefined)).equal(50);
    should(eventLimit(null)).equal(50);
    should(eventLimit('  ')).equal(50);
    should(eventLimit('abc')).equal(50);
    should(eventLimit('0')).equal(50);
    should(eventLimit('2.5')).equal(50);
    should(eventLimit('7')).equal(7);
    should(eventLimit('99999')).equal(200);
  });
});

describe('buildPackEvents', () => {
  it('should say who started whom, newest first', () => {
    const out = buildPackEvents(ROOT, [fact('a', 100, 100), fact('b', 50, 50, { parent: 'a' })], 50, NOW);
    PackEventsSchema.parse(out);
    should(out.events.map(event => event.text)).eql(['a started b', 'lead started a']);
  });
  it('should date a PR by GitHub’s own times, and a state by the Ferrets record’s', () => {
    const out = buildPackEvents(
      ROOT,
      [
        fact('mg', 90, 20, {
          pr: pr({ state: 'merged', openedAt: at(300), mergedAt: at(200) }),
          state: 'ended',
        }),
        fact('dr', 90, 30, { pr: pr({ draft: true, openedAt: at(60) }), state: 'waiting' }),
      ],
      50,
      NOW,
    );
    const by = (kind: string) => out.events.find(event => event.kind === kind);
    should(by('merged')?.at).equal(at(200));
    should(by('merged')?.text).equal('mg’s #7 merged');
    should(by('pr-opened')?.at).equal(at(60));
    should(by('pr-opened')?.text).equal('dr opened draft #7');
    should(by('ended')?.at).equal(at(20));
    should(by('idle')?.at).equal(at(30));
    should(by('idle')?.text).equal('dr is at its prompt');
    should(out.total).equal(out.events.length);
  });
  it('should not move an old merge when the ferret changes state', () => {
    const merge = at(500);
    const before = buildPackEvents(
      ROOT,
      [fact('m', 900, 400, { pr: pr({ state: 'merged', mergedAt: merge }) })],
      50,
      NOW,
    );
    const later = buildPackEvents(ROOT, [fact('m', 900, 1, { pr: pr({ state: 'merged', mergedAt: merge }) })], 50, NOW);
    should(later.events.find(event => event.kind === 'merged')?.at).equal(merge);
    should(later.events.map(event => event.text)).eql(before.events.map(event => event.text));
  });
  it('should say a fact with no source time as current status, never as an event', () => {
    const out = buildPackEvents(
      ROOT,
      [
        fact('ci', 90, 40, { pr: pr({ checks: 'failing', openedAt: at(80) }) }),
        fact('plain', 90, 40, { pr: pr({}) }),
        fact('drafty', 90, 40, { pr: pr({ draft: true }) }),
        fact('old', 90, 40, { pr: pr({ state: 'merged' }), state: 'ended' }),
        fact('ask', 90, 10, { state: 'needs-you' }),
        fact('closed', 90, 10, { pr: pr({ state: 'closed' }) }),
      ],
      50,
      NOW,
    );
    PackEventsSchema.parse(out);
    should(out.events.map(event => event.kind).filter(kind => kind !== 'started')).eql(['ended', 'pr-opened']);
    should(out.status.map(line => `${line.kind}:${line.text}`)).eql([
      'asked:ask is waiting on you',
      'ci-failing:ci’s #7: CI failing',
      'pr-open:drafty has draft #7 open',
      'pr-open:plain has #7 open',
      'pr-merged:old’s #7 is merged',
    ]);
    should(out.statusTotal).equal(5);
  });
  it('should cut to the limit, count the whole, and bound the status lines', () => {
    const rows = Array.from({ length: 60 }, (_, i) => fact(`f${i}`, 100 + i, 100 + i, { state: 'needs-you' }));
    const out = buildPackEvents(ROOT, rows, 4, NOW);
    should(out.total).equal(60);
    should(out.events).have.length(4);
    should(out.status).have.length(PACK_STATUS_MAX);
    should(out.statusTotal).equal(60);
  });
  it('should fall back to the root name for a parent it does not list', () => {
    const out = buildPackEvents(ROOT, [fact('x', 5, 5, { parent: 'gone' })], 5, NOW);
    should(out.events[0]?.text).equal('lead started x');
  });
});
