/** THE ONE PAIR "What changed" reads: the current document and the version it replaced, read as a pair or not at all (made-up documents). */

import { describe, expect, it } from 'bun:test';
import { changeReads, type DocumentChange, type DocumentVersions } from '../../../src/prose/document-versions.ts';

type Doc = { readonly text: string };

const differ = (before: Doc, after: Doc): readonly DocumentChange[] =>
  before.text === after.text ? [] : [{ key: 'text', label: 'Text', before: before.text, after: after.text }];

/** An object whose current read answers from a queue (one answer, then the last one for ever), and whose previous read answers `previous`. */
const versions = (
  current: { etag: string; at?: string; text: string }[],
  previous: { of: string; at: string; text: string },
  log: string[] = [],
): DocumentVersions<Doc> => ({
  current: async () => {
    log.push('current');
    const read =
      current.length > 1 ? (current.shift() as (typeof current)[number]) : (current[0] as (typeof current)[number]);
    return {
      etag: read.etag,
      ...(read.at === undefined ? {} : { previous: { at: read.at } }),
      document: { text: read.text },
    };
  },
  previous: async () => {
    log.push('previous');
    return { of: previous.of, at: previous.at, document: { text: previous.text } };
  },
  changes: differ,
});

const WHEN = '2026-12-18T10:00:00.000Z';

describe('whether there is an earlier version', () => {
  it('says when it was written, or nothing for an object written once', async () => {
    const some = changeReads(versions([{ etag: 'v2', at: WHEN, text: 'B' }], { of: 'v2', at: WHEN, text: 'A' }));
    expect(await some.previous()).toEqual({ at: WHEN });
    const none = changeReads(versions([{ etag: 'v1', text: 'B' }], { of: 'v1', at: WHEN, text: 'A' }));
    expect(await none.previous()).toBeUndefined();
  });
});

describe('what changed', () => {
  it('compares the current document with the one it replaced', async () => {
    const reads = changeReads(versions([{ etag: 'v2', at: WHEN, text: 'New' }], { of: 'v2', at: WHEN, text: 'Old' }));
    expect(await reads.changes()).toEqual({
      at: WHEN,
      changes: [{ key: 'text', label: 'Text', before: 'Old', after: 'New' }],
    });
  });

  it('has nothing to compare for an object written once, and never reads the earlier version', async () => {
    const log: string[] = [];
    const reads = changeReads(versions([{ etag: 'v1', text: 'Only' }], { of: 'v1', at: WHEN, text: 'x' }, log));
    expect(await reads.changes()).toBeUndefined();
    expect(log).toEqual(['current']);
  });

  it('reads the pair again when the object was rewritten between the two reads', async () => {
    const log: string[] = [];
    const reads = changeReads(
      versions(
        [
          { etag: 'v2', at: WHEN, text: 'Two' },
          { etag: 'v3', at: WHEN, text: 'Three' },
        ],
        { of: 'v3', at: WHEN, text: 'Two' },
        log,
      ),
    );
    const read = await reads.changes();
    expect(read?.changes[0]).toMatchObject({ before: 'Two', after: 'Three' });
    expect(log).toEqual(['current', 'previous', 'current', 'previous']);
  });

  it('refuses, in words, when it keeps moving', async () => {
    const reads = changeReads(versions([{ etag: 'v9', at: WHEN, text: 'Now' }], { of: 'v8', at: WHEN, text: 'Old' }));
    await expect(reads.changes()).rejects.toThrow('It was rewritten while it was read. Try again.');
  });

  it('passes a refusal of the read on, for both questions', async () => {
    const broken: DocumentVersions<Doc> = {
      current: async () => {
        throw new Error('nope');
      },
      previous: async () => {
        throw new Error('never asked');
      },
      changes: differ,
    };
    const reads = changeReads(broken);
    await expect(reads.previous()).rejects.toThrow('nope');
    await expect(reads.changes()).rejects.toThrow('nope');
  });
});
