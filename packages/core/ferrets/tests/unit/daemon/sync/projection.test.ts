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
  test('carries what the list reads, with the folder, and no id, handle, notice or harness', () => {
    const summary = ferretSummary({ id: 'a', title: 'Fix it', task: 'F12', notice: 'a launch sentence' });
    const row = fleetRow(summary) as Record<string, unknown>;
    expect(row).toMatchObject({ name: 'a', title: 'Fix it', state: 'idle', folder: '/work/project' });
    for (const left of ['id', 'notice', 'task', 'harness', 'runner', 'role', 'createdAt', 'handle', 'waiting'])
      expect(row).not.toHaveProperty(left);
  });

  test('says who a ferret waits for and what, in the few words a mark needs, and nothing of its deadline', () => {
    const waiting = fleetRow(
      ferretSummary({ id: 'w', waiting: { since: SINCE, peerName: 'river', condition: 'review', until: SINCE } }),
    );
    expect(waiting).toMatchObject({ waiting: { peerName: 'river', condition: 'review' } });
    expect(JSON.stringify(waiting)).not.toContain('until');
    const working = fleetRow(ferretSummary({ id: 'k', working: { since: SINCE, until: SINCE, why: 'building' } }));
    expect(JSON.stringify(working)).not.toContain('building');
    expect(working).not.toHaveProperty('working');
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

  test('a window that left rows out keeps saying so until everything fits with a tenth to spare', () => {
    const whole = fleetWindow(summaries);
    const bytes = JSON.stringify(whole.document).length;
    // Fits, but not by a tenth: a window that was cut stays cut. A fresh one is whole. With room to spare it lets go.
    const tight = Math.ceil(bytes / 0.95);
    expect(fleetWindow(summaries, tight, true).more).toBe(true);
    expect(fleetWindow(summaries, tight, false).more).toBe(false);
    expect(fleetWindow(summaries, Math.ceil(bytes / 0.5), true).more).toBe(false);
    expect(fleetWindow(summaries, tight, true).document).toEqual(whole.document);
  });

  test('past the bound the stopped ones are left out first, then the older running ones, and more says so', () => {
    expect(ids(rowBytes * 2 + 60)).toEqual(['b', 'a']);
    expect(ids(rowBytes + 30)).toEqual(['b']);
    expect(fleetWindow(summaries, rowBytes + 30).more).toBe(true);
    expect(fleetWindow(summaries, 4)).toEqual({ document: {}, more: true });
    expect(fleetWindow([], 4)).toEqual({ document: {}, more: false });
  });

  test('a pinned stopped ferret is kept before the other stopped ones, and always after every running one', () => {
    const pinned = ferretSummary({ id: 'p', state: 'stopped', pinnedAt: SINCE as never });
    const all = [pinned, must(stopped[0]), must(running[0])];
    expect(Object.keys(fleetWindow(all).document as object)).toEqual(['a', 'p', 'c']);
    const oneRow = jsonBytes('a') + jsonBytes(fleetRow(must(running[0]))) + 2;
    // room for the running one and one more: the pinned stopped ferret wins that place
    const pinnedRow = jsonBytes('p') + jsonBytes(fleetRow(pinned)) + 2;
    expect(Object.keys(fleetWindow(all, 2 + oneRow + pinnedRow).document as object)).toEqual(['a', 'p']);
    // no room for any stopped ferret: only running ones, so a stopped row in the window proves every running one is in it
    expect(Object.keys(fleetWindow(all, 2 + oneRow + 2).document as object)).toEqual(['a']);
  });

  test('the document never passes its bound', () => {
    const many = Array.from({ length: 300 }, (_, n) => ferretSummary({ id: `f${n}`, title: 'x'.repeat(120) }));
    const window = fleetWindow(many);
    expect(jsonBytes(window.document)).toBeLessThanOrEqual(FLEET_WINDOW_MAX_BYTES);
    expect(window.more).toBe(true);
  });
});
