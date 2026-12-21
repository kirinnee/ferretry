import { describe, expect, test } from 'bun:test';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import {
  ProjectHistoryReader,
  decodeHistoryCursor,
  encodeHistoryCursor,
} from '../../../daemon/find/project-history.ts';
import type { ProjectHistoryKey, ProjectHistoryScope } from '../../../daemon/adapters/store/project-history.ts';
import { ProjectHistoryQuerySchema } from '../../../contract/index.ts';
import { PROJECT_ID, entry } from './fixtures.ts';

const AT = '2026-12-19T10:00:00.000Z';
const KEY: ProjectHistoryKey = { at: AT, task: 'F9', seq: 4 };
const query = (input: object = {}) => ProjectHistoryQuerySchema.parse(input);
const refusal = (text: string | undefined, scope: object = {}) => {
  try {
    decodeHistoryCursor(query(scope), text);
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('the cursor of the history', () => {
  test('names the key of the last entry and nothing else, and reads back for the listing that issued it', () => {
    const text = encodeHistoryCursor(query({ project: PROJECT_ID, topic: 'A3' }), KEY);
    expect(text.length).toBeLessThan(512);
    expect(decodeHistoryCursor(query({ project: PROJECT_ID, topic: 'A3' }), text)).toEqual(KEY);
  });

  test('no cursor is the first page', () => {
    expect(decodeHistoryCursor(query(), undefined)).toBeUndefined();
  });

  test('a cursor from another listing is refused, not read as this one', () => {
    const text = encodeHistoryCursor(query({ project: PROJECT_ID }), KEY);
    expect(refusal(text, { topic: 'A3' })).toBeInstanceOf(BoardError);
    expect(refusal(text, {})).toBeInstanceOf(BoardError);
    expect(refusal(text, { project: 'unfiled' })).toBeInstanceOf(BoardError);
  });

  test('text that is not a cursor this listing issued is refused by one sentence', () => {
    const wrongShape = encodeHistoryCursor(query(), { at: AT, task: 'x9', seq: -1 });
    const garbage = ['not-base64!!', btoa('{not json'), btoa('{"s":"|","k":null}'), wrongShape];
    for (const text of garbage) {
      const error = refusal(text) as BoardError;
      expect(error).toBeInstanceOf(BoardError);
      expect(error.message).toBe('the cursor is not one this listing issued; start from the first page');
    }
  });
});

describe('a page of the history', () => {
  const readerOf = (rows: { entries: readonly ReturnType<typeof withSeq>[]; more: boolean }) => {
    const seen: { scope: ProjectHistoryScope; after: ProjectHistoryKey | undefined; limit: number }[] = [];
    const reader = new ProjectHistoryReader({
      read: async (scope, after, limit) => {
        seen.push({ scope, after, limit });
        return rows;
      },
    });
    return { reader, seen };
  };
  const withSeq = (task: string, seq: number) => {
    const { text: _text, ...stored } = entry(task, seq, AT);
    return { ...stored, seq };
  };

  test('hands the scope, the cursor’s key and the limit to the read, and leaves the key out of the entries', async () => {
    const { reader, seen } = readerOf({ entries: [withSeq('F2', 2), withSeq('F1', 1)], more: false });
    const cursor = encodeHistoryCursor(query({ topic: 'A3' }), KEY);
    const page = await reader.page(query({ topic: 'A3', project: 'unfiled', before: undefined, limit: 2 }));
    expect(seen[0]).toEqual({ scope: { project: 'unfiled', topic: 'A3' }, after: undefined, limit: 2 });
    expect(page.v).toBe(1);
    expect(page.next).toBeNull();
    expect(page.entries.map(each => Object.keys(each).sort())).toEqual([
      ['at', 'event', 'task', 'text', 'title'],
      ['at', 'event', 'task', 'text', 'title'],
    ]);
    // The words are the one wording of events, a lane read by its id.
    expect(page.entries.map(each => each.text)).toEqual(['created in todo', 'created in todo']);
    await reader.page(query({ topic: 'A3', before: cursor }));
    expect(seen[1]?.after).toEqual(KEY);
    expect(seen[1]?.scope).toEqual({ topic: 'A3' });
  });

  test('names the page after it by the last entry it holds, when older ones wait', async () => {
    const { reader } = readerOf({ entries: [withSeq('F2', 2), withSeq('F1', 1)], more: true });
    const page = await reader.page(query({ project: PROJECT_ID }));
    expect(decodeHistoryCursor(query({ project: PROJECT_ID }), page.next ?? undefined)).toEqual({
      at: AT,
      task: 'F1',
      seq: 1,
    });
  });

  test('names no page after an empty one, even if the store said more', async () => {
    const { reader } = readerOf({ entries: [], more: true });
    expect((await reader.page(query())).next).toBeNull();
  });

  test('refuses a cursor of another listing before it reads anything', async () => {
    const { reader, seen } = readerOf({ entries: [], more: false });
    const cursor = encodeHistoryCursor(query({ topic: 'A3' }), KEY);
    await expect(reader.page(query({ before: cursor }))).rejects.toBeInstanceOf(BoardError);
    expect(seen).toHaveLength(0);
  });
});
