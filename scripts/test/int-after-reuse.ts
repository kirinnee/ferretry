// scripts/ci/int-after-reuse.sh against fixtures: one YES, and one NO per rule (a to e), plus an API error at each call.
// `gh` and `git` are stubs on PATH; nothing reaches GitHub. The rule list is in the script's header. Any doubt must be a NO.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = 'fixture/repo';
const baseRef = 'rebuild/5.0-after';
const sha = 'a'.repeat(40);
const tree = '1'.repeat(40);
const head = 'b'.repeat(40);
const runUrl = `https://github.com/${repo}/actions/runs/4242`;

type Fixture = {
  pulls: unknown;
  statuses: unknown;
  run: unknown;
  jobs: unknown;
  jobLog: string;
  /** Names of the calls (`pulls`, `statuses`, `run`, `jobs`, `log`) whose API answer is an error. */
  failing: string[];
  tree: string | null;
  parents: string[] | null;
  env: Record<string, string>;
};
const pull = {
  number: 7,
  merged_at: '2026-01-01T00:00:00Z',
  merge_commit_sha: sha,
  base: { ref: baseRef },
  head: { sha: head, ref: 'train/2026-12-18', repo: { full_name: repo } },
};
const status = (over: Record<string, unknown> = {}) => ({
  id: 20,
  context: 'Full CI',
  state: 'success',
  creator: { login: 'github-actions[bot]' },
  description: `quick checks and the full set passed on this commit; tree ${tree}`,
  target_url: runUrl,
  ...over,
});
const trainStatus = (over: Record<string, unknown> = {}) =>
  status({ id: 21, context: 'Train CI', description: 'train green', ...over });
const verdictLog = (pr = 7, base = baseRef) =>
  [
    '##[group]Run ./scripts/ci/full-status.sh verdict',
    '\u001b[36;1m./scripts/ci/full-status.sh verdict\u001b[0m',
    'shell: /usr/bin/bash -e {0}',
    'env:',
    `  HEAD_SHA: ${head}`,
    '  EVENT_NAME: pull_request',
    `  PR_NUMBER: ${pr}`,
    `  HEAD_REF: ${pull.head.ref}`,
    `  BASE_REF: ${base}`,
    '##[endgroup]',
    'Full CI: success',
  ]
    .map(line => `2026-12-21T14:49:43.1234567Z ${line}`)
    .join('\n');
const base = (): Fixture => ({
  pulls: [pull],
  statuses: [status({ id: 10, state: 'pending', description: 'full set not run on this commit' }), status()],
  run: {
    path: '.github/workflows/ci.yaml',
    event: 'pull_request',
    head_sha: head,
    head_branch: pull.head.ref,
    head_repository: { full_name: repo },
    pull_requests: [{ number: pull.number, head: { sha: head, ref: pull.head.ref }, base: { ref: baseRef } }],
    conclusion: 'success',
  },
  jobs: [
    {
      jobs: [
        {
          id: 8181,
          run_id: 4242,
          name: 'Full CI',
          conclusion: 'success',
          steps: [{ name: 'Judge the full set on this exact head', conclusion: 'success' }],
        },
      ],
    },
  ],
  jobLog: verdictLog(),
  failing: [],
  tree,
  parents: ['c'.repeat(40), head],
  env: {},
});

const root = mkdtempSync(join(tmpdir(), 'int-after-reuse-'));
const realGit = Bun.which('git');
assert.ok(realGit, 'git is available for the shallow merge fixture');
const bin = join(root, 'bin');
mkdirSync(bin);
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env bash
set -euo pipefail
[[ $1 == api ]] || exit 64
case "$2" in
*"/commits/$FIXTURE_SHA/pulls") name=pulls ;;
*"/commits/$FIXTURE_HEAD/statuses"*) name=statuses ;;
*"/actions/runs/4242") name=run ;;
*"/actions/runs/4242/jobs?filter=latest&per_page=100") name=jobs ;;
*"/actions/jobs/8181/logs") name=log ;;
*) echo "unexpected gh call: $*" >&2; exit 64 ;;
esac
printf '%s\\n' "$name" >>"$FIXTURE_CALLS"
[[ ! -e "$FIXTURE_DIR/$name.fail" ]] || { echo "HTTP 500" >&2; exit 1; }
if [[ $name == log ]]; then
  # Modern gh refuses raw ANSI-containing runner logs unless explicitly allowed; the gate captures, never prints them.
  [[ $* == *--allow-escape-sequences* ]] || { echo 'the response contains terminal escape sequences' >&2; exit 1; }
  cat "$FIXTURE_DIR/log.txt"
else cat "$FIXTURE_DIR/$name.json"; fi
`,
);
writeFileSync(
  join(bin, 'git'),
  `#!/usr/bin/env bash
if [[ -n \${FIXTURE_GIT_REPO:-} ]]; then
  exec "$FIXTURE_REAL_GIT" -C "$FIXTURE_GIT_REPO" "$@"
fi
if [[ $1 == cat-file && $2 == -p && $3 == "$FIXTURE_SHA" ]]; then
  [[ $FIXTURE_PARENTS_READABLE == true ]] || exit 128
  printf 'tree %s\\n%s\\n\\nfixture commit\\nparent %s\\n' "$FIXTURE_TREE" "$FIXTURE_PARENTS" "$FIXTURE_HEAD"
  exit 0
fi
[[ $1 == rev-parse && $2 == "$FIXTURE_SHA^{tree}" && -n \${FIXTURE_TREE:-} ]] || exit 128
printf '%s\\n' "$FIXTURE_TREE"
`,
);
chmodSync(join(bin, 'gh'), 0o755);
chmodSync(join(bin, 'git'), 0o755);

let counter = 0;
const decide = (fixture: Fixture) => {
  const dir = join(root, `case-${++counter}`);
  mkdirSync(dir);
  const files: [string, unknown][] = [
    ['pulls', fixture.pulls],
    ['statuses', fixture.statuses],
    ['run', fixture.run],
    ['jobs', fixture.jobs],
  ];
  for (const [name, value] of files) writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
  writeFileSync(join(dir, 'log.txt'), fixture.jobLog);
  for (const name of fixture.failing) writeFileSync(join(dir, `${name}.fail`), '');
  const output = join(dir, 'output');
  const summary = join(dir, 'summary');
  const calls = join(dir, 'calls');
  for (const file of [output, summary, calls]) writeFileSync(file, '');
  const result = Bun.spawnSync(['./scripts/ci/int-after-reuse.sh'], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: process.env.HOME ?? root,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: `refs/heads/${baseRef}`,
      GITHUB_SHA: sha,
      GITHUB_REPOSITORY: repo,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      FIXTURE_DIR: dir,
      FIXTURE_SHA: sha,
      FIXTURE_HEAD: head,
      FIXTURE_CALLS: calls,
      FIXTURE_TREE: fixture.tree ?? '',
      FIXTURE_PARENTS_READABLE: String(fixture.parents !== null),
      FIXTURE_PARENTS: fixture.parents?.map(parent => `parent ${parent}`).join('\n') ?? '',
      ...fixture.env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const out = readFileSync(output, 'utf8');
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    summary: readFileSync(summary, 'utf8'),
    proved: /^proved=(.*)$/m.exec(out)?.[1],
    proof: /^proof=(.*)$/m.exec(out)?.[1],
    calls: readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
  };
};
const mutate = (change: (fixture: Fixture) => void): Fixture => {
  const fixture = base();
  change(fixture);
  return fixture;
};

try {
  // YES: a green train's merge, same tree.
  const yes = decide(base());
  assert.equal(yes.code, 0);
  assert.equal(yes.proved, 'true');
  assert.equal(yes.proof, runUrl);
  const line = `Train proof reuse: YES - tree ${tree} passed the full set in ${runUrl} (train PR #7 head ${head})`;
  assert.ok(yes.stdout.includes(line), 'the decision goes to the job log');
  assert.ok(yes.summary.includes(line), 'the decision goes to the job summary');
  for (const rule of ['a.', 'b.', 'c.', 'd.', 'e.'])
    assert.ok(yes.summary.includes(`- ${rule} `), `rule ${rule} is printed`);
  assert.deepEqual(yes.calls, ['pulls', 'statuses', 'run'], 'only three reads');
  // The workflow checks out depth 1. Git's traversal hides its parents, but the raw commit must still prove the merge.
  // Hooks export repository-local GIT_* variables. Never let fixture init/clone address the caller's repository.
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (args: string[]) => {
    const result = Bun.spawnSync([realGit, ...args], {
      env: {
        ...gitEnv,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.test',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.test',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const source = join(root, 'source');
  const shallow = join(root, 'shallow');
  git(['init', '--initial-branch=main', source]);
  assert.ok(existsSync(join(source, '.git')), 'init created the fixture repository before any refs are written');
  const realTree = git(['-C', source, 'write-tree']);
  const firstParent = git(['-C', source, 'commit-tree', realTree, '-m', 'base']);
  const realHead = git(['-C', source, 'commit-tree', realTree, '-p', firstParent, '-m', 'train']);
  const realSha = git(['-C', source, 'commit-tree', realTree, '-p', firstParent, '-p', realHead, '-m', 'merge']);
  git(['-C', source, 'update-ref', 'refs/heads/main', realSha]);
  git(['clone', '--depth=1', `file://${source}`, shallow]);
  assert.equal(git(['-C', shallow, 'rev-parse', '--is-shallow-repository']), 'true');
  assert.equal(git(['-C', shallow, 'show', '-s', '--format=%P', realSha]), '', 'traversal hides shallow parents');
  const shallowYes = decide(
    mutate(f => {
      f.pulls = [{ ...pull, merge_commit_sha: realSha, head: { ...pull.head, sha: realHead } }];
      f.statuses = [status({ description: `passed; tree ${realTree}` })];
      f.run = {
        ...(f.run as object),
        head_sha: realHead,
        pull_requests: [{ number: pull.number, head: { sha: realHead, ref: pull.head.ref }, base: pull.base }],
      };
      f.env = {
        GITHUB_SHA: realSha,
        FIXTURE_SHA: realSha,
        FIXTURE_HEAD: realHead,
        FIXTURE_GIT_REPO: shallow,
        FIXTURE_REAL_GIT: realGit,
      };
    }),
  );
  assert.equal(shallowYes.proved, 'true', shallowYes.stdout);
  assert.equal(shallowYes.proof, runUrl);
  // Full CI's newest status wins by id, whichever order the API lists them in.
  assert.equal(decide(mutate(f => (f.statuses = [...(f.statuses as unknown[])].reverse()))).proved, 'true');
  assert.equal(
    decide(mutate(f => (f.statuses = [trainStatus({ id: 30 }), status(), trainStatus({ id: 21, state: 'failure' })])))
      .proved,
    'true',
  );
  // An open pull request or an earlier merged member associated with the commit is not its landing.
  assert.equal(decide(mutate(f => (f.pulls = [pull, { ...pull, number: 9, merged_at: null }]))).proved, 'true');
  assert.equal(
    decide(mutate(f => (f.pulls = [pull, { ...pull, number: 9, merge_commit_sha: 'd'.repeat(40) }]))).proved,
    'true',
  );

  const no = (name: string, fixture: Fixture, reason: RegExp) => {
    const got = decide(fixture);
    assert.equal(got.code, 0, `${name}: a NO is a decision, not a crash`);
    assert.equal(got.proved, 'false', `${name}: must not reuse the proof`);
    assert.equal(got.proof, '', `${name}: no proof URL`);
    assert.match(
      got.stdout,
      /Train proof reuse: NO - .*applies its window as before\./,
      `${name}: says NO and what happens`,
    );
    assert.match(got.stdout, reason, `${name}: says why`);
    return got;
  };

  // a. only a push to the base.
  for (const [eventName, ref] of [
    ['pull_request', 'refs/pull/7/merge'],
    ['workflow_dispatch', `refs/heads/${baseRef}`],
    ['push', 'refs/heads/main'],
    ['push', 'refs/heads/feature'],
    ['push', 'refs/tags/v1.0.0'],
    ['', ''],
  ] as const) {
    const got = no(
      `a ${eventName} ${ref}`,
      mutate(f => ((f.env.GITHUB_EVENT_NAME = eventName), (f.env.GITHUB_REF = ref))),
      /not a push to refs\/heads\/rebuild\/5\.0-after/,
    );
    assert.deepEqual(got.calls, [], 'a: nothing is asked of GitHub off the base');
  }
  // b. the push's tree must be readable.
  no(
    'b git fails',
    mutate(f => (f.tree = null)),
    /cannot read the tree/,
  );
  no(
    'b not a hash',
    mutate(f => (f.tree = 'not-a-tree')),
    /not a 40-hex object/,
  );
  no(
    'b bad sha',
    mutate(f => (f.env.GITHUB_SHA = 'HEAD')),
    /GITHUB_SHA 'HEAD' is not a 40-hex/,
  );
  no(
    'b bad repository',
    mutate(f => (f.env.GITHUB_REPOSITORY = 'nope')),
    /is not owner\/name/,
  );
  // c. exactly one merged TRAIN pull request whose merge commit this is.
  no(
    'c api error',
    mutate(f => f.failing.push('pulls')),
    /API error listing the pull requests/,
  );
  no(
    'c no pull request (a hand push)',
    mutate(f => (f.pulls = [])),
    /belongs to 0 pull requests/,
  );
  no(
    'c not merged',
    mutate(f => (f.pulls = [{ ...pull, merged_at: null }])),
    /belongs to 0 pull requests/,
  );
  no(
    'c other base',
    mutate(f => (f.pulls = [{ ...pull, base: { ref: 'main' } }])),
    /belongs to 0 pull requests/,
  );
  no(
    'c two merged',
    mutate(f => (f.pulls = [pull, { ...pull, number: 8 }])),
    /belongs to 2 pull requests/,
  );
  no(
    'c no head sha',
    mutate(f => (f.pulls = [{ ...pull, head: { ...pull.head, sha: undefined } }])),
    /has no 40-hex head SHA/,
  );
  no(
    'c short head sha',
    mutate(f => (f.pulls = [{ ...pull, head: { ...pull.head, sha: 'abc' } }])),
    /has no 40-hex head SHA/,
  );
  no(
    'c an ordinary pull request is not a train',
    mutate(f => (f.pulls = [{ ...pull, head: { ...pull.head, ref: 'feat/x' } }])),
    /not a train\/<n> branch/,
  );
  no(
    'c a branch that merely contains train',
    mutate(f => (f.pulls = [{ ...pull, head: { ...pull.head, ref: 'fix/train/1' } }])),
    /not a train\/<n> branch/,
  );
  no(
    'c no head ref',
    mutate(f => (f.pulls = [{ ...pull, head: { sha: head } }])),
    /not a train\/<n> branch/,
  );
  no(
    'c a fork named train/',
    mutate(f => (f.pulls = [{ ...pull, head: { ...pull.head, repo: { full_name: 'evil/repo' } } }])),
    /head is in 'evil\/repo'/,
  );
  no(
    'c a deleted fork',
    mutate(f => (f.pulls = [{ ...pull, head: { ...pull.head, repo: null } }])),
    /head is in ''/,
  );
  no(
    'c an associated commit that is not the landing commit',
    mutate(f => (f.pulls = [{ ...pull, merge_commit_sha: 'c'.repeat(40) }])),
    /belongs to 0 pull requests/,
  );
  // GitHub reports merge_commit_sha == push SHA for squash/rebase too; raw parents must reject those landings.
  for (const method of ['squash', 'rebase']) {
    no(
      `c ${method} landing with matching merge_commit_sha`,
      mutate(f => (f.parents = ['c'.repeat(40)])),
      /has 1 parents, not exactly two/,
    );
  }
  no(
    'c cannot read commit',
    mutate(f => (f.parents = null)),
    /cannot read the parents/,
  );
  no(
    'c root commit',
    mutate(f => (f.parents = [])),
    /has 0 parents, not exactly two/,
  );
  no(
    'c octopus merge',
    mutate(f => (f.parents = ['c'.repeat(40), head, 'd'.repeat(40)])),
    /has 3 parents, not exactly two/,
  );
  no(
    'c wrong second parent',
    mutate(f => (f.parents = ['c'.repeat(40), 'd'.repeat(40)])),
    /second parent .* is not train head/,
  );
  no(
    'c head only as first parent',
    mutate(f => (f.parents = [head, 'c'.repeat(40)])),
    /second parent .* is not train head/,
  );
  no(
    'c malformed parent',
    mutate(f => (f.parents = ['bad-parent', head])),
    /has malformed parent SHAs/,
  );
  no(
    'c no merge commit sha',
    mutate(f => (f.pulls = [{ ...pull, merge_commit_sha: null }])),
    /belongs to 0 pull requests/,
  );
  no(
    'c not json',
    mutate(f => (f.pulls = 'oops')),
    /belongs to|could not be read/,
  );
  // d. the newest Full CI must be green, bot-authored, and name the push's tree.
  no(
    'd api error',
    mutate(f => f.failing.push('statuses')),
    /API error listing the statuses/,
  );
  no(
    'd none (status missing)',
    mutate(f => (f.statuses = [])),
    /has no Full CI status/,
  );
  no(
    'd other context only',
    mutate(f => (f.statuses = [status({ context: 'ci/other' })])),
    /has no Full CI status/,
  );
  no(
    'd pending',
    mutate(f => (f.statuses = [status({ state: 'pending' })])),
    /is 'pending', not success/,
  );
  no(
    'd red',
    mutate(f => (f.statuses = [status({ state: 'failure' })])),
    /is 'failure', not success/,
  );
  no(
    'd error',
    mutate(f => (f.statuses = [status({ state: 'error' })])),
    /is 'error', not success/,
  );
  no(
    'd older green, newer red',
    mutate(f => (f.statuses = [status({ id: 30, state: 'failure' }), status({ id: 20 })])),
    /is 'failure', not success/,
  );
  no(
    'd older green, newer pending (listed last)',
    mutate(f => (f.statuses = [status({ id: 20 }), status({ id: 30, state: 'pending' })])),
    /is 'pending', not success/,
  );
  no(
    'd other creator',
    mutate(f => (f.statuses = [status({ creator: { login: 'someone' } })])),
    /posted by 'someone'/,
  );
  no(
    'd no creator',
    mutate(f => (f.statuses = [status({ creator: null })])),
    /posted by ''/,
  );
  no(
    'd no tree in the description',
    mutate(f => (f.statuses = [status({ description: 'passed' })])),
    /names no tested tree/,
  );
  no(
    'd null description',
    mutate(f => (f.statuses = [status({ description: null })])),
    /names no tested tree/,
  );
  no(
    'd short tree',
    mutate(f => (f.statuses = [status({ description: 'passed; tree 1234' })])),
    /names no tested tree/,
  );
  no(
    'd tree not at the end',
    mutate(f => (f.statuses = [status({ description: `passed; tree ${tree} extra` })])),
    /names no tested tree/,
  );
  no(
    'd tree mismatch (a hotfix moved the base)',
    mutate(f => (f.statuses = [status({ description: `passed; tree ${'2'.repeat(40)}` })])),
    /tested tree 2{40} but this push is tree 1{40}/,
  );
  // Train CI is not part of the proof, whether absent (the base fixture), stale or unrelated.
  for (const extra of [
    trainStatus(),
    ...['failure', 'pending', 'error'].map(state => trainStatus({ state })),
    trainStatus({ creator: { login: 'someone' } }),
    trainStatus({ creator: null }),
    trainStatus({ target_url: `https://github.com/${repo}/actions/runs/4243` }),
    trainStatus({ target_url: null }),
  ]) {
    const got = decide(mutate(f => (f.statuses = [status(), extra])));
    assert.equal(got.code, 0);
    assert.equal(got.proved, 'true', 'only Full CI and its successful run prove the tree');
    assert.equal(got.proof, runUrl);
  }
  for (const state of ['failure', 'pending', 'error']) {
    no(
      `d green Train CI cannot rescue Full CI ${state}`,
      mutate(f => (f.statuses = [status({ state }), trainStatus()])),
      new RegExp(`Full CI status .* is '${state}', not success`),
    );
  }
  // e. the status must point at a successful pull_request run of ci.yaml on that head.
  // Another PR can share the train head and tested tree while the landed root's own Full CI is missing or red.
  no(
    'e same SHA and tree, different PR',
    mutate(f => {
      f.run = {
        ...(f.run as object),
        head_branch: 'feature/shared-head',
        pull_requests: [{ number: 8, head: { sha: head, ref: 'feature/shared-head' }, base: { ref: baseRef } }],
      };
    }),
    /does not belong to landed train PR #7/,
  );
  no(
    'e same SHA/ref/tree shared by different PRs with empty run associations',
    mutate(f => {
      f.pulls = [pull, { ...pull, number: 8, merged_at: null }];
      f.run = { ...(f.run as object), pull_requests: [] };
      f.jobLog = verdictLog(8);
    }),
    /does not belong to landed train PR #7/,
  );
  // A pre-retarget run from another base can match repo, train ref, SHA and tested tree. When GitHub clears its
  // associations after landing (as for train 15), none of those surviving fields proves the event's PR or base.
  no(
    'e pre-retarget proof with matching repo/ref/SHA/tree and empty associations',
    mutate(f => {
      f.run = { ...(f.run as object), pull_requests: [] };
      f.jobLog = verdictLog(7, 'main');
    }),
    /does not belong to landed train PR #7/,
  );
  // Historical train 15 loses associations after landing, but the runner's verdict-step env is a run-bound record
  // of the event's PR and base. Only that record can rescue an empty association list.
  const emptyAssociations = () => mutate(f => (f.run = { ...(f.run as object), pull_requests: [] }));
  const loggedIdentity = decide(emptyAssociations());
  assert.equal(loggedIdentity.proved, 'true', loggedIdentity.stdout);
  assert.equal(loggedIdentity.proof, runUrl);
  assert.deepEqual(loggedIdentity.calls, ['pulls', 'statuses', 'run', 'jobs', 'log']);
  const colouredIdentity = emptyAssociations();
  colouredIdentity.jobLog = colouredIdentity.jobLog
    .split('\n')
    .map(line => `\u001b[32m${line}\u001b[0m`)
    .join('\n');
  const colouredProof = decide(colouredIdentity);
  assert.equal(colouredProof.proved, 'true', colouredProof.stdout);
  const verdictJobs = (f: Fixture) =>
    (f.jobs as [{ jobs: [{ run_id: number; conclusion: string; steps: unknown[] }] }])[0].jobs;
  for (const [name, change] of [
    ['missing Full CI job', (f: Fixture) => (f.jobs = [{ jobs: [] }])],
    ['failed jobs read', (f: Fixture) => f.failing.push('jobs')],
    ['failed log read', (f: Fixture) => f.failing.push('log')],
    ['no log', (f: Fixture) => (f.jobLog = '')],
    ['wrong head SHA', (f: Fixture) => (f.jobLog = f.jobLog.replace(head, 'c'.repeat(40)))],
    ['wrong head ref', (f: Fixture) => (f.jobLog = f.jobLog.replace(pull.head.ref, 'train/another'))],
    ['wrong event', (f: Fixture) => (f.jobLog = f.jobLog.replace('EVENT_NAME: pull_request', 'EVENT_NAME: push'))],
    ['missing PR number', (f: Fixture) => (f.jobLog = f.jobLog.replace('  PR_NUMBER: 7', '  UNUSED: 7'))],
    ['missing base', (f: Fixture) => (f.jobLog = f.jobLog.replace('  BASE_REF:', '  UNUSED:'))],
    ['duplicate PR number', (f: Fixture) => (f.jobLog = f.jobLog.replace('env:', 'env:\n  PR_NUMBER: 7'))],
    ['duplicate base', (f: Fixture) => (f.jobLog = f.jobLog.replace('env:', `env:\n  BASE_REF: ${baseRef}`))],
    ['duplicate env block', (f: Fixture) => (f.jobLog = f.jobLog.replace('env:', 'env:\nenv:'))],
    ['duplicate verdict group', (f: Fixture) => (f.jobLog += `\n${verdictLog()}`)],
    ['unclosed verdict group', (f: Fixture) => (f.jobLog = f.jobLog.replace('##[endgroup]', ''))],
    [
      'identity outside verdict group',
      (f: Fixture) => (f.jobLog = f.jobLog.replace('full-status.sh verdict', 'other.sh')),
    ],
    ['identity outside env', (f: Fixture) => (f.jobLog = f.jobLog.replace('env:', 'output:'))],
    [
      'env echoed after the step',
      (f: Fixture) => (f.jobLog = `##[endgroup]\n${verdictLog().split('\n').slice(1).join('\n')}`),
    ],
    ['duplicate Full CI job', (f: Fixture) => verdictJobs(f).push(verdictJobs(f)[0])],
    ['wrong job run', (f: Fixture) => (verdictJobs(f)[0].run_id = 9999)],
    ['failed Full CI job', (f: Fixture) => (verdictJobs(f)[0].conclusion = 'failure')],
    ['missing verdict step', (f: Fixture) => (verdictJobs(f)[0].steps = [])],
  ] as const) {
    const fixture = emptyAssociations();
    change(fixture);
    no(`e empty associations: ${name}`, fixture, /does not belong to landed train PR #7|identity|API error/);
  }
  for (const [name, fields] of [
    ['different train after merge', { head_branch: 'train/another', pull_requests: [] }],
    ['missing train ref', { head_branch: null, pull_requests: [] }],
    ['fork with the same train ref', { head_repository: { full_name: 'other/repo' }, pull_requests: [] }],
    ['missing head repository', { head_repository: null, pull_requests: [] }],
    ['different PR on the same ref', { pull_requests: [{ number: 8, head: pull.head, base: pull.base }] }],
    ['different PR head SHA', { pull_requests: [{ ...pull, head: { ...pull.head, sha: 'c'.repeat(40) } }] }],
    ['different PR head ref', { pull_requests: [{ ...pull, head: { ...pull.head, ref: 'train/another' } }] }],
    ['different PR base', { pull_requests: [{ ...pull, base: { ref: 'main' } }] }],
    ['missing PR associations', { pull_requests: null }],
    ['malformed PR associations', { pull_requests: {} }],
  ] as const) {
    no(
      `e ${name}`,
      mutate(f => (f.run = { ...(f.run as object), ...fields })),
      /does not belong to landed train PR #7/,
    );
  }
  no(
    'e other repository',
    mutate(
      f =>
        (f.statuses = [
          status({ target_url: 'https://github.com/other/repo/actions/runs/4242' }),
          trainStatus({ target_url: 'https://github.com/other/repo/actions/runs/4242' }),
        ]),
    ),
    /is not a run of fixture\/repo/,
  );
  no(
    'e not a run url',
    mutate(
      f =>
        (f.statuses = [
          status({ target_url: `${runUrl}/attempts/2` }),
          trainStatus({ target_url: `${runUrl}/attempts/2` }),
        ]),
    ),
    /not a plain run URL/,
  );
  no(
    'e no target',
    mutate(f => (f.statuses = [status({ target_url: null }), trainStatus({ target_url: null })])),
    /is not a run of fixture\/repo/,
  );
  no(
    'e api error',
    mutate(f => f.failing.push('run')),
    /API error reading run 4242/,
  );
  no(
    'e other workflow',
    mutate(f => (f.run = { ...(f.run as object), path: '.github/workflows/release.yaml' })),
    /is not a successful pull_request run of \.github\/workflows\/ci\.yaml/,
  );
  no(
    'e path with a ref suffix',
    mutate(f => (f.run = { ...(f.run as object), path: '.github/workflows/ci.yaml@refs/heads/x' })),
    /is not a successful pull_request run/,
  );
  no(
    'e other event',
    mutate(f => (f.run = { ...(f.run as object), event: 'workflow_dispatch' })),
    /event=workflow_dispatch/,
  );
  no(
    'e other head',
    mutate(f => (f.run = { ...(f.run as object), head_sha: 'c'.repeat(40) })),
    /is not a successful pull_request run/,
  );
  no(
    'e failed run',
    mutate(f => (f.run = { ...(f.run as object), conclusion: 'failure' })),
    /conclusion=failure/,
  );
  no(
    'e unfinished run',
    mutate(f => (f.run = { ...(f.run as object), conclusion: null })),
    /conclusion=null/,
  );
  no(
    'e missing field',
    mutate(f => (f.run = { path: '.github/workflows/ci.yaml', event: 'pull_request' })),
    /is not a successful pull_request run/,
  );
  no(
    'e not json',
    mutate(f => (f.run = 'oops')),
    /could not be read|is not a successful/,
  );

  assert.ok(
    !readFileSync('scripts/ci/int-after-reuse.sh', 'utf8').includes('--method'),
    'int-after-reuse.sh never writes to GitHub',
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`✅ Int-after proof reuse: ${counter} fixture decisions passed (YES and a NO for every rule)`);
