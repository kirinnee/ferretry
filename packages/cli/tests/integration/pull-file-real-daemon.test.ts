import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { LONG_FILE, longText, NUMBER, REPO, TOKEN_FILE } from './support/merge-names.ts';
import { connectedProject, LEAD } from './support/merge-world.ts';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * A LONG MARKDOWN FILE OF A PULL REQUEST REACHES THE APP, on a real daemon: the account's own call to GitHub, the check that takes its token
 * out of the answer, and the route the page reads. Only GitHub itself is a stand-in.
 */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
let project = '';
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [LEAD],
    {},
    { preload: join(import.meta.dir, 'support/stand-in-github-preload.ts'), workOn: true },
  );
  project = await connectedProject(daemon);
});
afterAll(async () => await daemon?.dispose());

const read = async (path: string): Promise<unknown> => {
  const route = `/v1/pulls/${project}/${REPO.replace('/', '~')}/${String(NUMBER)}/content`;
  const answer = await daemon.call('GET', `${route}?side=head&path=${encodeURIComponent(path)}`);
  return JSON.parse(answer.text);
};

describe('a Markdown file of a pull request', () => {
  it('of 180,000 characters comes whole', async () => {
    expect(longText().length).toBeGreaterThan(150_000);
    expect(await read(LONG_FILE)).toEqual({ kind: 'text', text: longText(), sha: 'c'.repeat(40) });
  });

  it('that holds the token of the account does not come at all', async () => {
    expect(await read(TOKEN_FILE)).toEqual({ kind: 'unreadable' });
  });
});
