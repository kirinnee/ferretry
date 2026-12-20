import { describe, expect, test } from 'bun:test';
import { ferretSummary } from '../../../../contract/testing/index.ts';
import {
  FLEET_OBJECT,
  ferretObject,
  ferretOfObject,
  ferretStatus,
  fitFleet,
  fleetDocument,
  fleetRow,
} from '../../../../daemon/lib/sync/projection.ts';

/** The value, or a failed test that says it was missing. */
const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('expected a value');
  return value;
};

const SINCE = '2026-11-02T00:00:00.000Z';

describe('object ids', () => {
  test('the fleet is one object; a ferret is `ferret:<id>`', () => {
    expect(FLEET_OBJECT).toBe('fleet:rows');
    expect(ferretObject('abc-123')).toBe('ferret:abc-123');
    expect(ferretOfObject('ferret:abc-123')).toBe('abc-123');
    expect(ferretOfObject('ferret:')).toBeUndefined();
    expect(ferretOfObject('fleet:rows')).toBeUndefined();
  });
});

describe('fleetRow', () => {
  test('carries who the ferret is and where it stands, and no folder, handle or notice', () => {
    const summary = ferretSummary({ id: 'a', title: 'Fix it', task: 'F12', notice: 'a launch sentence' });
    const row = fleetRow(summary) as Record<string, unknown>;
    expect(row).toMatchObject({
      id: 'a',
      name: 'a',
      title: 'Fix it',
      state: 'idle',
      task: 'F12',
      harness: 'claude-code',
    });
    expect(row).not.toHaveProperty('folder');
    expect(row).not.toHaveProperty('notice');
    expect(row).not.toHaveProperty('waiting');
  });

  test('says THAT a ferret waits or works long, never what for', () => {
    const waiting = fleetRow(ferretSummary({ id: 'w', waiting: { since: SINCE, condition: 'a secret thing' } }));
    expect(waiting).toMatchObject({ waiting: true });
    expect(JSON.stringify(waiting)).not.toContain('secret thing');
    const working = fleetRow(ferretSummary({ id: 'k', working: { since: SINCE, until: SINCE, why: 'building' } }));
    expect(working).toMatchObject({ working: true });
    expect(JSON.stringify(working)).not.toContain('building');
  });

  test('the same summary gives the same row instance', () => {
    const summary = ferretSummary({ id: 'a' });
    expect(fleetRow(summary)).toBe(fleetRow(summary));
    expect(fleetRow(ferretSummary({ id: 'a' }))).not.toBe(fleetRow(summary));
  });
});

describe('ferretStatus', () => {
  test('is the whole summary as JSON, once per summary', () => {
    const summary = ferretSummary({ id: 'a', waiting: { since: SINCE, condition: 'review' } });
    const status = ferretStatus(summary);
    expect(status).toMatchObject({ id: 'a', folder: '/work/project', waiting: { condition: 'review' } });
    expect(ferretStatus(summary)).toBe(status);
  });
});

describe('fleetDocument and fitFleet', () => {
  const summaries = ['a', 'b', 'c'].map(id => ferretSummary({ id }));

  test('the document is the rows by id, in the order given', () => {
    expect(Object.keys(fleetDocument(summaries) as object)).toEqual(['a', 'b', 'c']);
  });

  test('a document that fits whole is cut to nothing less; one that does not keeps the newest rows and says more exist', () => {
    const document = fleetDocument(summaries);
    const one = JSON.stringify(fleetRow(must(summaries[0]))).length;
    const all = fitFleet(document, 100_000);
    expect(all).toEqual({ page: document, more: false });
    const cut = fitFleet(document, one * 2 + 40);
    expect(Object.keys(cut?.page as object)).toEqual(['c', 'b']);
    expect(cut?.more).toBe(true);
    expect(fitFleet(document, 4)).toEqual({ page: {}, more: true });
  });

  test('a document that is not an object has no page', () => {
    expect(fitFleet([1], 100)).toBeUndefined();
    expect(fitFleet(null, 100)).toBeUndefined();
    expect(fitFleet('x', 100)).toBeUndefined();
  });
});
