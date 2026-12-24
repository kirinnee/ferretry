import { describe, it } from 'bun:test';
import should from 'should';
import { GitHubLatestRelease, type ReleaseFetch } from '../../../src/adapters/update/latest-release';

const release = {
  tag_name: 'v1.3.0',
  html_url: 'https://github.com/kirinnee/ferretry/releases/tag/v1.3.0',
  draft: false,
  prerelease: false,
};

const answering =
  (response: () => Response, seen: string[] = []): ReleaseFetch =>
  input => {
    seen.push(input);
    return Promise.resolve(response());
  };

describe('GitHubLatestRelease', () => {
  it('reads the latest published release from the releases API', async () => {
    const seen: string[] = [];
    const answer = await new GitHubLatestRelease('ferretry', {
      fetcher: answering(() => Response.json(release), seen),
    }).latest();
    should(answer).deepEqual({ kind: 'found', release: { version: '1.3.0', url: release.html_url } });
    should(seen).deepEqual(['https://api.github.com/repos/kirinnee/ferretry/releases/latest']);
  });

  it('reads the newest stable tag from the tags API', async () => {
    const seen: string[] = [];
    const tags = [{ name: 'v1.3.0' }, { name: 'v1.3.1' }, { name: 'v1.4.0-rc.1' }, { name: 'nightly' }];
    const answer = await new GitHubLatestRelease('ferretry', {
      fetcher: answering(() => Response.json(tags), seen),
    }).newestTag();
    should(answer).deepEqual({
      kind: 'found',
      release: { version: '1.3.1', url: 'https://github.com/kirinnee/ferretry/releases/tag/v1.3.1' },
    });
    should(seen).deepEqual(['https://api.github.com/repos/kirinnee/ferretry/tags?per_page=30']);
  });

  it('turns every tag failure into one sentence too', async () => {
    const read = (fetcher: ReleaseFetch) => new GitHubLatestRelease('ferretry', { fetcher, timeoutMs: 50 }).newestTag();
    should(await read(() => Promise.reject(new Error('offline')))).deepEqual({
      kind: 'failed',
      reason: 'could not reach GitHub',
    });
    should(await read(answering(() => new Response('', { status: 500 })))).deepEqual({
      kind: 'failed',
      reason: 'GitHub answered 500',
    });
    should(await read(answering(() => Response.json([{ name: 'nightly' }])))).deepEqual({
      kind: 'failed',
      reason: 'GitHub named no release tag',
    });
  });

  it('turns every failure into one sentence', async () => {
    const read = (fetcher: ReleaseFetch) => new GitHubLatestRelease('ferretry', { fetcher, timeoutMs: 50 }).latest();
    should(await read(() => Promise.reject(new Error('offline')))).deepEqual({
      kind: 'failed',
      reason: 'could not reach GitHub',
    });
    should(await read(answering(() => new Response('', { status: 403 })))).deepEqual({
      kind: 'failed',
      reason: 'GitHub answered 403',
    });
    should(await read(answering(() => new Response('<html>')))).deepEqual({
      kind: 'failed',
      reason: 'GitHub answered something that is not JSON',
    });
    should(await read(answering(() => Response.json({ ...release, draft: true })))).deepEqual({
      kind: 'failed',
      reason: 'GitHub named no published release',
    });
  });
});

describe('GitHubLatestRelease — a test build follows its own pre-releases', () => {
  const entry = (tag: string, prerelease: boolean) => ({
    tag_name: tag,
    html_url: `https://github.com/kirinnee/ferretry/releases/tag/${tag}`,
    draft: false,
    prerelease,
  });
  const list = [entry('v4.296.2', false), entry('v5.0.0-rc.2', true), entry('v5.0.0-rc.1', true)];

  it('reads the release list, not `latest`, so v4 is never offered to an rc', async () => {
    const seen: string[] = [];
    const answer = await new GitHubLatestRelease('ferretry', {
      fetcher: answering(() => Response.json(list), seen),
    }).latest('5.0.0-rc.1');
    should(answer).deepEqual({
      kind: 'found',
      release: { version: '5.0.0-rc.2', url: 'https://github.com/kirinnee/ferretry/releases/tag/v5.0.0-rc.2' },
    });
    should(seen).deepEqual(['https://api.github.com/repos/kirinnee/ferretry/releases?per_page=20']);
  });

  it('keeps reading `latest` when the running version is not given', async () => {
    const seen: string[] = [];
    await new GitHubLatestRelease('ferretry', { fetcher: answering(() => Response.json(release), seen) }).latest();
    should(seen).deepEqual(['https://api.github.com/repos/kirinnee/ferretry/releases/latest']);
  });

  it('says so when the list names nothing of the rc major', async () => {
    const answer = await new GitHubLatestRelease('ferretry', {
      fetcher: answering(() => Response.json([list[0]])),
    }).latest('5.0.0-rc.1');
    should(answer).deepEqual({
      kind: 'failed',
      reason: 'No 5.x release found yet. This looks like a test build.',
    });
  });
});

describe('GitHubLatestRelease — a held stable 5.x finds its own updates', () => {
  const entry = (tag: string, extra: Record<string, unknown> = {}) => ({
    tag_name: tag,
    html_url: `https://github.com/kirinnee/ferretry/releases/tag/${tag}`,
    draft: false,
    prerelease: false,
    ...extra,
  });
  // GitHub's `latest` is 4.297.4 while 5.x is held: the list is the only place 5.0.1 is.
  const held = [
    entry('v5.1.0-rc.1', { prerelease: true }),
    entry('v5.0.2', { draft: true }),
    entry('v5.0.1'),
    entry('v5.0.0'),
    entry('v4.297.4'),
  ];
  const ask = async (list: unknown[], current: string, seen: string[] = []) =>
    await new GitHubLatestRelease('ferretry', { fetcher: answering(() => Response.json(list), seen) }).latest(current);

  it('offers 5.0.1 to 5.0.0, never 4.x, a draft or a pre-release, and reads the list', async () => {
    const seen: string[] = [];
    const answer = await ask(held, '5.0.0', seen);
    should(answer.kind === 'found' && answer.release.version).equal('5.0.1');
    should(seen).deepEqual(['https://api.github.com/repos/kirinnee/ferretry/releases?per_page=20']);
  });

  it('does not offer 4.x when 5.0.1 is the newest of its own major and nothing is newer', async () => {
    const answer = await ask(held, '5.0.1');
    should(answer.kind === 'found' && answer.release.version).equal('5.0.1');
  });

  it('tells of 6.0.0 once its own major has nothing newer, and offers 5.0.1 first while it has', async () => {
    const withSix = [entry('v6.0.0'), ...held];
    const told = await ask(withSix, '5.0.1');
    should(told.kind === 'found' && told.release.version).equal('6.0.0');
    const patch = await ask(withSix, '5.0.0');
    should(patch.kind === 'found' && patch.release.version).equal('5.0.1');
  });

  it('says nothing newer is known, not "up to date", when the list holds none of the running major', async () => {
    const answer = await ask([entry('v4.297.4'), entry('v4.297.3')], '5.0.0');
    should(answer).deepEqual({
      kind: 'failed',
      reason: 'No 5.x release found yet. This looks like a test build.',
    });
  });
});

describe("GitHubLatestRelease — the read has the daemon's size cap", () => {
  it('refuses a declared length and a streamed body over 1 MiB, never parsing them', async () => {
    const declared = await new GitHubLatestRelease('ferretry', {
      fetcher: answering(() => new Response('[]', { headers: { 'content-length': String(2 * 1024 * 1024) } })),
    }).latest('5.0.0');
    should(declared).deepEqual({ kind: 'failed', reason: 'GitHub answer too large' });
    const streamed = await new GitHubLatestRelease('ferretry', {
      fetcher: answering(() => new Response(' '.repeat(1024 * 1024 + 1))),
    }).latest('5.0.0');
    should(streamed).deepEqual({ kind: 'failed', reason: 'GitHub answer too large' });
  });
});
