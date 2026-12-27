import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { MAX_MERGE_CONSENT_REPOS, MergeConsentStatusSchema } from '../../contract/index.ts';
import { consentTargets } from '../../daemon/features/merge-consent/routes.ts';

const big = (count: number): ProjectInfo =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'wide',
    path: '/work/wide',
    accounts: ['github-4242'],
    repos: [
      ...Array.from({ length: count }, (_, n) => ({
        path: `g${String(n % 25)}/r${String(n)}`,
        remote: `https://github.com/octo/r${String(n)}`,
        provider: 'github',
      })),
      { path: 'no-remote' },
      // The same repository twice (a second checkout) counts once.
      { path: 'again', remote: 'https://github.com/octo/r0', provider: 'github' },
    ],
  }) as unknown as ProjectInfo;

describe('may ferrets merge, for a project of 500 repositories', () => {
  test('reads the first 50 once each, counts the rest, and the answer is one the contract allows', async () => {
    let asked = 0;
    const { repos, notListed } = await consentTargets(big(500), async () => {
      asked += 1;
      return true;
    });
    expect(repos).toHaveLength(MAX_MERGE_CONSENT_REPOS);
    expect(notListed).toBe(500 - MAX_MERGE_CONSENT_REPOS);
    // One look at the account per LISTED repository, never per repository of the project.
    expect(asked).toBe(MAX_MERGE_CONSENT_REPOS);
    const answer = {
      setting: 'ask' as const,
      repos: repos.map(({ repo }) => ({ repo, standing: null })),
      notListed,
    };
    expect(MergeConsentStatusSchema.safeParse(answer).success).toBe(true);
  });

  test('a project of 50 or fewer says nothing was left out', async () => {
    const { repos, notListed } = await consentTargets(big(50), async () => true);
    expect(repos).toHaveLength(50);
    expect(notListed).toBe(0);
  });
});
