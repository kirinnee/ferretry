import { describe, expect, it } from 'bun:test';
import {
  appendPage,
  EMPTY_FILTER,
  emptyState,
  everyListFailed,
  filterKey,
  findQueryString,
  findRow,
  isNarrowed,
  listChips,
  listLines,
  PHONE_COPY_NOTE,
  resultsSummary,
} from '../../../../app/features/find/find-model.ts';
import { RegistryFindQuerySchema } from '../../../../contract/index.ts';
import { item, list, itemId } from '../support/find-fake.ts';

const NOW = Date.parse('2026-12-20T12:00:00Z');

describe('the query a filter makes', () => {
  it('leaves out every field that does not narrow', () => {
    expect(findQueryString(EMPTY_FILTER)).toBe('/v1/registry-find');
  });

  it('carries each narrowing and a cursor, and the engine schema accepts what it writes', () => {
    const path = findQueryString({ q: ' pdf ', kind: 'mcp', list: 'mcp', downloaded: true }, 'abc');
    const params = new URL(path, 'http://x.invalid').searchParams;
    expect(Object.fromEntries(params)).toEqual({
      q: 'pdf',
      kind: 'mcp',
      list: 'mcp',
      installed: 'true',
      cursor: 'abc',
    });
    expect(RegistryFindQuerySchema.safeParse(Object.fromEntries(params)).success).toBe(true);
  });

  it('writes a limit only when it is not the default, and names a search by what narrows it', () => {
    expect(findQueryString(EMPTY_FILTER, undefined, 200)).toBe('/v1/registry-find?limit=200');
    expect(filterKey({ ...EMPTY_FILTER, q: ' a ' })).toBe(filterKey({ ...EMPTY_FILTER, q: 'a' }));
    expect(isNarrowed(EMPTY_FILTER)).toBe(false);
    expect(isNarrowed({ ...EMPTY_FILTER, downloaded: true })).toBe(true);
  });
});

describe('pages', () => {
  it('appends a page after the rows and shows a row the index gave twice once', () => {
    const merged = appendPage([item(1), item(2)], [item(2), item(3)]);
    expect(merged.map(row => row.id)).toEqual([itemId(1), itemId(2), itemId(3)]);
    const same = [item(1)];
    expect(appendPage(same, [item(1)])).toBe(same);
  });

  it('says a count to a screen reader', () => {
    expect(resultsSummary(1, false)).toBe('1 result');
    expect(resultsSummary(50, true)).toBe('Showing the first 50');
  });
});

describe('a row', () => {
  it('badges only what is unusual, and offers Download, Update or nothing', () => {
    const fresh = findRow(
      item(1, { signed: false, screens: true, kind: 'mcp', list: { id: 'mcp', name: 'MCP Registry', type: 'public' } }),
    );
    expect(fresh.badges).toEqual(['Not signed', 'Has screens']);
    expect(fresh.action).toBe('Download');
    expect(fresh.from).toBe('MCP server · from MCP Registry');
    const have = findRow(item(2, { installed: true }));
    expect(have.badges).toEqual(['Downloaded']);
    expect(have.action).toBeUndefined();
    const newer = findRow(item(3, { installed: true, update: true, version: '2.0.0' }));
    expect(newer.badges).toEqual(['Downloaded']);
    expect(newer.action).toBe('Update');
    expect(newer.from).toBe('Skill · from Mine (your registry)');
    expect(findRow(item(5, { list: { id: 't', name: 'Team', type: 'joined' } })).from).toBe(
      'Skill · from Team (joined registry)',
    );
  });

  it('keeps what a list wrote as text', () => {
    const row = findRow(item(4, { name: '<img src=x onerror=alert(1)>', summary: '<b>bold</b>' }));
    expect(row.name).toBe('<img src=x onerror=alert(1)>');
    expect(row.summary).toBe('<b>bold</b>');
  });
});

describe('lists', () => {
  it('says how old a list from this phone’s saved copy is, or only where it is from when no age is known', () => {
    expect(
      listLines(
        [
          list('a', { name: 'Alpha', note: PHONE_COPY_NOTE, readAt: '2026-12-20T09:00:00Z' }),
          list('b', { name: 'Beta', note: PHONE_COPY_NOTE }),
        ],
        NOW,
      ),
    ).toEqual(['Alpha: From the copies on this device, checked 3 hours ago.', 'Beta: From the copies on this device.']);
  });

  it('marks a row whose item is not saved on this phone, and only that row', () => {
    expect(findRow(item(1), 'list-only').badges).toContain('Not saved on this device');
    expect(findRow(item(1), 'saved').badges).not.toContain('Not saved on this device');
    expect(findRow(item(1)).badges).not.toContain('Not saved on this device');
  });

  it('chips every list, and keeps a chosen list that has gone so it can be left', () => {
    expect(listChips([list('mine'), list('mcp')], 'all').map(chip => chip.key)).toEqual(['all', 'mine', 'mcp']);
    expect(listChips([list('mine')], 'gone').map(chip => chip.key)).toEqual(['all', 'mine', 'gone']);
  });

  it('writes one quiet line for each late or failed list, and none for a ready one', () => {
    const lines = listLines(
      [
        list('mine'),
        list('mcp', { state: 'late', readAt: '2026-12-20T09:00:00Z' }),
        list('a', { name: 'Alpha', state: 'late' }),
        list('b', { name: 'Beta', state: 'failed', note: 'It did not answer.' }),
        list('c', { name: 'Gamma', state: 'failed', readAt: '2026-12-20T11:59:30Z' }),
        list('d', { name: 'Delta', note: 'Only the first 5000 items.' }),
        list('e', { name: 'Echo', state: 'late', readAt: '2026-12-20T11:00:00Z', note: 'It is slow today.' }),
      ],
      NOW,
    );
    expect(lines).toEqual([
      'MCP Registry is late: last read 3 hours ago.',
      'Alpha is late: it has not been read yet.',
      'Beta could not be read. It did not answer.',
      'Gamma could not be read: last read just now.',
      'Delta: Only the first 5000 items.',
      'Echo is late: last read 1 hour ago. It is slow today.',
    ]);
  });

  it('knows when every list failed', () => {
    expect(everyListFailed([])).toBe(false);
    expect(everyListFailed([list('a', { state: 'failed' }), list('b', { state: 'failed' })])).toBe(true);
    expect(everyListFailed([list('a', { state: 'failed' }), list('b')])).toBe(false);
  });
});

describe('the empty screens', () => {
  const answer = { lists: [list('mine')], indexing: false };
  it('gives each case its own sentence and one next step', () => {
    const cases = [
      emptyState({ filter: EMPTY_FILTER, answer: undefined, failure: 'offline' }),
      emptyState({ filter: EMPTY_FILTER, answer: undefined, failure: 'unreachable' }),
      emptyState({ filter: EMPTY_FILTER, answer: undefined, failure: 'failed' }),
      emptyState({ filter: EMPTY_FILTER, answer: { ...answer, indexing: true }, failure: undefined }),
      emptyState({ filter: { ...EMPTY_FILTER, q: 'zzz' }, answer, failure: undefined }),
      emptyState({ filter: { ...EMPTY_FILTER, kind: 'tool' }, answer, failure: undefined }),
      emptyState({
        filter: EMPTY_FILTER,
        answer: { lists: [list('a', { state: 'failed' })], indexing: false },
        failure: undefined,
      }),
      emptyState({ filter: EMPTY_FILTER, answer, failure: undefined }),
    ];
    expect(cases.map(state => state.kind)).toEqual([
      'offline',
      'unreachable',
      'failed',
      'indexing',
      'no-match',
      'no-match',
      'lists-failed',
      'first-run',
    ]);
    expect(cases.map(state => state.next.action)).toEqual([
      'retry',
      'retry',
      'retry',
      'check-again',
      'clear-filters',
      'clear-filters',
      'retry',
      'add-registry',
    ]);
    expect(new Set(cases.map(state => state.sentence)).size).toBe(8);
    expect(cases[4]?.sentence).toBe('Nothing matches “zzz”.');
    expect(cases[5]?.sentence).toBe('Nothing matches these filters.');
  });
});
