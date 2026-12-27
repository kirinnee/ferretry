import { describe, expect, test } from 'bun:test';
import { StandInAdmission, ownerStanding } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { GitApiCall } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  FerretProjectSchema,
  IssuesAnswerSchema,
  MAX_ISSUE_REPOS,
  MAX_RELEASE_REPOS,
  ReleasesAnswerSchema,
  WatchOverviewSchema,
  WebhookOverviewSchema,
  ferretProjectStatus,
} from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

/**
 * THE ONE ROW (owner word 2026-12-27: the limit is 500): a project of 500 GitHub repositories, and EVERY read that lists
 * repositories answers 200 with an answer its own contract allows, and says what it left out. A new list that stops at some fixed
 * number turns this red.
 */
const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPOS = 500;
const project = {
  id: PROJECT,
  name: 'wide',
  path: '/work/wide',
  source: 'existing-folder',
  createdAt: '2026-01-01T00:00:00.000Z',
  accounts: ['github-4242'],
  repos: Array.from({ length: REPOS }, (_, n) => ({
    path: `g${String(n % 25)}/r${String(n)}`,
    provider: 'github',
    remote: `https://github.com/octo/r${String(n)}`,
  })),
} as unknown as ProjectInfo;

const boot = async () => {
  const github = new FakeGithub();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        api: async (id: never, call: GitApiCall) => await github.accounts.api(id, call),
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      },
      projects: { list: async () => [project], find: async () => project },
    },
    uses: { access: { buzz: async () => 1 } },
    config: { 'pulls.yaml': { projects: { [PROJECT]: { watch: true } } } },
  });
  return { host, github };
};

describe('a project of 500 GitHub repositories', () => {
  test('the status of the watch answers 200 and lists every repository it has no read for as waiting', async () => {
    const { host } = await boot();
    const answer = await host.request('GET', '/v1/pulls/watch');
    expect(answer.status).toBe(200);
    const parsed = WatchOverviewSchema.parse(answer.json());
    expect(parsed.projects[0]?.waiting).toBe(REPOS);
    expect(parsed.projects[0]?.repos).toEqual([]);
  });

  test('issues answers 200 with the first 50 and says how many were left out', async () => {
    const { host } = await boot();
    const answer = await host.request('GET', `/v1/pulls/${PROJECT}/issues`);
    expect(answer.status).toBe(200);
    const parsed = IssuesAnswerSchema.parse(answer.json());
    expect(parsed.repos).toHaveLength(MAX_ISSUE_REPOS);
    expect(parsed.notListed).toBe(REPOS - MAX_ISSUE_REPOS);
  });

  test('releases answers 200 with the first 50 and says how many were left out, and asks GitHub about 50 only', async () => {
    const { host, github } = await boot();
    const answer = await host.request('GET', `/v1/pulls/${PROJECT}/releases`);
    expect(answer.status).toBe(200);
    const parsed = ReleasesAnswerSchema.parse(answer.json());
    expect(parsed.repos).toHaveLength(MAX_RELEASE_REPOS);
    expect(parsed.notListed).toBe(REPOS - MAX_RELEASE_REPOS);
    const asked = new Set(github.seen.map(seen => seen.path.split('/').slice(0, 4).join('/')));
    expect(asked.size).toBeLessThanOrEqual(MAX_RELEASE_REPOS);
  });

  test('the instant-updates switches answer 200, for every repository of the project', async () => {
    const { host } = await boot();
    const answer = await host.request('GET', '/v1/pulls/webhook');
    expect(answer.status).toBe(200);
    const parsed = WebhookOverviewSchema.parse(answer.json());
    expect(parsed.repos).toHaveLength(REPOS);
    expect(parsed.notListed).toBeUndefined();
  });

  test("a ferret's project panel holds all 500 and the answer is one its contract allows", () => {
    const answer = ferretProjectStatus(project, undefined);
    expect(answer.repos).toHaveLength(REPOS);
    expect(FerretProjectSchema.safeParse({ outcome: 'project', ...answer }).success).toBe(true);
  });
});
