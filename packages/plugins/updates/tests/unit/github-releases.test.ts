import { describe, it } from 'bun:test';
import type { FetchPort } from '@ferretry/kernel/contract';
import should from 'should';
import { GitHubLatestRelease } from '../../daemon/adapters/github-releases.ts';

const RELEASE = {
  tag_name: 'v4.29.0',
  html_url: 'https://github.com/kirinnee/ferretry/releases/tag/v4.29.0',
  draft: false,
  prerelease: false,
  published_at: '2026-10-18T08:00:00Z',
};

/** A fetch port that answers once and records how it was asked. */
function answering(respond: () => Response | Promise<Response>) {
  const calls: { input: string; init: RequestInit | undefined }[] = [];
  const port: FetchPort = {
    request: async (input, init) => {
      calls.push({ input: String(input), init });
      return await respond();
    },
  };
  return { calls, port };
}

const source = (port: FetchPort, current = '4.28.0') =>
  new GitHubLatestRelease(port, { userAgent: `fyd/${current}`, timeoutMs: 1_000, current });

const entry = (tag: string, extra: Record<string, unknown> = {}) => ({
  ...RELEASE,
  tag_name: tag,
  html_url: `https://github.com/kirinnee/ferretry/releases/tag/${tag}`,
  ...extra,
});
const LIST_URL = 'https://api.github.com/repos/kirinnee/ferretry/releases?per_page=20';
const MIB = 1024 * 1024;

describe('the GitHub stable release read', () => {
  it('asks the release list uncached, with a user agent, and reads the newest release of this major', async () => {
    const { calls, port } = answering(() => Response.json([RELEASE]));
    should(await source(port).latest()).deepEqual({
      kind: 'ok',
      release: { version: '4.29.0', url: RELEASE.html_url, publishedAt: '2026-10-18T08:00:00.000Z' },
    });
    should(calls[0]?.input).equal(LIST_URL);
    should(calls[0]?.init).containDeep({ cache: 'no-store', headers: { 'user-agent': 'fyd/4.28.0' } });
  });

  it('finds 5.0.1 for 5.0.0 while GitHub latest is 4.297.4, and never offers 4.x, a draft or a pre-release', async () => {
    const held = [
      entry('v5.1.0-rc.1', { prerelease: true }),
      entry('v5.0.2', { draft: true }),
      entry('v5.0.1'),
      entry('v5.0.0'),
      entry('v4.297.4'),
    ];
    const { port } = answering(() => Response.json(held));
    const answer = await source(port, '5.0.0').latest();
    should(answer.kind === 'ok' && answer.release.version).equal('5.0.1');
    const only4 = answering(() => Response.json([entry('v4.297.4')]));
    should(await source(only4.port, '5.0.0').latest()).deepEqual({
      kind: 'failed',
      reason: 'No 5.x release found yet. This looks like a test build.',
    });
  });

  it('does not offer a later major: 6.0.0 is not this major', async () => {
    const { port } = answering(() => Response.json([entry('v6.0.0'), entry('v5.0.0')]));
    const answer = await source(port, '5.0.0').latest();
    should(answer.kind === 'ok' && answer.release.version).equal('5.0.0');
  });

  it('turns every failure into one sentence, never a throw', async () => {
    const failing = answering(() => {
      throw new TypeError('network down');
    });
    should(await source(failing.port).latest()).deepEqual({ kind: 'failed', reason: 'could not reach GitHub' });
    const refused = answering(() => new Response('rate limited', { status: 403 }));
    should(await source(refused.port).latest()).deepEqual({ kind: 'failed', reason: 'GitHub answered 403' });
    const garbled = answering(() => new Response('<html>', { status: 200 }));
    should(await source(garbled.port).latest()).deepEqual({
      kind: 'failed',
      reason: 'GitHub did not name a published release',
    });
    const draft = answering(() => Response.json([{ ...RELEASE, draft: true }]));
    should((await source(draft.port).latest()).kind).equal('failed');
  });

  it('reads a list bigger than the old single-release cap', async () => {
    const padded = [entry('v4.29.0', { assets: Array.from({ length: 40 }, () => ({ pad: 'x'.repeat(2000) })) })];
    const { port } = answering(() => Response.json(padded));
    should((await source(port).latest()).kind).equal('ok');
  });

  it('refuses an answer over 1 MiB without parsing it, and stops reading after the cap', async () => {
    let pulls = 0;
    let cancelled = false;
    const chunk = new Uint8Array(MIB / 4).fill(0x20);
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulls += 1;
        if (pulls > 160) return c.close();
        c.enqueue(chunk.slice());
      },
      cancel() {
        cancelled = true;
      },
    });
    const { port } = answering(() => new Response(endless, { status: 200 }));
    should(await source(port).latest()).deepEqual({ kind: 'failed', reason: 'GitHub answer too large' });
    should(cancelled).equal(true);
    should(pulls).be.belowOrEqual(6);
  });

  it('refuses a declared content-length over 1 MiB before reading the body', async () => {
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulls += 1;
        c.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { port } = answering(
      () => new Response(body, { status: 200, headers: { 'content-length': String(10 * MIB) } }),
    );
    should(await source(port).latest()).deepEqual({ kind: 'failed', reason: 'GitHub answer too large' });
    should(cancelled).equal(true);
    should(pulls).be.belowOrEqual(1);
  });

  it('turns a body that breaks mid-read into a failure, never a throw', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('[{"tag_'));
        c.error(new Error('reset'));
      },
    });
    const { port } = answering(() => new Response(body, { status: 200 }));
    should(await source(port).latest()).deepEqual({ kind: 'failed', reason: 'could not read the GitHub answer' });
  });
});

describe('the preview channel read', () => {
  const list = [
    { ...RELEASE, tag_name: 'v4.296.2' },
    {
      ...RELEASE,
      tag_name: 'v5.0.0-rc.2',
      prerelease: true,
      html_url: 'https://github.com/kirinnee/ferretry/releases/tag/v5.0.0-rc.2',
    },
  ];
  const preview = (port: FetchPort) =>
    new GitHubLatestRelease(port, {
      userAgent: 'fyd/5.0.0-rc.1',
      timeoutMs: 1_000,
      channel: 'preview',
      current: '5.0.0-rc.1',
    });

  it('asks the release list, not `latest`, and finds the newest rc', async () => {
    const { calls, port } = answering(() => Response.json(list));
    const answer = await preview(port).latest();
    should(answer.kind === 'ok' && answer.release.version).equal('5.0.0-rc.2');
    should(calls[0]?.input).equal('https://api.github.com/repos/kirinnee/ferretry/releases?per_page=20');
  });

  it('reads a list bigger than the single-release cap', async () => {
    const padded = list.map(item => ({
      ...item,
      assets: Array.from({ length: 40 }, (_, i) => ({ name: `asset-${i}`, pad: 'x'.repeat(400) })),
    }));
    const { port } = answering(() => Response.json(padded));
    should((await preview(port).latest()).kind).equal('ok');
  });

  it('says "no 5.x release found yet" when the list holds releases, none of this major', async () => {
    const { port } = answering(() => Response.json([list[0]]));
    should(await preview(port).latest()).deepEqual({
      kind: 'failed',
      reason: 'No 5.x release found yet. This looks like a test build.',
    });
  });

  it('keeps the old words for garbage, an empty list and drafts only', async () => {
    for (const body of [[], [{ nonsense: true }], [{ ...list[0], draft: true }], 'nope'])
      should(await preview(answering(() => Response.json(body)).port).latest()).deepEqual({
        kind: 'failed',
        reason: 'GitHub did not name a published release',
      });
  });
});

describe('a list with nothing of the running major', () => {
  const NONE_OF_5 = 'No 5.x release found yet. This looks like a test build.';

  it('is a failed check with a true reason, so the check time and the last good answer stay', async () => {
    const in4and6 = [entry('v6.1.0'), entry('v4.297.4'), entry('v4.297.3')];
    const { port } = answering(() => Response.json(in4and6));
    should(await source(port, '5.0.0').latest()).deepEqual({ kind: 'failed', reason: NONE_OF_5 });
  });

  it("keeps today's sentence for garbage, an empty list and drafts only", async () => {
    const sentence = { kind: 'failed', reason: 'GitHub did not name a published release' };
    for (const body of [[], [{ nonsense: true }], [entry('v5.0.0', { draft: true })], 'nope'])
      should(await source(answering(() => Response.json(body)).port, '5.0.0').latest()).deepEqual(sentence);
  });

  it('does not trust the pre-release flag alone: a v5.1.0-rc.1 marked stable never beats 5.0.1, nor does a tag without v', async () => {
    const listed = [entry('v5.1.0-rc.1', { prerelease: false }), entry('5.9.0'), entry('v5.0.1'), entry('v5.0.0')];
    const answer = await source(answering(() => Response.json(listed)).port, '5.0.0').latest();
    should(answer.kind === 'ok' && answer.release.version).equal('5.0.1');
  });
});
