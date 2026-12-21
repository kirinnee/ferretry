import { expect, test } from 'bun:test';
import type { PublicWebLimits, PublicWebPort } from '@ferretry/kernel/contract';
import { PublicGitHubReader } from '../../../daemon/adapters/public-github-reader.ts';
import { GitHubIntake } from '../../../daemon/lib/share/github.ts';

const repository = 'friend/skills';
const api = `https://api.github.com/repos/${repository}`;
const commit = 'c'.repeat(40);
const tag = 'b'.repeat(40);

test.each(['light', 'annotated'] as const)(
  'a %s tag resolves through the guarded reader after a typed branch 404',
  async kind => {
    const calls: { url: string; limits: PublicWebLimits }[] = [];
    const documents = new Map([
      [
        `${api}/git/ref/tags/v1`,
        {
          ref: 'refs/tags/v1',
          object: { type: kind === 'light' ? 'commit' : 'tag', sha: kind === 'light' ? commit : tag },
        },
      ],
      [`${api}/git/tags/${tag}`, { sha: tag, object: { type: 'commit', sha: commit } }],
      [`${api}/commits/${commit}`, { sha: commit, commit: { committer: { date: '2026-12-01T00:00:00Z' } } }],
    ]);
    const web: PublicWebPort = {
      get: async (url, limits) => {
        calls.push({ url, limits });
        const value = documents.get(url);
        return {
          url,
          status: value === undefined ? 404 : 200,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify(value ?? {})),
        };
      },
    };
    const reader = new PublicGitHubReader(web, () => 0);
    const pin = await new GitHubIntake(reader, () => 0).resolve(repository, 'v1');
    expect(pin.commit).toBe(commit);
    expect(pin.ref).toBe('refs/tags/v1');
    expect(calls[0]?.url).toBe(`${api}/git/ref/heads/v1`);
    expect(
      calls.every(call => call.limits.allowedHosts?.join(',') === 'api.github.com,raw.githubusercontent.com'),
    ).toBe(true);
  },
);
