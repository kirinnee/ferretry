/**
 * Bun `--preload` for a real daemon in a test (see `bootRealDaemon`'s `preload` option): A STAND-IN GITHUB at the process boundary. A SIT must
 * not reach GitHub, so every request to it is answered here: who the made-up token is for, and the one open pull request. Anything else is a
 * 404. Other hosts go through untouched. And A STAND-IN `gh`: where the machine has one, it is never started, so a merge that is let through ends here.
 */
import { basename } from 'node:path';
import { GITHUB_TOKEN_SCOPES } from '../../../../plugins/git-accounts/contract/token.ts';
import { HEAD, LONG_FILE, longText, MAIN, NUMBER, REPO, TOKEN_FILE } from './merge-names.ts';

const real = globalThis.fetch;
/** A file as GitHub sends it: base64 in lines of 60. */
const file = (text: string) => ({
  type: 'file',
  encoding: 'base64',
  size: Buffer.byteLength(text),
  sha: 'c'.repeat(40),
  content: `${(
    Buffer.from(text)
      .toString('base64')
      .match(/.{1,60}/gu) ?? []
  ).join('\n')}\n`,
});
const ANSWERS: Readonly<Record<string, unknown>> = {
  [`GET /repos/${REPO}/contents/${LONG_FILE}`]: file(longText()),
  [`GET /repos/${REPO}/contents/${TOKEN_FILE}`]: file(`${longText()}\nghp_${'x'.repeat(36)}\n`),
  'GET /user': { id: 4242, login: 'orchard-owner' },
  [`GET /repos/${REPO}/pulls/${String(NUMBER)}`]: {
    number: NUMBER,
    state: 'open',
    title: 'Sort the apples',
    draft: false,
    head: { sha: HEAD, ref: 'apples' },
    base: { ref: 'main', sha: MAIN },
  },
  // Its default branch: one commit, and CI of it failed.
  [`GET /repos/${REPO}`]: { default_branch: 'main' },
  [`GET /repos/${REPO}/commits`]: [
    { sha: MAIN, commit: { message: 'Plant the trees', committer: { date: '2026-12-01T10:00:00Z' } } },
  ],
  [`GET /repos/${REPO}/actions/runs`]: {
    workflow_runs: [
      {
        id: 71,
        name: 'ci',
        head_branch: 'main',
        head_sha: MAIN,
        status: 'completed',
        conclusion: 'failure',
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:05:00Z',
      },
    ],
  },
  [`GET /repos/${REPO}/pulls`]: [],
};

globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!/(?:^|\.)github(?:usercontent)?\.com$/u.test(url.hostname)) return await real(input, init);
    const asked = `${init?.method ?? (input instanceof Request ? input.method : 'GET')} ${url.pathname}`;
    const answer = url.hostname === 'api.github.com' ? ANSWERS[asked] : undefined;
    return Response.json(answer ?? { message: 'Not Found' }, {
      status: answer === undefined ? 404 : 200,
      headers: { 'x-oauth-scopes': GITHUB_TOKEN_SCOPES.join(', ') },
    });
  },
  { preconnect: real.preconnect },
) as typeof fetch;

const spawn = Bun.spawn;
Bun.spawn = ((command: unknown, ...rest: unknown[]) =>
  (spawn as (...args: unknown[]) => unknown)(
    Array.isArray(command) && basename(String(command[0])) === 'gh' ? ['/bin/sh', '-c', 'exit 0'] : command,
    ...rest,
  )) as typeof Bun.spawn;
