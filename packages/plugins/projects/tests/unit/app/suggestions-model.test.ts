import { describe, expect, it } from 'bun:test';
import type { ProjectSuggestion, SuggestionsAnswer } from '../../../contract/index.ts';
import { suggestedRows, suggestionLine } from '../../../app/lib/suggestions-model.ts';

const row = (over: Partial<ProjectSuggestion> & Pick<ProjectSuggestion, 'path'>): ProjectSuggestion => ({
  name: over.path.slice(over.path.lastIndexOf('/') + 1),
  kind: 'repo',
  tier: 'git',
  repoCount: 1,
  repoNames: [over.path.slice(over.path.lastIndexOf('/') + 1)],
  ferretsRan: false,
  ...over,
});

const answer = (suggestions: ProjectSuggestion[], over: Partial<SuggestionsAnswer> = {}): SuggestionsAnswer => ({
  suggestions,
  dismissed: [],
  folded: [],
  scanning: false,
  ...over,
});

const paths = (rows: ReturnType<typeof suggestedRows>) => rows?.map(item => item.path);

describe('suggestedRows', () => {
  it('is null when the answer was not read: not known is not nothing', () => {
    expect(suggestedRows(null)).toBeNull();
  });

  it('lists only what the daemon answered: the app adds no source of its own', () => {
    expect(paths(suggestedRows(answer([row({ path: '/h/solo' })])))).toEqual(['/h/solo']);
    expect(suggestedRows(answer([]))).toEqual([]);
  });

  it('ranks git repos with a remote, then git repos without one, then plain folders', () => {
    const rows = suggestedRows(
      answer([
        row({ path: '/h/plain', kind: 'recent', tier: 'plain', repoCount: 0, repoNames: [], ferretsRan: true }),
        row({ path: '/h/local', tier: 'git', ferretsRan: true }),
        row({ path: '/h/hosted', tier: 'remote', remote: 'github.com/o/r' }),
      ]),
    );
    expect(paths(rows)).toEqual(['/h/hosted', '/h/local', '/h/plain']);
  });

  it('inside a tier keeps ferret use first, then the newest use, then the path', () => {
    const rows = suggestedRows(
      answer([
        row({ path: '/h/c', tier: 'remote' }),
        row({ path: '/h/b', tier: 'remote', ferretsRan: true, lastActivity: '2026-12-01T00:00:00.000Z' as never }),
        row({ path: '/h/a', tier: 'remote', ferretsRan: true, lastActivity: '2026-12-14T00:00:00.000Z' as never }),
        row({ path: '/h/d', tier: 'remote' }),
      ]),
    );
    expect(paths(rows)).toEqual(['/h/a', '/h/b', '/h/c', '/h/d']);
  });

  it('leaves out a folder that was put off, a checkout the put-off group folded and what is inside it; a neighbour stays', () => {
    const rows = suggestedRows(
      answer(
        [
          row({ path: '/h/scratch' }),
          row({ path: '/h/group/checkout' }),
          row({ path: '/h/group/checkout/src' }),
          row({ path: '/h/group-other' }),
        ],
        { dismissed: ['/h/scratch', '/h/group'], folded: ['/h/group/checkout'] },
      ),
    );
    expect(paths(rows)).toEqual(['/h/group-other']);
  });

  it('put off is exact: a plain folder said no to does not hide a folder inside it that is not one of its checkouts', () => {
    const rows = suggestedRows(
      answer([row({ path: '/h/ws' }), row({ path: '/h/ws/real-repo' })], { dismissed: ['/h/ws'] }),
    );
    expect(paths(rows)).toEqual(['/h/ws/real-repo']);
  });

  it('a folder this page put off stays gone though the daemon no longer lists it', () => {
    const rows = suggestedRows(answer([row({ path: '/h/removed' }), row({ path: '/h/kept' })]), ['/h/removed']);
    expect(paths(rows)).toEqual(['/h/kept']);
    expect(paths(suggestedRows(answer([row({ path: '/h/removed' })])))).toEqual(['/h/removed']);
  });
});

describe('suggestionLine', () => {
  const rows = suggestedRows(
    answer([
      row({ path: '/h/ws/nitroso', kind: 'folder', repoCount: 4, repoNames: ['a', 'b', 'c', 'd'] }),
      row({ path: '/h/hosted', tier: 'remote', remote: 'github.com/o/r' }),
      row({ path: '/h/local' }),
      row({ path: '/h/plain', kind: 'recent', tier: 'plain', repoCount: 0, repoNames: [] }),
    ]),
  );
  const at = (path: string) => {
    const found = rows?.find(item => item.path === path);
    if (found === undefined) throw new Error(`no row for ${path}`);
    return found;
  };
  const line = (path: string) => suggestionLine(at(path));

  it('says the tier in the row label: remote address, no remote, plain folder', () => {
    expect(line('/h/hosted')).toBe('Git repo · github.com/o/r');
    expect(line('/h/local')).toBe('Git repo');
    expect(line('/h/plain')).toBe('Plain folder');
  });

  it('says what a folder of repositories holds', () => {
    expect(line('/h/ws/nitroso')).toBe('4 repos: a, b, c, d');
    const one = { ...at('/h/ws/nitroso'), repoCount: 1, repoNames: ['a'] };
    expect(suggestionLine(one)).toBe('1 repo: a');
  });
});
