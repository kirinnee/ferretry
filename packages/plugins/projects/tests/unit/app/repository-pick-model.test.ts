/** The pure half of the repository list: what a search means, which rows match, the small word, the button, the foot, the words before the press. */
import { describe, expect, it } from 'bun:test';
import {
  alreadyThere,
  sincePushShort,
  beforePress,
  buttonLabel,
  failureWords,
  footLine,
  matching,
  problemWords,
  searchPlan,
  sincePush,
  smallWord,
  toggled,
} from '../../../app/features/repository-pick/pick-model.ts';
import { nameFiles, noneHere, rowAction, rowWords } from '../../../app/features/repository-pick/copies-model.ts';
import {
  parseRepositoryList,
  type PickableRepository,
} from '../../../app/features/repository-pick/repositories-api.ts';

const row = (id: number, owner: string, name: string, extra: Partial<PickableRepository> = {}): PickableRepository => ({
  id,
  owner,
  name,
  private: false,
  fork: false,
  archived: false,
  pushedAt: '2026-12-26T10:00:00.000Z',
  defaultBranch: 'main',
  address: `https://github.com/${owner}/${name}`,
  affiliation: 'owner',
  ...extra,
});
const NOW = Date.parse('2026-12-27T10:00:00.000Z');
const NONE = { here: new Set<number>(), takenFolders: new Set<string>() };

describe('what a search text means', () => {
  it('is nothing for an empty text', () => expect(searchPlan('  ')).toEqual({ kind: 'none' }));
  it('is one word GitHub may be asked', () => expect(searchPlan('winter')).toEqual({ kind: 'word', word: 'winter' }));
  it('takes the part after the slash for owner/name', () =>
    expect(searchPlan('anna/evening-boats')).toEqual({ kind: 'word', word: 'evening-boats' }));
  it('filters the list here for two words and asks GitHub nothing', () =>
    expect(searchPlan('evening boats')).toEqual({ kind: 'filter', words: ['evening', 'boats'] }));
  it('never sends what GitHub would refuse: a letter outside the allowed ones filters here', () =>
    expect(searchPlan('wint€r')).toEqual({ kind: 'filter', words: ['wint€r'] }));
  it('matches owner or name, every word, any case', () => {
    const rows = [row(1, 'anna', 'Evening-Boats'), row(2, 'harbour', 'boats'), row(3, 'anna', 'tide')];
    expect(matching(rows, ['evening', 'boats']).map(r => r.id)).toEqual([1]);
    expect(matching(rows, ['anna']).map(r => r.id)).toEqual([1, 3]);
  });
});

describe('a row', () => {
  it('says how long since the push', () => {
    expect(sincePush('2026-12-27T09:59:30.000Z', NOW)).toBe('just now');
    expect(sincePush('2026-12-24T10:00:00.000Z', NOW)).toBe('3 days ago');
    expect(sincePush('2026-12-27T09:00:00.000Z', NOW)).toBe('1 hour ago');
    expect(sincePush(null, NOW)).toBe('never pushed');
  });
  it('has a small word only when something is special, decided before the press', () => {
    const rows = [
      row(1, 'anna', 'app'),
      row(2, 'harbour', 'app'),
      row(3, 'anna', 'old', { archived: true }),
      row(4, 'anna', 'huge', { sizeKb: 1_300_000 }),
    ];
    expect(smallWord(rows[0] as PickableRepository, new Set(), rows, NONE)).toBeUndefined();
    expect(smallWord(rows[0] as PickableRepository, new Set([1]), rows, { ...NONE, here: new Set([1]) })).toBe(
      'in this project',
    );
    expect(smallWord(rows[0] as PickableRepository, new Set(), rows, { ...NONE, onComputer: new Set([1]) })).toBe(
      'on this computer',
    );
    expect(smallWord(rows[0] as PickableRepository, new Set(), rows, { ...NONE, takenFolders: new Set(['app']) })).toBe(
      'will be anna-app',
    );
    expect(smallWord(rows[1] as PickableRepository, new Set([1, 2]), rows, NONE)).toBe('will be harbour-app');
    expect(smallWord(rows[2] as PickableRepository, new Set(), rows, NONE)).toBe('archived');
    expect(smallWord({ ...(rows[0] as PickableRepository), canPush: false }, new Set(), rows, NONE)).toBe('read only');
    expect(smallWord({ ...(rows[0] as PickableRepository), canPush: true }, new Set(), rows, NONE)).toBeUndefined();
    expect(smallWord(rows[3] as PickableRepository, new Set(), rows, NONE)).toBe('1.2 GB');
  });
});

describe('the button, the foot and the words before the press', () => {
  it('counts what comes out', () => {
    expect(buttonLabel(0, 'project')).toBe('Add repositories');
    expect(buttonLabel(1, 'project')).toBe('Add 1 repository');
    expect(buttonLabel(3, 'project')).toBe('Add 3 repositories');
    expect(buttonLabel(2, 'setup')).toBe('Make 2 projects');
  });
  it('says where it lies and the key used by all ferrets; the key sentence goes when the key is there', () => {
    const own = { kind: 'folder', folder: '~/work/evening-boats' } as const;
    expect(beforePress(own, ['anna'], false)).toBe(
      'Each gets its own folder in ~/work/evening-boats. This adds a key to @anna at GitHub, used by all ferrets of this project.',
    );
    expect(beforePress(own, ['anna'], true)).toBe('Each gets its own folder in ~/work/evening-boats.');
    expect(beforePress({ kind: 'straight', path: '~/work/evening-boats' }, ['anna'], true)).toBe(
      'It goes straight into ~/work/evening-boats. Do not work in this folder until the copy is done.',
    );
  });
  it('names every account ticked in the key sentence', () => {
    const own = { kind: 'folder', folder: '~/work/evening-boats' } as const;
    expect(beforePress(own, ['anna', 'harbour-bot'], false)).toBe(
      'Each gets its own folder in ~/work/evening-boats. This adds a key to @anna and @harbour-bot at GitHub, used by all ferrets of this project.',
    );
  });
  it('says what a search and a limit mean in the foot', () => {
    const list = parseRepositoryList(listAnswer([row(1, 'anna', 'a'), row(2, 'anna', 'b')]));
    expect(footLine(list, 2, 0, false)).toBe('2 repositories, newest first');
    expect(footLine(list, 2, 1, true)).toBe('2 found, 1 more chosen');
    expect(footLine(list, 2, 0, true, true)).toBe(
      '2 found. GitHub could not be asked, so only the list here was searched.',
    );
    const cut = parseRepositoryList({
      ...listAnswer([row(1, 'anna', 'a')]),
      complete: false,
      incompleteBecause: 'limit',
    });
    expect(footLine(cut, 1, 0, false)).toBe('The newest 1,000, search finds more');
  });
  it('toggles an id in a set without touching the old one', () => {
    const one = new Set([1]);
    const two = toggled(one, 2);
    expect([...one]).toEqual([1]);
    expect([...two]).toEqual([1, 2]);
    expect([...toggled(two, 1)]).toEqual([2]);
  });
});

describe('a list that could not be read is never an empty list', () => {
  it("names the limit and when it opens (in the person's own zone), the sign-out, and the others", () => {
    const limit = problemWords(
      { kind: 'limit-used-up', words: 'x', until: '2026-12-27T05:40:00.000Z' },
      NOW - 3_600_000 * 20,
    );
    expect(limit.words).toMatch(/^GitHub's limit is used up\. The list is back at \d{1,2}:\d{2}/u);
    expect(limit.words).not.toContain('PST');
    expect(problemWords({ kind: 'signed-out', words: '@anna is signed out.' }, NOW).action).toBe('sign-in');
    expect(problemWords({ kind: 'unreachable', words: 'GitHub cannot be reached.' }, NOW)).toEqual({
      words: 'GitHub cannot be reached.',
      action: 'retry',
    });
  });
});

const listAnswer = (repositories: unknown[]) => ({
  account: 'github-1',
  login: 'anna',
  repositories,
  complete: true,
  limit: 1000,
  search: false,
  readAt: '2026-12-27T10:00:00.000Z',
  organisations: [],
});

describe('short time and rows that cannot be ticked', () => {
  it('writes 2 d, 2 w, 3 mo, 1 y', () => {
    const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
    expect(sincePushShort(at(2), NOW)).toBe('2 d');
    expect(sincePushShort(at(15), NOW)).toBe('2 w');
    expect(sincePushShort(at(100), NOW)).toBe('3 mo');
    expect(sincePushShort(at(400), NOW)).toBe('1 y');
    expect(sincePushShort(null, NOW)).toBe('never');
  });
  it('"in this project" and "on this computer" are not tickable', () => {
    expect(alreadyThere('in this project')).toBe(true);
    expect(alreadyThere('on this computer')).toBe(true);
    expect(alreadyThere(undefined)).toBe(false);
  });
});

describe('a read that fails wholly comes as an error', () => {
  const error = (status: number, body?: unknown) => Object.assign(new Error('plain'), { status, body });
  it('401 is signed out with the way to sign in again', () => {
    expect(failureWords(error(401), 'anna', NOW, 'plain')).toEqual({
      words: '@anna is signed out.',
      action: 'sign-in',
    });
  });
  it('429 names the time it opens, from details.until or until', () => {
    const nested = failureWords(error(429, { until: '2026-12-27T11:40:00.000Z' }), 'anna', NOW, 'plain');
    expect(nested.words).toMatch(/^GitHub's limit is used up\. The list is back at /u);
    expect(nested.action).toBe('retry');
    expect(failureWords(error(429, { until: '2026-12-27T11:40:00.000Z' }), 'anna', NOW, 'plain').words).toContain(
      'back at',
    );
    expect(failureWords(error(429), 'anna', NOW, 'plain').words).toBe("GitHub's limit is used up.");
  });
  it('anything else is the plain sentence with Try again', () => {
    expect(failureWords(error(502), 'anna', NOW, 'GitHub cannot be reached.')).toEqual({
      words: 'GitHub cannot be reached.',
      action: 'retry',
    });
  });
});

describe('one odd row does not kill the list', () => {
  it('leaves the odd one out and counts it', () => {
    const list = parseRepositoryList(listAnswer([row(1, 'anna', 'good'), row(2, 'anna', '-odd'), { id: 'x' }]));
    expect(list.repositories.map(r => r.name)).toEqual(['good']);
    expect(list.skipped).toBe(2);
    expect(footLine(list, 1, 0, false)).toBe('1 repository, newest first. 2 could not be shown.');
  });
  it('still refuses an answer whose frame does not fit', () => {
    expect(() => parseRepositoryList({ nonsense: true })).toThrow();
  });
});

describe('the rows of a copy', () => {
  it('has words and a button for each state', () => {
    expect(rowWords({ kind: 'copying', percent: 41.6, size: '120 MB' })).toBe('Copying · 42% · 120 MB');
    expect(rowWords({ kind: 'failed', reason: 'the key was refused' })).toBe('Not copied: the key was refused');
    expect(rowAction({ kind: 'copying' })).toBe('cancel');
    expect(rowAction({ kind: 'next' })).toBe('cancel');
    expect(rowAction({ kind: 'failed', reason: 'x' })).toBe('retry');
    expect(rowAction({ kind: 'here', folder: '~/work/a' })).toBe('none');
  });
  it('names at most five files, then how many more; a different file has no button', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    expect(nameFiles(files)).toBe('a, b, c, d, e and 2 more');
    expect(rowWords({ kind: 'missing', files })).toBe(
      'The repository is here, but these files are missing: a, b, c, d, e and 2 more.',
    );
    expect(rowWords({ kind: 'different', files: ['x'] })).toBe(
      'The repository is here. These files are not as in the repository: x.',
    );
    expect(rowAction({ kind: 'missing', files })).toBe('retry');
    expect(rowAction({ kind: 'different', files })).toBe('none');
  });
  it('says the account is still linked only when none is here', () => {
    const r = (id: number, state: never) => ({ id, owner: 'o', name: 'n', state });
    expect(noneHere([r(1, { kind: 'failed', reason: 'x' } as never), r(2, { kind: 'cancelled' } as never)])).toBe(true);
    expect(
      noneHere([r(1, { kind: 'failed', reason: 'x' } as never), r(2, { kind: 'here', folder: 'f' } as never)]),
    ).toBe(false);
    expect(noneHere([])).toBe(false);
  });
});
