import { describe, expect, it } from 'bun:test';
import { ProjectRefSchema } from '../../../contract/index.ts';
import {
  containedNote,
  repoRows,
  reposSummary,
  scanLine,
  truncationNote,
} from '../../../app/features/project-setup/repos-model.ts';

const zinc = {
  path: 'zinc',
  remote: 'https://github.com/AcmeHarbor/lantern.zinc',
  provider: 'github',
  checkouts: 2,
} as const;

describe('repos model', () => {
  it('reads GitHub repos as Owner/name, one row per repo, and says what hosts them', () => {
    expect(
      repoRows([zinc, { path: 'gl', remote: 'https://gitlab.com/a/b' }, { path: 'local' }]).map(
        ({ address, detail }) => [address, detail],
      ),
    ).toEqual([
      ['AcmeHarbor/lantern.zinc', '2 checkouts · GitHub'],
      ['a/b', 'not on GitHub'],
      ['local', 'local only'],
    ]);
  });

  it('counts repos and, only when they differ, checkouts', () => {
    expect(reposSummary([zinc, { path: 'a', checkouts: 7 }])).toBe('2 repos, 9 checkouts.');
    expect(reposSummary([{ path: 'a' }])).toBe('1 repo.');
    expect(reposSummary([])).toBe('0 repos.');
  });

  it('says the live count and each reason a scan may be short', () => {
    expect(scanLine({ foldersChecked: 312, reposFound: 3 })).toBe('312 folders checked · 3 repos found');
    expect(scanLine({ foldersChecked: 1, reposFound: 1 })).toBe('1 folder checked · 1 repo found');
    expect(truncationNote('folders')).toBe('Stopped after 4,000 folders. Repos deeper in may be missing.');
    expect(truncationNote('time')).toBe(
      'Stopped early because the scan ran out of time. Repos in folders not reached may be missing.',
    );
    expect(truncationNote('repos')).toContain('first 500');
    expect(truncationNote('refused')).toContain('could not be read');
    expect(truncationNote(undefined)).toBeUndefined();
    expect(containedNote(ProjectRefSchema.parse({ id: '99999999-9999-4999-8999-999999999999', name: 'zinc' }))).toBe(
      'zinc is also its own project. It stays separate for now.',
    );
  });
});
