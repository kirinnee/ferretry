import { describe, expect, test } from 'bun:test';
import { jsonBytes } from '@ferretry/kernel/contract';
import { ferretSummary } from '../../../../contract/testing/index.ts';
import {
  FLEET_OBJECT,
  ferretObject,
  ferretOfObject,
  ferretStatus,
  FLEET_WINDOW_MAX_BYTES,
  fleetRow,
  fleetWindow,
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

describe('fleetWindow', () => {
  const running = ['a', 'b'].map(id => ferretSummary({ id }));
  const stopped = ['c', 'd'].map(id => ferretSummary({ id, state: 'stopped' }));
  // Oldest first, as the registry lists them: an old running one before newer stopped ones.
  const summaries = [must(running[0]), must(stopped[0]), must(running[1]), must(stopped[1])];
  const rowBytes = JSON.stringify({ a: fleetRow(must(running[0])) }).length;
  const ids = (maxBytes: number): string[] => Object.keys(fleetWindow(summaries, maxBytes).document as object);

  test('every ferret, the running ones first, newest first within each, while all fit', () => {
    const window = fleetWindow(summaries);
    expect(Object.keys(window.document as object)).toEqual(['b', 'a', 'd', 'c']);
    expect(window.more).toBe(false);
    expect((window.document as Record<string, unknown>).a).toBe(fleetRow(must(running[0])));
  });

  test('past the bound the stopped ones are left out first, then the older running ones, and more says so', () => {
    expect(ids(rowBytes * 2 + 60)).toEqual(['b', 'a']);
    expect(ids(rowBytes + 30)).toEqual(['b']);
    expect(fleetWindow(summaries, rowBytes + 30).more).toBe(true);
    expect(fleetWindow(summaries, 4)).toEqual({ document: {}, more: true });
    expect(fleetWindow([], 4)).toEqual({ document: {}, more: false });
  });

  test('the document never passes its bound', () => {
    const many = Array.from({ length: 300 }, (_, n) => ferretSummary({ id: `f${n}`, title: 'x'.repeat(120) }));
    const window = fleetWindow(many);
    expect(jsonBytes(window.document)).toBeLessThanOrEqual(FLEET_WINDOW_MAX_BYTES);
    expect(window.more).toBe(true);
  });
});
