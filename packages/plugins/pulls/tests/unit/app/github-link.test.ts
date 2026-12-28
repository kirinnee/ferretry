import { describe, expect, it } from 'bun:test';
import { githubLink } from '../../../app/lib/github-link.ts';

const AT = 'https://github.com/octo/demo';
const repo = { owner: 'octo', name: 'demo' };

describe('what a github.com address is', () => {
  it('reads a pull request: its conversation, its files, its checks, one comment of it', () => {
    const pull = { kind: 'pull', ...repo, number: 12 } as const;
    expect(githubLink(`${AT}/pull/12`)).toEqual(pull);
    expect(githubLink(`${AT}/pull/12/`)).toEqual(pull);
    expect(githubLink(`${AT}/pull/12/commits`)).toEqual(pull);
    expect(githubLink(`${AT}/pull/12/files`)).toEqual({ ...pull, tab: 'files' });
    expect(githubLink(`${AT}/pull/12/changes`)).toEqual({ ...pull, tab: 'files' });
    expect(githubLink(`${AT}/pull/12/checks?check_run_id=5`)).toEqual({ ...pull, tab: 'ci' });
    expect(githubLink(`${AT}/pull/12#issuecomment-99`)).toEqual({ ...pull, comment: 'issuecomment-99' });
    expect(githubLink(`${AT}/pull/12#pullrequestreview-7`)).toEqual({ ...pull, comment: 'pullrequestreview-7' });
    expect(githubLink('https://www.github.com/octo/demo/pull/12')).toEqual(pull);
  });

  it('a comment on a line stands in the files, whichever page the address names', () => {
    const there = { kind: 'pull', ...repo, number: 12, tab: 'files', comment: 'discussion_r55' } as const;
    expect(githubLink(`${AT}/pull/12#discussion_r55`)).toEqual(there);
    expect(githubLink(`${AT}/pull/12/files#discussion_r55`)).toEqual(there);
  });

  it('reads a run of CI, one job of it and an earlier attempt', () => {
    const run = { kind: 'run', ...repo, runId: 52037049715 } as const;
    expect(githubLink(`${AT}/actions/runs/52037049715`)).toEqual(run);
    expect(githubLink(`${AT}/actions/runs/52037049715/job/123456789012?pr=12#step:3:1`)).toEqual({
      ...run,
      jobId: 123456789012,
    });
    expect(githubLink(`${AT}/actions/runs/52037049715/attempts/2`)).toEqual({ ...run, attempt: 2 });
  });

  it('reads an issue and one comment of it', () => {
    expect(githubLink(`${AT}/issues/3`)).toEqual({ kind: 'issue', ...repo, number: 3 });
    expect(githubLink(`${AT}/issues/3#issuecomment-4`)).toEqual({
      kind: 'issue',
      ...repo,
      number: 3,
      comment: 'issuecomment-4',
    });
  });

  it.each([
    ['no address', 'pull/12'],
    ['another scheme', 'http://github.com/octo/demo/pull/12'],
    ['a scheme that runs', 'javascript:https://github.com/octo/demo/pull/12'],
    ['a host that only ends like it', 'https://evilgithub.com/octo/demo/pull/12'],
    ['a host that only begins like it', 'https://github.com.example.org/octo/demo/pull/12'],
    ['a user in front of another host', 'https://github.com@example.org/octo/demo/pull/12'],
    ['a user in front of the host', 'https://octo:pw@github.com/octo/demo/pull/12'],
    ['another port', 'https://github.com:8443/octo/demo/pull/12'],
    ['the interface for programs', 'https://api.github.com/repos/octo/demo/pulls/12'],
    ['a name GitHub cannot have given', 'https://github.com/oc%2Fto/demo/pull/12'],
    ['a step up in the path', 'https://github.com/octo/%2e%2e/pull/12'],
    ['an empty part', 'https://github.com/octo//demo/pull/12'],
    ['a repository', AT],
    ['a list', `${AT}/pulls`],
    ['number nought', `${AT}/pull/0`],
    ['no number', `${AT}/pull/12a`],
    ['a number past every number', `${AT}/pull/1234567890`],
    ['one commit of a pull request', `${AT}/pull/12/commits/abcdef0`],
    ['some commits of its files', `${AT}/pull/12/files/abc..def`],
    ['a page of it we do not have', `${AT}/pull/12/conflicts`],
    ['its patch', `${AT}/pull/12.patch`],
    ['a new issue', `${AT}/issues/new`],
    ['an issue’s page we do not have', `${AT}/issues/3/linked`],
    ['a workflow', `${AT}/actions/workflows/ci.yaml`],
    ['a run’s artifacts', `${AT}/actions/runs/52/artifacts/9`],
    ['a job with no id', `${AT}/actions/runs/52/job`],
    ['a job with more behind it', `${AT}/actions/runs/52/job/9/logs`],
    ['a file', `${AT}/blob/main/README.md`],
  ])('%s is an ordinary link', (_what, href) => {
    expect(githubLink(href)).toBeUndefined();
  });

  it('a place it does not know is left out, the page stays', () => {
    expect(githubLink(`${AT}/pull/12#"><img src=x>`)).toEqual({ kind: 'pull', ...repo, number: 12 });
    expect(githubLink(`${AT}/issues/3#issuecomment-0`)).toEqual({ kind: 'issue', ...repo, number: 3 });
  });
});
