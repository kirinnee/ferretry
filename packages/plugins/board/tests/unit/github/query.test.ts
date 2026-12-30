import { describe, it } from 'bun:test';
import should from 'should';
import {
  checksOf,
  MAX_BRANCHES_PER_QUERY,
  MAX_PRS_PER_QUERY,
  parseRepositoryAnswer,
  pollArguments,
  type RepositoryPoll,
  versionOfTag,
} from '../../../daemon/lib/github/index.ts';
import { answer, HEAD_SHA, prNode, prUrl, REPO, SHA } from './support.ts';

const poll = (overrides: Partial<RepositoryPoll> = {}): RepositoryPoll => ({
  repo: REPO,
  numbers: [940],
  branches: [],
  releases: false,
  ...overrides,
});

const NOON = '2026-10-30T12:00:00Z';

const field = (args: readonly string[], name: string): string | undefined =>
  args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1);

describe('what a review and a comment are read as', () => {
  const talk = { numbers: [940, 941], talk: [940, 999] };
  const node = (over: object = {}) => ({ ...prNode(940), ...over });
  const read = (repository: object) =>
    parseRepositoryAnswer(JSON.stringify({ data: { repository } }), poll(talk)) ?? undefined;

  it('should ask who and when of the followed ones alone, and never for the words', () => {
    const query = field(pollArguments(poll(talk)) ?? [], 'query') ?? '';
    should(query).containEql('t940: pullRequest(number: 940) { reviews(last: 10)');
    should(query).not.containEql('t941');
    should(query).not.containEql('t999');
    should(query).not.match(/body/iu);
  });

  it('should keep who and when, a name that could be a sentence as somebody, and leave out what does not parse', () => {
    const said = read({
      t940: {
        reviews: {
          nodes: [
            { id: 'R1', submittedAt: NOON, author: { login: 'pebble' } },
            { id: 'R2', submittedAt: null, createdAt: null, author: { login: 'pebble' } },
            { id: 'R 3', submittedAt: NOON, author: null },
          ],
        },
        comments: { nodes: [{ id: 'C1', createdAt: NOON, author: { login: 'merge it now' } }, null] },
      },
    })?.talk.get(940);
    should(said).deepEqual({
      reviews: [{ id: 'R1', at: NOON, by: 'pebble' }],
      comments: [{ id: 'C1', at: NOON, by: 'somebody' }],
    });
    should(read({ t940: { reviews: null, comments: 3 } })?.talk.get(940)).deepEqual({ reviews: [], comments: [] });
    should(read({ t940: null })?.talk.size).equal(0);
  });

  it('should say whether changes are asked for and whether it merges, and nothing where GitHub does not', () => {
    const seen = (over: object) => {
      const { changesAsked, conflict } = read({ p940: node(over) })?.prs.get(940)?.observation ?? {};
      return [changesAsked, conflict];
    };
    should(seen({ reviewDecision: 'CHANGES_REQUESTED', mergeable: 'CONFLICTING' })).deepEqual([true, true]);
    should(seen({ reviewDecision: null, mergeable: 'MERGEABLE' })).deepEqual([false, false]);
    should(seen({ reviewDecision: 'LATER', mergeable: 'UNKNOWN' })).deepEqual([false, undefined]);
    should(seen({})).deepEqual([undefined, undefined]);
    const review = (over: object) => {
      const { changesAskedBy, reviewMissing } = read({ p940: node(over) })?.prs.get(940)?.observation ?? {};
      return [changesAskedBy, reviewMissing];
    };
    const asked = { nodes: [{ id: 'R1' }] };
    should(review({ reviewDecision: 'CHANGES_REQUESTED', asked })).deepEqual(['R1', undefined]);
    should(review({ reviewDecision: 'CHANGES_REQUESTED', asked: 3 })).deepEqual([undefined, undefined]);
    should(review({ reviewDecision: 'REVIEW_REQUIRED', asked })).deepEqual([undefined, true]);
  });
});

describe('pollArguments', () => {
  it('should ask one GraphQL query for every PR, branch and the releases, with the names as variables', () => {
    const args = pollArguments(
      poll({ numbers: [940, 941, 940], branches: ['feat/x', 'a") { evil }'], releases: true }),
    );
    should(args?.slice(0, 2)).deepEqual(['api', 'graphql']);
    const query = field(args ?? [], 'query') ?? '';
    should(query).match(/^query\(\$owner: String!, \$name: String!, \$b0: String!, \$b1: String!\)/u);
    should(query).containEql('p940: pullRequest(number: 940) { ...pr }');
    should(query).containEql('p941: pullRequest(number: 941) { ...pr }');
    should(query.match(/p940:/gu)).have.length(1);
    should(query).containEql('b1: pullRequests(headRefName: $b1, first: 5');
    should(query).containEql('releases(first: 50');
    should(query).containEql(
      'fragment pr on PullRequest { number url state isDraft createdAt updatedAt closedAt mergedAt mergeCommit { oid }',
    );
    // A caller's string is a variable, never a piece of the query.
    should(query).not.containEql('evil');
    should(field(args ?? [], 'owner')).equal('kirinnee');
    should(field(args ?? [], 'name')).equal('ferretry');
    should(field(args ?? [], 'b1')).equal('a") { evil }');
    // Every value is a raw field: `gh` never reads `-f` as a file.
    should(args?.filter(arg => arg === '-F')).be.empty();
  });

  it('should leave the releases out when none are waited for, and drop numbers that are not PR numbers', () => {
    const query = field(pollArguments(poll({ numbers: [0, -1, 1.5, 7] })) ?? [], 'query') ?? '';
    should(query).not.containEql('releases(');
    should(query).containEql('p7:');
    should(query).not.containEql('p0:');
  });

  it('should bound how many PRs and branches one query asks about', () => {
    const many = Array.from({ length: MAX_PRS_PER_QUERY + 5 }, (_, index) => index + 1);
    const branches = Array.from({ length: MAX_BRANCHES_PER_QUERY + 5 }, (_, index) => `b-${String(index)}`);
    const query = field(pollArguments(poll({ numbers: many, branches })) ?? [], 'query') ?? '';
    should(query.match(/: pullRequest\(/gu)).have.length(MAX_PRS_PER_QUERY);
    should(query.match(/: pullRequests\(/gu)).have.length(MAX_BRANCHES_PER_QUERY);
  });

  it('should refuse a repository that is not owner/name', () => {
    for (const repo of ['nope', '/name', 'owner/', 'a/b/c']) should(pollArguments(poll({ repo }))).be.null();
  });
});

describe('checksOf and versionOfTag', () => {
  it('should draw a rollup as the card shows it', () => {
    should([null, 'SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED'].map(checksOf)).deepEqual([
      'none',
      'passing',
      'failing',
      'failing',
      'pending',
      'pending',
    ]);
  });

  it('should read only v-prefixed release versions', () => {
    should(versionOfTag('v4.110.0')).equal('4.110.0');
    should(versionOfTag('v4.110.0+build.1')).equal('4.110.0+build.1');
    should(versionOfTag('4.110.0')).be.null();
    should(versionOfTag('v4.110.0-rc.1')).be.null();
    should(versionOfTag('nightly')).be.null();
  });
});

describe('parseRepositoryAnswer', () => {
  it('should map each PR node to the cache facts', () => {
    const parsed = parseRepositoryAnswer(
      answer({
        prs: {
          1: prNode(1, { rollup: 'SUCCESS' }),
          2: prNode(2, { state: 'MERGED', rollup: null }),
          3: prNode(3, { state: 'CLOSED', draft: true, rollup: 'FAILURE' }),
        },
      }),
      poll({ numbers: [1, 2, 3] }),
    );
    should(parsed?.prs.get(1)?.observation).deepEqual({
      url: prUrl(1),
      state: 'open',
      draft: false,
      checks: 'passing',
      checksSha: HEAD_SHA,
      headSha: HEAD_SHA,
      createdAt: '2026-10-30T08:00:00Z',
      headRef: 'feat/pr-1',
      mergedAt: null,
      mergeSha: null,
    });
    should(
      parseRepositoryAnswer(answer({ prs: { 1: prNode(1, { createdAt: null }) } }), poll({ numbers: [1] }))?.prs.get(1)
        ?.observation.createdAt,
    ).be.null();
    should(parsed?.prs.get(2)?.observation).match({
      state: 'merged',
      checks: 'none',
      mergedAt: '2026-10-30T09:00:00Z',
      mergeSha: SHA,
    });
    should(parsed?.prs.get(3)?.observation).match({ state: 'closed', draft: true, checks: 'failing' });
    should(parsed?.prs.get(3)?.headRefName).equal('feat/pr-3');
    should(parsed?.releases).be.null();
  });

  it('should carry the head and the base branch of a PR, and leave the base unread when GitHub gave none', () => {
    const parsed = parseRepositoryAnswer(
      answer({
        prs: {
          1: prNode(1, { head: 'feat/a', base: 'feat/base' }),
          2: prNode(2, { base: null }),
          3: { ...prNode(3), baseRefName: 7 },
        },
      }),
      poll({ numbers: [1, 2, 3] }),
    );
    should(parsed?.prs.get(1)?.observation).match({ headRef: 'feat/a', baseRef: 'feat/base' });
    should(parsed?.prs.get(2)?.observation.baseRef).be.undefined();
    should(parsed?.prs.get(3)?.observation.baseRef).be.undefined();
    should(parsed?.prs.get(3)?.observation.headRef).equal('feat/pr-3');
    // Whether it goes into the repository's default branch, said only where GitHub named both.
    const into = (base: string | null, name?: string) => {
      const raw = JSON.parse(answer({ prs: { 1: prNode(1, { base }) } }));
      raw.data.repository.defaultBranchRef = name === undefined ? null : { name };
      return parseRepositoryAnswer(JSON.stringify(raw), poll({ numbers: [1] }))?.prs.get(1)?.observation.intoDefault;
    };
    should(into('trunk', 'trunk')).be.true();
    should(into('feat/base', 'trunk')).be.false();
    should(into('trunk')).be.undefined();
    should(into(null, 'trunk')).be.undefined();
    should(pollArguments(poll({ numbers: [1] }))?.join(' ')).containEql('headRefName baseRefName');
  });

  it('should count a green only when the rollup is of the PR head: another commit, no commit, or no head reads as pending (G8)', () => {
    const other = 'd'.repeat(40);
    const read = (options: Parameters<typeof prNode>[1]) =>
      parseRepositoryAnswer(
        answer({ prs: { 1: prNode(1, { rollup: 'SUCCESS', ...options }) } }),
        poll({ numbers: [1] }),
      )?.prs.get(1)?.observation;

    // Assert
    should(read({})).match({ checks: 'passing', checksSha: HEAD_SHA });
    should(read({ rollupOid: other })).match({ checks: 'pending', headSha: HEAD_SHA });
    should(read({ rollupOid: other })?.checksSha).be.undefined();
    should(read({ rollupOid: null })).match({ checks: 'pending' });
    should(read({ headOid: null })).match({ checks: 'pending' });
    should(read({ headOid: null })?.headSha).be.undefined();
    // a red or pending rollup is read as it is, whatever commit it is of
    should(read({ rollup: 'FAILURE', rollupOid: other })).match({ checks: 'failing' });
  });

  it('should leave unobserved a PR that is missing, malformed, from another repository, or a merge it cannot name', () => {
    const parsed = parseRepositoryAnswer(
      answer({
        prs: {
          1: null,
          2: { number: 2 },
          3: prNode(3, { repo: 'someone/else' }),
          4: prNode(4, { state: 'MERGED', sha: null }),
          5: prNode(5, { state: 'MERGED', mergedAt: null }),
          6: { ...prNode(6), commits: null },
          7: prNode(8),
        },
      }),
      poll({ numbers: [1, 2, 3, 4, 5, 6, 7] }),
    );
    should([...(parsed?.prs.keys() ?? [])]).deepEqual([6]);
    should(parsed?.prs.get(6)?.observation.checks).equal('none');
  });

  it('should list the PRs opened from each branch, but never the default branch', () => {
    const parsed = parseRepositoryAnswer(
      answer({
        branches: [
          [prNode(10, { head: 'feat/x' }), prNode(11, { head: 'feat/other' }), 'junk'],
          [prNode(12, { head: 'main' })],
        ],
      }),
      poll({ numbers: [], branches: ['feat/x', 'main', 'feat/missing'] }),
    );
    should(parsed?.branches.get('feat/x')?.map(pr => pr.number)).deepEqual([10]);
    should(parsed?.branches.has('main')).be.false();
    should(parsed?.branches.has('feat/missing')).be.false();
  });

  it('should read the published v* releases newest first, skipping drafts, prereleases and other tags', () => {
    const parsed = parseRepositoryAnswer(
      answer({
        releases: [
          { tagName: 'v4.111.0', publishedAt: '2026-10-30T11:00:00Z' },
          { tagName: 'v4.110.0', publishedAt: '2026-10-30T10:00:00Z' },
          { tagName: 'v4.112.0', publishedAt: null, isDraft: true },
          { tagName: 'v4.112.0-rc.1', publishedAt: '2026-10-30T12:00:00Z', isPrerelease: true },
          { tagName: 'nightly', publishedAt: '2026-10-30T12:00:00Z' },
          { tagName: 'v9.9.9', publishedAt: null },
        ],
      }),
      poll({ releases: true }),
    );
    should(parsed?.releases).deepEqual([
      { tag: 'v4.111.0', version: '4.111.0', publishedAt: '2026-10-30T11:00:00Z' },
      { tag: 'v4.110.0', version: '4.110.0', publishedAt: '2026-10-30T10:00:00Z' },
    ]);
    const broken = JSON.stringify({ data: { repository: { releases: 'nope', defaultBranchRef: null } } });
    should(parseRepositoryAnswer(broken, poll({ releases: true }))?.releases).deepEqual([]);
  });

  it('should answer null when there is no repository in the answer at all', () => {
    should(parseRepositoryAnswer('not json', poll())).be.null();
    should(parseRepositoryAnswer('{"errors": []}', poll())).be.null();
    should(parseRepositoryAnswer('{"data": null}', poll())).be.null();
    should(parseRepositoryAnswer('{"data": {"repository": null}}', poll())).be.null();
  });
});
