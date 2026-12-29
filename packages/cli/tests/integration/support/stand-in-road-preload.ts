/**
 * Bun `--preload` for a real daemon on the whole road of a pull request (`stand-in-github.ts`): GitHub is the stand-in server named by
 * `stand-in-github.txt` in the daemon's home, the machine has a `gh` (the stand-in one on its `PATH`), and the board looks at GitHub every
 * half second, not every half minute. Other hosts go through untouched.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GITHUB_TOKEN_SCOPES } from '../../../../plugins/git-accounts/contract/token.ts';

const real = globalThis.fetch;
const github = readFileSync(join(process.env['FY_HOME'] ?? '', 'stand-in-github.txt'), 'utf8').trim();

globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (!/(?:^|\.)github(?:usercontent)?\.com$/u.test(url.hostname)) return await real(input, init);
    const answer = await real(`${github}${url.pathname}${url.search}`, {
      method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
      ...(init?.body === undefined || init.body === null ? {} : { body: init.body }),
      ...(init?.signal === undefined ? {} : { signal: init.signal }),
    });
    return new Response(answer.body, {
      status: answer.status,
      headers: { 'content-type': 'application/json', 'x-oauth-scopes': GITHUB_TOKEN_SCOPES.join(', ') },
    });
  },
  { preconnect: real.preconnect },
) as typeof fetch;

const gh = Bun.which('gh') ?? '';
const LOCATOR = `export const ghLocator = () => async () => ({
  program: ${JSON.stringify(gh)}, path: ${JSON.stringify(process.env['PATH'] ?? '')}, verify: async () => true,
  formatter: async () => { throw new Error('no formatter on this road'); },
});
export const trustedGh = () => async () => true;`;
const FAST: readonly (readonly [string, string])[] = [
  ['POLL_OPEN_MS = 60_000', 'POLL_OPEN_MS = 400'],
  ['POLL_IDLE_MS = 10 * 60_000', 'POLL_IDLE_MS = 400'],
  ['WATCH_TICK_MS = 30_000', 'WATCH_TICK_MS = 500'],
  ['WATCH_FIRST_TICK_MS = 20_000', 'WATCH_FIRST_TICK_MS = 500'],
];
Bun.plugin({
  name: 'stand-in-road',
  setup(build) {
    // A machine with no `gh` in a trusted place would refuse every command: the locator has its own tests.
    build.onLoad({ filter: /git-accounts\/daemon\/lib\/gh-locator\.ts$/u }, () => ({
      contents: LOCATOR,
      loader: 'ts',
    }));
    build.onLoad({ filter: /board\/daemon\/lib\/github\/plan\.ts$/u }, ({ path }) => {
      let contents = readFileSync(path, 'utf8');
      for (const [slow, fast] of FAST) {
        if (!contents.includes(slow)) throw new Error(`the stand-in clock does not find ${slow}`);
        contents = contents.replace(slow, fast);
      }
      return { contents, loader: 'ts' };
    });
  },
});
