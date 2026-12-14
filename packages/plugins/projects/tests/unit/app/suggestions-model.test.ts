import { describe, expect, it } from 'bun:test';
import type { SuggestionsAnswer } from '../../../contract/index.ts';
import type { RecentProjectOption } from '../../../app/lib/discoveries.ts';
import { suggestedRows, suggestionLine } from '../../../app/lib/suggestions-model.ts';

const answer = (over: Partial<SuggestionsAnswer> = {}): SuggestionsAnswer => ({
  suggestions: [
    {
      path: '/h/ws/nitroso',
      name: 'nitroso',
      kind: 'folder',
      repoCount: 4,
      repoNames: ['a', 'b', 'c', 'd'],
      ferretsRan: false,
    },
    { path: '/h/solo', name: 'solo', kind: 'repo', repoCount: 1, repoNames: ['solo'], ferretsRan: false },
  ],
  dismissed: [],
  folded: [],
  scanning: false,
  ...over,
});
const recent = (path: string, lastActivity = '2026-12-14T09:00:00.000Z'): RecentProjectOption => ({
  kind: 'recent',
  key: path,
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  lastActivity,
});

describe('suggestedRows', () => {
  it('is null when neither source was read: not known is not nothing', () => {
    expect(suggestedRows(null, null)).toBeNull();
  });

  it('is the daemon list alone when the ferret list was not read, and the ferret list alone when the daemon list was not', () => {
    expect(suggestedRows(answer(), null)?.map(row => row.path)).toEqual(['/h/solo', '/h/ws/nitroso']);
    expect(suggestedRows(null, [recent('/h/scratch')])?.map(row => [row.path, row.kind])).toEqual([
      ['/h/scratch', 'recent'],
    ]);
  });

  it('folds a ferret folder inside a suggestion into it instead of listing it twice, and floats it up', () => {
    const rows = suggestedRows(answer(), [recent('/h/ws/nitroso/zinc')]);
    expect(rows?.map(row => [row.path, row.ferretsRan])).toEqual([
      ['/h/ws/nitroso', true],
      ['/h/solo', false],
    ]);
    expect(rows?.[0]?.lastActivity).toBe('2026-12-14T09:00:00.000Z');
  });

  it('keeps a ferret folder no suggestion holds as its own row', () => {
    const rows = suggestedRows(answer(), [recent('/h/scratch')]);
    expect(rows?.find(row => row.path === '/h/scratch')).toMatchObject({
      kind: 'recent',
      ferretsRan: true,
      repoCount: 0,
    });
  });

  it('leaves out a ferret folder that was put off', () => {
    expect(suggestedRows(answer({ dismissed: ['/h/scratch'] }), [recent('/h/scratch')])?.map(row => row.path)).toEqual([
      '/h/solo',
      '/h/ws/nitroso',
    ]);
  });

  it('puts the most recently used ferret folders first, then the rest by path', () => {
    const rows = suggestedRows(null, [
      recent('/h/old', '2026-12-01T00:00:00.000Z'),
      recent('/h/new', '2026-12-14T00:00:00.000Z'),
    ]);
    expect(rows?.map(row => row.path)).toEqual(['/h/new', '/h/old']);
  });
});

describe('suggestionLine', () => {
  it('says what is in each kind of row', () => {
    const rows = suggestedRows(answer(), null) ?? [];
    const folder = rows.find(row => row.kind === 'folder');
    const repo = rows.find(row => row.kind === 'repo');
    if (folder === undefined || repo === undefined) throw new Error('the rows');
    expect(suggestionLine(folder)).toBe('4 repos: a, b, c, d');
    expect(suggestionLine(repo)).toBe('Git repository');
    expect(suggestionLine({ ...folder, repoCount: 1, repoNames: ['a'] })).toBe('1 repo: a');
    expect(suggestionLine({ ...folder, kind: 'recent' })).toBe('A folder ferrets used');
  });
});

describe('suggestedRows: a put-off group (finding 5)', () => {
  it('leaves out a ferret folder in a checkout the put-off group folded, and one beside it stays', () => {
    const rows = suggestedRows(answer({ suggestions: [], dismissed: ['/h/group'], folded: ['/h/group/checkout'] }), [
      recent('/h/group/checkout'),
      recent('/h/group/checkout/src'),
      recent('/h/group-other'),
    ]);
    expect(rows?.map(row => row.path)).toEqual(['/h/group-other']);
  });

  it('put off is exact: a plain folder said no to does not hide a folder inside it that is not one of its checkouts (finding 4)', () => {
    const rows = suggestedRows(answer({ suggestions: [], dismissed: ['/h/ws'] }), [
      recent('/h/ws'),
      recent('/h/ws/real-repo'),
    ]);
    expect(rows?.map(row => row.path)).toEqual(['/h/ws/real-repo']);
  });

  it('a folder this page put off stays gone though the daemon no longer lists it (finding 3)', () => {
    const rows = suggestedRows(
      answer({ suggestions: [], dismissed: [] }),
      [recent('/h/removed'), recent('/h/kept')],
      ['/h/removed'],
    );
    expect(rows?.map(row => row.path)).toEqual(['/h/kept']);
    expect(suggestedRows(answer({ suggestions: [] }), [recent('/h/removed')])?.map(row => row.path)).toEqual([
      '/h/removed',
    ]);
  });
});
