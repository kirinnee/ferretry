import { describe, expect, test } from 'bun:test';
import { runPullUrl } from '../../daemon/lib/rounds/pull.ts';
import { HEAD_A, HEAD_B, pr } from '../support/rounds-facts.ts';

const RUN = { repo: { owner: 'o', name: 'r' }, branch: 'work/x' };
const MINE = 'https://github.com/o/r/pull/9';
const OTHER = 'https://github.com/o/other/pull/8';

describe('the PR that is the run’s', () => {
  test('is picked by the run’s repository and branch, whatever order the links are in', () => {
    expect(runPullUrl([pr(OTHER), pr(MINE)], RUN, HEAD_A)).toBe(MINE);
    expect(runPullUrl([pr(MINE), pr(OTHER)], RUN, HEAD_A)).toBe(MINE);
  });

  test('ignores the case of a repository name (GitHub does)', () => {
    expect(runPullUrl([pr('https://github.com/O/R/pull/9')], RUN, HEAD_A)).toBe('https://github.com/O/R/pull/9');
  });

  test('is not another branch’s, not a merged or closed PR, and not a link the watcher has not read', () => {
    expect(runPullUrl([pr(MINE, { headRef: 'work/y' })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE, { state: 'merged' })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE, { state: 'closed' })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE, { headRef: undefined })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE, { state: 'unknown' })], RUN, HEAD_A)).toBe(MINE);
  });

  test('two that qualify: the reviewed head decides, and with no answer there is none', () => {
    const second = 'https://github.com/o/r/pull/10';
    expect(runPullUrl([pr(MINE, { revision: HEAD_B }), pr(second, { revision: HEAD_A })], RUN, HEAD_A)).toBe(second);
    expect(runPullUrl([pr(MINE), pr(second)], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE, { revision: HEAD_A }), pr(second, { revision: HEAD_A })], RUN, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE), pr(second)], RUN, null)).toBeUndefined();
  });

  test('a run that names no repository or branch has none', () => {
    expect(runPullUrl([pr(MINE)], { branch: 'work/x' }, HEAD_A)).toBeUndefined();
    expect(runPullUrl([pr(MINE)], { repo: RUN.repo }, HEAD_A)).toBeUndefined();
  });
});
