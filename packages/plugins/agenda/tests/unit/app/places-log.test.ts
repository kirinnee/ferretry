/** THE LOG'S MERGE: sources in newest-first order, and a page never shows an entry out of order. */

import { describe, expect, it } from 'bun:test';
import { archivedEntry, auditEntry, closedEntry, logHasMore, mergeLog } from '../../../app/lib/places-log.ts';
import { row } from '../../support/app/ask-world.ts';

const at = (minute: number): string => `2026-12-09T10:${String(minute).padStart(2, '0')}:00.000Z`;
const keys = (entries: readonly { readonly key: string }[]): string[] => entries.map(entry => entry.key);

describe('a Log entry', () => {
  it('says how a closed agenda ended and opens it', () => {
    expect(closedEntry(row(1, { state: 'answered', from: 'ferret-1' }))).toMatchObject({
      key: 'ask:A1',
      kind: 'closed',
      detail: 'Answered',
      open: { ask: 'A1', ferret: 'ferret-1' },
    });
    // A Got it he acknowledged reads "Acknowledged" (the one word, from `closedWord`); every other answer reads "Answered".
    expect(closedEntry(row(5, { state: 'answered', type: 'notice' })).detail).toBe('Acknowledged');
    // A row carries no close reason (only the whole item does): a closed row without an answer reads plain "Closed".
    expect(closedEntry(row(2, { state: 'dismissed' })).detail).toBe('Closed');
    expect(closedEntry(row(3, { state: 'archived' })).detail).toBe('Closed');
  });

  it('says an archived topic is archived and opens it', () => {
    expect(archivedEntry(row(4, { type: 'topic', state: 'archived' }))).toMatchObject({
      key: 'topic:A4',
      kind: 'archived',
      detail: 'Topic archived',
    });
  });

  it('words an audit record, naming only a failure, and opens nothing', () => {
    const base = { at: at(1), event: 'device.paired', actor: { kind: 'host' }, outcome: 'succeeded' } as never;
    expect(auditEntry(base, 0)).toMatchObject({ kind: 'audit', title: 'device paired' });
    expect(auditEntry(base, 0).detail).toBeUndefined();
    expect(auditEntry(base, 0).open).toBeUndefined();
    expect(auditEntry({ ...(base as object), outcome: 'refused' } as never, 1).detail).toBe('Refused');
    expect(auditEntry({ ...(base as object), outcome: 'failed' } as never, 2).detail).toBe('Failed');
  });
});

describe('merging the sources', () => {
  const closed = (minute: number) => closedEntry(row(minute, { state: 'answered', at: at(minute) }));
  const archived = (minute: number) => archivedEntry(row(minute, { type: 'topic', state: 'archived', at: at(minute) }));

  it('lists every source newest first, a tie in the order the sources came', () => {
    const merged = mergeLog([
      { entries: [closed(30), closed(10)], more: false },
      { entries: [archived(20), { ...archived(30), key: 'topic:tie' }], more: false },
    ]);
    expect(keys(merged)).toEqual(['ask:A30', 'topic:tie', 'topic:A20', 'ask:A10']);
  });

  it('holds back what a source with more behind it could still be hiding something newer than', () => {
    // The closed source has only read down to minute 40; the archive read all the way down to 5.
    const sources = [
      { entries: [closed(50), closed(40)], more: true },
      { entries: [archived(45), archived(20), archived(5)], more: false },
    ];
    expect(keys(mergeLog(sources))).toEqual(['ask:A50', 'topic:A45', 'ask:A40']);
    expect(logHasMore(sources)).toBe(true);
    // Once the closed source's next page is read, the held-back ones come back in their place.
    const next = [
      { entries: [closed(50), closed(40), closed(10)], more: false },
      sources[1] as (typeof sources)[number],
    ];
    expect(keys(mergeLog(next))).toEqual(['ask:A50', 'topic:A45', 'ask:A40', 'topic:A20', 'ask:A10', 'topic:A5']);
    expect(logHasMore(next)).toBe(false);
  });

  it('is empty for no sources, and a source with more but nothing read hides nothing', () => {
    expect(mergeLog([])).toEqual([]);
    expect(
      keys(
        mergeLog([
          { entries: [], more: true },
          { entries: [closed(5)], more: false },
        ]),
      ),
    ).toEqual(['ask:A5']);
  });
});
