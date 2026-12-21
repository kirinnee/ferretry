import { describe, expect, test } from 'bun:test';
import {
  resolveGitHub,
  confirmGitHubHistory,
  type GitHubJsonReader,
} from '../../../daemon/lib/share/github-history.ts';
import { GitHubPinLedger } from '../../../daemon/lib/share/github-pins.ts';
import { GitHubIntakeError } from '../../../daemon/lib/share/github-shapes.ts';
import { GitHubNamedRefSchema } from '../../../contract/github.ts';
const COMMIT = 'a'.repeat(40);
const TAG = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
function fixture() {
  const documents = new Map<string, unknown>([
    ['', { default_branch: 'main' }],
    ['git/ref/heads/main', { ref: 'refs/heads/main', object: { type: 'commit', sha: COMMIT } }],
    [`commits/${COMMIT}`, { sha: COMMIT, commit: { committer: { date: '2026-12-19T20:00:00Z' } } }],
    [`compare/main...${COMMIT}`, { status: 'behind' }],
    ['tags?per_page=100&page=1', []],
  ]);
  const seen: string[] = [];
  const read: GitHubJsonReader = async (schema, path) => {
    seen.push(path);
    const value = documents.get(path);
    if (value instanceof Error) throw value;
    if (value === undefined) throw new GitHubIntakeError('github_not_found', 'not found', 404);
    return schema.parse(value);
  };
  return { documents, seen, read };
}

describe('GitHub repository history', () => {
  test('resolves only a named reference and binds its exact commit and date', async () => {
    const f = fixture();
    expect(await resolveGitHub('friend/skills', undefined, f.read)).toMatchObject({
      commit: COMMIT,
      ref: 'refs/heads/main',
      repositoryHistory: 'confirmed',
    });
    expect(f.seen).toEqual(['', 'git/ref/heads/main', `commits/${COMMIT}`]);
    expect(await resolveGitHub('friend/skills', 'refs/heads/main', f.read)).toMatchObject({ commit: COMMIT });
  });
  test('a named tag is peeled through its annotated tag object, never treated as a moving pin', async () => {
    const f = fixture();
    f.documents.set('git/ref/tags/release/v1', { ref: 'refs/tags/release/v1', object: { type: 'tag', sha: TAG } });
    f.documents.set(`git/tags/${TAG}`, { sha: TAG, object: { type: 'commit', sha: COMMIT } });
    const pin = await resolveGitHub('friend/skills', 'release/v1', f.read);
    expect(pin.ref).toBe('refs/tags/release/v1');
    expect(pin.commit).toBe(COMMIT);
    expect(f.seen).toEqual([
      'git/ref/heads/release/v1',
      'git/ref/tags/release/v1',
      `git/tags/${TAG}`,
      `commits/${COMMIT}`,
    ]);
  });
  test('raw hashes, pull request refs, revision expressions and invalid ref syntax are refused', () => {
    for (const ref of [
      COMMIT,
      'refs/pull/123/head',
      'refs/remotes/origin/main',
      'HEAD',
      'main~1',
      'v1^{}',
      '../main',
      'a..b',
      'a//b',
      '.hidden',
      'branch.lock',
      'a/',
      'a.',
      'a\\b',
      'a@{1}',
    ])
      expect(GitHubNamedRefSchema.safeParse(ref).success).toBe(false);
    for (const ref of ['main', 'release/v1', 'refs/heads/feature/x', 'refs/tags/v1'])
      expect(GitHubNamedRefSchema.safeParse(ref).success).toBe(true);
  });
  test('a missing named ref is actionable and network failures never become a fallback tag lookup', async () => {
    const f = fixture();
    await expect(resolveGitHub('friend/skills', 'missing', f.read)).rejects.toMatchObject({
      code: 'github_ref_unknown',
    });
    f.documents.set('git/ref/heads/error', new GitHubIntakeError('github_rate_limited', 'hourly limit', 429));
    await expect(resolveGitHub('friend/skills', 'error', f.read)).rejects.toMatchObject({
      code: 'github_rate_limited',
    });
    expect(f.seen.includes('git/ref/tags/error')).toBe(false);
  });
  test('a mismatched ref, branch object, tag object or commit is refused', async () => {
    const f = fixture();
    for (const reference of [
      { ref: 'refs/pull/1/head', object: { type: 'commit', sha: COMMIT } },
      { ref: 'refs/heads/main', object: { type: 'tag', sha: TAG } },
    ]) {
      f.documents.set('git/ref/heads/main', reference);
      await expect(resolveGitHub('friend/skills', 'main', f.read)).rejects.toMatchObject({
        code: 'github_ref_mismatch',
      });
    }
    f.documents.set('git/ref/tags/v1', { ref: 'refs/tags/v1', object: { type: 'tag', sha: TAG } });
    f.documents.set(`git/tags/${TAG}`, { sha: OTHER, object: { type: 'commit', sha: COMMIT } });
    await expect(resolveGitHub('friend/skills', 'refs/tags/v1', f.read)).rejects.toThrow(
      'annotated tag does not match',
    );
    f.documents.set(`git/tags/${TAG}`, { sha: TAG, object: { type: 'commit', sha: COMMIT } });
    f.documents.set(`commits/${COMMIT}`, { sha: OTHER, commit: { committer: { date: '2026-12-19T20:00:00Z' } } });
    await expect(resolveGitHub('friend/skills', 'refs/tags/v1', f.read)).rejects.toThrow('commit does not match');
  });
  test('nested annotated tags have a fixed resolution limit', async () => {
    const f = fixture();
    f.documents.set('git/ref/tags/nested', { ref: 'refs/tags/nested', object: { type: 'tag', sha: TAG } });
    f.documents.set(`git/tags/${TAG}`, { sha: TAG, object: { type: 'tag', sha: TAG } });
    await expect(resolveGitHub('friend/skills', 'refs/tags/nested', f.read)).rejects.toMatchObject({
      code: 'github_tag_limit',
    });
  });
  test('behind and identical commits are in the repository own history; no tag scan is spent', async () => {
    for (const status of ['behind', 'identical']) {
      const f = fixture();
      f.documents.set(`compare/main...${COMMIT}`, { status });
      await confirmGitHubHistory('friend/skills', COMMIT, f.read);
      expect(f.seen).toEqual(['', `compare/main...${COMMIT}`]);
    }
  });
  test('an ahead or diverged fork object is refused unless this repository tags it', async () => {
    for (const status of ['ahead', 'diverged']) {
      const f = fixture();
      f.documents.set(`compare/main...${COMMIT}`, { status });
      await expect(confirmGitHubHistory('trusted/parent', COMMIT, f.read)).rejects.toThrow(
        "not part of trusted/parent's own history",
      );
      f.documents.set('tags?per_page=100&page=1', [{ commit: { sha: COMMIT } }]);
      await confirmGitHubHistory('trusted/parent', COMMIT, f.read);
    }
  });
  test('a missing comparison may be confirmed by a repository tag, but other failures are preserved', async () => {
    const f = fixture();
    f.documents.delete(`compare/main...${COMMIT}`);
    f.documents.set('tags?per_page=100&page=1', [{ commit: { sha: COMMIT } }]);
    await confirmGitHubHistory('friend/skills', COMMIT, f.read);
    f.documents.set(`compare/main...${COMMIT}`, new GitHubIntakeError('github_rate_limited', 'limit', 429));
    await expect(confirmGitHubHistory('friend/skills', COMMIT, f.read)).rejects.toMatchObject({
      code: 'github_rate_limited',
    });
  });
  test('tag scans paginate and stop after 1,000 targets', async () => {
    const f = fixture();
    f.documents.set(`compare/main...${COMMIT}`, { status: 'ahead' });
    for (let page = 1; page <= 10; page += 1)
      f.documents.set(
        `tags?per_page=100&page=${page}`,
        Array.from({ length: 100 }, () => ({ commit: { sha: OTHER } })),
      );
    f.documents.set('tags?per_page=100&page=2', [{ commit: { sha: COMMIT } }]);
    await confirmGitHubHistory('friend/skills', COMMIT, f.read);
    f.documents.set(
      'tags?per_page=100&page=2',
      Array.from({ length: 100 }, () => ({ commit: { sha: OTHER } })),
    );
    f.seen.length = 0;
    await expect(confirmGitHubHistory('friend/skills', COMMIT, f.read)).rejects.toMatchObject({
      code: 'github_commit_unconfirmed',
    });
    expect(f.seen).toHaveLength(12);
  });
  test('resolved pins are bounded, case insensitive, and bound to the repository name', () => {
    const pins = new GitHubPinLedger(2);
    pins.remember('friend/fork', COMMIT);
    expect(pins.has('trusted/parent', COMMIT)).toBe(false);
    pins.remember('Trusted/Parent', OTHER);
    expect(pins.has('trusted/parent', OTHER)).toBe(true);
    pins.remember('friend/fork', COMMIT);
    pins.remember('other/repo', TAG);
    expect(pins.has('trusted/parent', OTHER)).toBe(false);
    expect(pins.has('FRIEND/FORK', COMMIT)).toBe(true);
  });
});
