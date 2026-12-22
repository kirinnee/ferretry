import { describe, expect, test } from 'bun:test';
import { passPull, runPull, runPullUrl } from '../../daemon/lib/rounds/pull.ts';
import { HEAD_A, HEAD_B, pr } from '../support/rounds-facts.ts';

const RUN = { repo: { owner: 'o', name: 'r' }, branch: 'work/x' };
const MINE = 'https://github.com/o/r/pull/9';
const OTHER = 'https://github.com/o/other/pull/8';
/** A PR the watcher has read at the commit the run checked. */
const at = (url: string, revision = HEAD_A, over: object = {}) => pr(url, { revision, ...over });

describe('the PR that is the run’s: its repository, its branch AND the checked head all agree', () => {
  test('is picked whatever order the links are in', () => {
    expect(runPullUrl([at(OTHER), at(MINE)], RUN, HEAD_A)).toBe(MINE);
    expect(runPullUrl([at(MINE), at(OTHER)], RUN, HEAD_A)).toBe(MINE);
  });

  test('ignores the case of a repository name (GitHub does)', () => {
    expect(runPullUrl([at('https://github.com/O/R/pull/9')], RUN, HEAD_A)).toBe('https://github.com/O/R/pull/9');
  });

  test('is not another branch’s, not a merged or closed PR, and a link the watcher has not classified still counts', () => {
    expect(runPullUrl([at(MINE, HEAD_A, { headRef: 'work/y' })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE, HEAD_A, { state: 'merged' })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE, HEAD_A, { state: 'closed' })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE, HEAD_A, { headRef: undefined })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE, HEAD_A, { state: 'unknown' })], RUN, HEAD_A)).toBe(MINE);
  });

  test('a lone same-named branch whose head is not the checked one is NOT the run’s (a fork can reuse the branch name)', () => {
    // The reviewer's probe: the only repository + branch match is at another commit; another repository's PR sits at the checked head.
    const fork = at(MINE, HEAD_B);
    const elsewhere = at(OTHER, HEAD_A);
    expect(runPullUrl([fork, elsewhere], RUN, HEAD_A)).toBeUndefined();
    expect(runPull([fork, elsewhere], RUN, HEAD_A)).toEqual({ kind: 'unsure', links: 2 });
    // A head the watcher never read cannot be the checked one either.
    expect(runPullUrl([pr(MINE)], RUN, HEAD_A)).toBeUndefined();
  });

  test('two that agree on everything are a tie nobody breaks: none', () => {
    const second = 'https://github.com/o/r/pull/10';
    expect(runPullUrl([at(MINE), at(second)], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE, HEAD_B), at(second, HEAD_A)], RUN, HEAD_A)).toBe(second);
  });

  test('a run that names no repository or branch, or no checked head, has none', () => {
    expect(runPullUrl([at(MINE)], { branch: 'work/x' }, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE)], { repo: RUN.repo }, HEAD_A)).toBeUndefined();
    expect(runPullUrl([at(MINE)], RUN, null)).toBeUndefined();
  });
});

describe('why there is none', () => {
  test('no live PR at all is "none"; live PRs of which none is shown to be the run’s is "unsure", with how many', () => {
    expect(runPull([], RUN, HEAD_A)).toEqual({ kind: 'none' });
    expect(runPull([pr(MINE), pr(OTHER)], RUN, HEAD_A)).toEqual({ kind: 'unsure', links: 2 });
    expect(runPull([at(MINE)], RUN, HEAD_A)).toEqual({ kind: 'found', url: MINE });
  });

  test('the pass notice carries the PR, or none (and how many live links there were when it could not tell)', () => {
    expect(passPull([at(MINE)], RUN, HEAD_A)).toEqual({ pr: MINE });
    expect(passPull([], RUN, HEAD_A)).toEqual({ pr: null });
    expect(passPull([pr(MINE)], RUN, HEAD_A)).toEqual({ pr: null, prLinks: 1 });
  });
});
