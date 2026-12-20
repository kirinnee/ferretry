import { describe, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { PackEventsSchema, type PackRow, type PackTable } from '../../../contract/index.ts';
import { buildPackEvents, eventLimit, type PackFerretTimes } from '../../../daemon/lib/pack-events.ts';

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const at = (minutesAgo: number): Instant => new Date(NOW - minutesAgo * 60_000).toISOString() as Instant;
const row = (id: string, extra: Partial<PackRow> = {}): PackRow => ({
  id,
  name: id,
  depth: 1,
  model: 'm',
  state: 'running',
  ferretState: 'working',
  ...extra,
});
const times = (rows: Record<string, [number, number]>): Map<string, PackFerretTimes> =>
  new Map(Object.entries(rows).map(([id, [born, changed]]) => [id, { createdAt: at(born), stateAt: at(changed) }]));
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
  const table = (rows: PackRow[]): PackTable => ({
    root: { id: 'lead', name: 'lead' },
    at: at(0),
    endedWindowMs: 7_200_000,
    rows,
  });
  it('should say who started whom, newest first', () => {
    const out = buildPackEvents(
      table([row('a'), row('b', { parent: 'a', depth: 2 })]),
      times({ a: [100, 100], b: [50, 50] }),
      50,
      NOW,
    );
    PackEventsSchema.parse(out);
    should(out.events.map(event => event.text)).eql(['a started b', 'lead started a']);
  });
  it('should fold PR and state words into events', () => {
    const out = buildPackEvents(
      table([
        row('ci', { pr: pr({ checks: 'failing' }) }),
        row('dr', { pr: pr({ draft: true }), state: 'waiting', ferretState: 'idle' }),
        row('mg', { pr: pr({ state: 'merged' }), state: 'ended', ferretState: 'stopped', endedAt: at(3) }),
        row('ask', { state: 'needs-you', ferretState: 'idle' }),
      ]),
      times({ ci: [90, 40], dr: [90, 30], mg: [90, 20], ask: [90, 10] }),
      50,
      NOW,
    );
    const kinds = out.events.filter(event => event.kind !== 'started').map(event => `${event.kind}:${event.text}`);
    should(kinds).containDeep([
      'asked:ask asked you a question',
      'ended:mg finished',
      'merged:mg’s #7 merged',
      'idle:dr is at its prompt',
      'pr-opened:dr opened draft #7',
      'ci-failed:ci’s #7: CI failing',
    ]);
    should(out.total).equal(out.events.length);
  });
  it('should open a plain PR and fall back to the state time for an ended row with no end time', () => {
    const out = buildPackEvents(
      table([row('p', { pr: pr({}) }), row('e', { state: 'ended', ferretState: 'stopped' })]),
      times({ p: [9, 9], e: [9, 2] }),
      50,
      NOW,
    );
    should(out.events.find(event => event.text === 'p opened #7')?.kind).equal('pr-opened');
    should(out.events.find(event => event.kind === 'ended')?.at).equal(at(2));
  });
  it('should cut to the limit, count the whole, and skip a ferret with unknown times', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(`f${i}`));
    const known = times(
      Object.fromEntries(rows.slice(1).map((r, i) => [r.id, [100 + i, 100 + i] as [number, number]])),
    );
    const out = buildPackEvents(table(rows), known, 4, NOW);
    should(out.total).equal(9);
    should(out.events).have.length(4);
  });
  it('should fall back to the root name for a parent it does not list', () => {
    const out = buildPackEvents(table([row('x', { parent: 'gone' })]), times({ x: [5, 5] }), 5, NOW);
    should(out.events[0]?.text).equal('lead started x');
  });
});
