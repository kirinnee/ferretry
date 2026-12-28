/**
 * A job's log through the GitHub HTTP adapter over a REAL outbound fetch: the only fake is the address. The kernel's fetch
 * port sends `api.github.com` and the signed blob host to one loopback server this file owns (the host asked for travels in
 * a header the server reads), so the token, the redirect, the refusals, the tail cap and the masking are all judged on
 * what actually crossed the socket. The log mask (`log-mask.ts`) is only ever reached through this adapter, so it is
 * covered here too.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ApiError, type FetchPort } from '@ferretry/kernel/contract';
import { FetchGithubHttp } from '../../../daemon/adapters/github-http.ts';
import { breathe } from '../../support/breathe.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const R = '[redacted]';
const API = 'api.github.com';
const BLOB_HOST = 'productionresultssa7.blob.core.windows.net';
const LOGS = `https://${API}/repos/octo/hello/actions/jobs/42/logs`;
const BLOB = `https://${BLOB_HOST}/actions-results/abc?sig=signed`;
const BIG = 8 * 1024 * 1024;

interface Seen {
  readonly host: string;
  readonly path: string;
  readonly headers: Headers;
}

let server: ReturnType<typeof Bun.serve>;
let seen: Seen[] = [];
let answers: Record<string, () => Response | Promise<Response>> = {};
/** Hosts whose request the transport itself fails, and a host whose answer the port replaces by its own response. */
let unreachable: string[] = [];
let replaced: Record<string, () => Response> = {};

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      const host = request.headers.get('x-target-host') ?? '';
      seen.push({ host, path: url.pathname + url.search, headers: request.headers });
      const answer = answers[host];
      return answer === undefined ? new Response('no answer scripted', { status: 500 }) : await answer();
    },
  });
});
afterAll(() => server.stop(true));

const loopback: FetchPort = {
  request: async (url, init) => {
    const target = new URL(url);
    if (unreachable.includes(target.host))
      throw Object.assign(new Error(`connect ECONNREFUSED ${target.host}`), { code: 'ECONNREFUSED' });
    const own = replaced[target.host];
    if (own !== undefined) return own();
    const headers = new Headers(init?.headers);
    headers.set('x-target-host', target.host);
    return await fetch(`http://127.0.0.1:${server.port}${target.pathname}${target.search}`, { ...init, headers });
  },
};
const http = new FetchGithubHttp(loopback, breathe);
/** What `api.github.com` itself answered, as the reader reported it (emptied by `world`). */
const reported: number[] = [];
const world = (next: Record<string, () => Response | Promise<Response>>) => {
  seen = [];
  answers = next;
  unreachable = [];
  replaced = {};
  reported.length = 0;
};
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
const blob = (body: BodyInit | null, status = 200) =>
  world({ [API]: () => redirect(BLOB), [BLOB_HOST]: () => new Response(body, { status }) });
const ask = (maxBytes = 1024 * 1024) =>
  http.logText({ url: LOGS, bearer: TOKEN, maxBytes, onApiStatus: status => reported.push(status) });
const refusal = async (pending: Promise<unknown>): Promise<ApiError> => {
  try {
    await pending;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('expected a refusal');
};
const numbered = (count: number, label = 'line') =>
  Array.from({ length: count }, (_, at) => `${label} ${at}\n`).join('');
/** A body of `megabytes` MiB of `a`, produced as it is read (a real stream, never held whole). */
const stream = (megabytes: number) => {
  const chunk = new Uint8Array(1024 * 1024).fill(0x61);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= megabytes) controller.close();
      else controller.enqueue(chunk);
      sent += 1;
    },
  });
};

describe('a job log', () => {
  test('sends the token to api.github.com only, and reads the redirect without any credential', async () => {
    blob('step one\nstep two\n');
    expect(await ask()).toEqual({
      status: 200,
      log: { text: 'step one\nstep two\n', truncated: false, totalBytes: 18, endMissing: false },
    });
    expect(seen.map(each => each.host)).toEqual([API, BLOB_HOST]);
    expect(seen[0]?.path).toBe('/repos/octo/hello/actions/jobs/42/logs');
    expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.get('accept')).toBe('application/vnd.github+json');
    expect(seen[0]?.headers.get('x-github-api-version')).toBe('2022-11-28');
    expect(seen[1]?.path).toBe('/actions-results/abc?sig=signed');
    expect(seen[1]?.headers.get('authorization')).toBeNull();
    expect(seen[1]?.headers.get('cookie')).toBeNull();
    expect(seen[1]?.headers.get('user-agent')).toBe('ferretry-git-accounts');
  });

  test('also reads a pipelines.actions.githubusercontent.com address', async () => {
    world({
      [API]: () => redirect('https://pipelines.actions.githubusercontent.com/x/y?sig=z'),
      'pipelines.actions.githubusercontent.com': () => new Response('ok\n'),
    });
    expect((await ask()).log?.text).toBe('ok\n');
  });

  test('refuses a redirect to a host that is not allowed, to http:, to a lookalike, a port or credentials', async () => {
    for (const location of [
      'https://evil.example/log',
      `http://${BLOB_HOST}/x`,
      'https://blob.core.windows.net.evil.example/x',
      'https://evilblob.core.windows.net/x',
      `https://user:pass@${BLOB_HOST}/x`,
      `https://${BLOB_HOST}:8443/x`,
      'https://github.com/octo/hello/log',
      '/relative/path',
    ]) {
      world({ [API]: () => redirect(location) });
      const error = await refusal(ask());
      expect(error.status).toBe(502);
      expect(seen).toHaveLength(1);
    }
  });

  test('a redirect that is not a 302 is refused, and no second request is made', async () => {
    for (const status of [301, 307]) {
      world({ [API]: () => redirect(BLOB, status) });
      expect((await refusal(ask())).status).toBe(502);
      expect(seen).toHaveLength(1);
    }
  });

  test('refuses a second redirect', async () => {
    world({ [API]: () => redirect(BLOB), [BLOB_HOST]: () => redirect(`https://${BLOB_HOST}/other`) });
    expect((await refusal(ask())).status).toBe(502);
    expect(seen).toHaveLength(2);
  });

  test('answers GitHub’s own status when there is no redirect or the blob says no, and refuses a log sent in the open', async () => {
    world({ [API]: () => new Response('{}', { status: 404 }) });
    expect(await ask()).toEqual({ status: 404 });
    expect(reported.splice(0)).toEqual([404]);
    world({ [API]: () => redirect(BLOB), [BLOB_HOST]: () => new Response('expired', { status: 403 }) });
    expect(await ask()).toEqual({ status: 403 });
    expect(reported.splice(0)).toEqual([302]);
    world({ [API]: () => new Response('text', { status: 200 }) });
    expect((await refusal(ask())).status).toBe(502);
  });

  test('a transport that fails says only its KIND, on the first request and on the second', async () => {
    world({ [API]: () => redirect(BLOB), [BLOB_HOST]: () => new Response('x') });
    unreachable = [API];
    const first = await refusal(ask());
    expect(first.message).toBe('GitHub could not be reached (ECONNREFUSED)');
    expect(first.message).not.toContain(API);
    unreachable = [BLOB_HOST];
    const second = await refusal(ask());
    expect(second.message).toBe('GitHub could not be reached (ECONNREFUSED)');
    expect(seen).toHaveLength(1);
  });

  test('a body that breaks while it is read says only its KIND', async () => {
    world({ [API]: () => redirect(BLOB) });
    replaced = {
      [BLOB_HOST]: () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(Object.assign(new Error(`reset while reading ${BLOB}`), { code: 'ECONNRESET' }));
            },
          }),
        ),
    };
    const error = await refusal(ask());
    expect(error.message).toBe('GitHub could not be reached (ECONNRESET)');
    expect(error.message).not.toContain('abc');
  });

  test('a log with no body at all is an empty log', async () => {
    world({ [API]: () => redirect(BLOB) });
    replaced = { [BLOB_HOST]: () => ({ status: 200, body: null, headers: new Headers() }) as Response };
    expect(await ask()).toEqual({
      status: 200,
      log: { text: '', truncated: false, totalBytes: 0, endMissing: false },
    });
  });

  test('refuses a request that is not the logs endpoint before anything is sent', async () => {
    world({});
    for (const url of [
      `https://${API}/user`,
      `${LOGS}?x=1`,
      `http://${API}/repos/o/r/actions/jobs/1/logs`,
      'https://evil.example/repos/o/r/actions/jobs/1/logs',
    ])
      await expect(
        http.logText({ url, bearer: TOKEN, maxBytes: 1024, onApiStatus: () => undefined }),
      ).rejects.toBeInstanceOf(TypeError);
    expect(seen).toEqual([]);
  });
});

describe('the tail of a log', () => {
  test('keeps the LAST maxBytes, starting at a whole line, and says it was cut', async () => {
    const whole = numbered(2000);
    blob(whole);
    const log = (await ask(1024)).log;
    expect(log?.truncated).toBe(true);
    expect(log?.totalBytes).toBe(whole.length);
    expect(log?.text.endsWith('line 1999\n')).toBe(true);
    expect(log?.text.length).toBeLessThanOrEqual(1024);
    expect(log?.text.startsWith('line ')).toBe(true);
    expect(whole.endsWith(log?.text ?? 'x')).toBe(true);
  });

  test('a body that arrives in many small chunks gives the same tail', async () => {
    const whole = numbered(500);
    const bytes = new TextEncoder().encode(whole);
    blob(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.subarray(at, at + 7));
          controller.close();
        },
      }),
    );
    const log = (await ask(2048)).log;
    expect(log?.truncated).toBe(true);
    expect(whole.endsWith(log?.text ?? 'x')).toBe(true);
    expect(log?.text.endsWith('line 499\n')).toBe(true);
  });

  test('a chunk bigger than the cap is copied from its end only, and the tail is the log’s real end', async () => {
    const whole = `${'a'.repeat(5000)}\n${numbered(100)}`;
    blob(new Blob([whole]));
    const log = (await ask(2048)).log;
    expect(log?.endMissing).toBe(false);
    expect(whole.endsWith(log?.text ?? 'x')).toBe(true);
    expect(log?.text.endsWith('line 99\n')).toBe(true);
  });

  test('a tail with no line break is one long line: it is kept, not erased', async () => {
    blob('b'.repeat(10_000));
    const log = (await ask(1024)).log;
    expect(log?.truncated).toBe(true);
    expect(log?.text).toBe('b'.repeat(1024));
  });

  test('a long final line is kept whether or not a line break ends it', async () => {
    const line = 'c'.repeat(3000);
    for (const end of ['', '\n', '\r\n']) {
      blob(`${line}${end}`);
      const log = (await ask(1024)).log;
      expect(log?.truncated).toBe(true);
      expect(log?.text.startsWith('ccc')).toBe(true);
      expect(log?.text.replace(/[\r\n]+$/u, '')).toBe('c'.repeat(1024 - end.length));
    }
  });

  test('a cut that lands inside a multi-byte character starts at the next whole line', async () => {
    const whole = `${'é'.repeat(900)}\nlast line\n`;
    blob(whole);
    const log = (await ask(1000)).log;
    expect(log?.truncated).toBe(true);
    expect(log?.text).toBe('last line\n');
  });

  test('a log past the read ceiling says its end was NOT read, and a log of exactly that size does not', async () => {
    blob(stream(65));
    const past = (await ask(4096)).log;
    // The socket hands the body over in chunks of its own size, so how far past the ceiling the last chunk ran is not fixed.
    expect(past).toMatchObject({ truncated: true, endMissing: true });
    expect(past?.totalBytes).toBeGreaterThanOrEqual(64 * 1024 * 1024);
    blob(stream(64));
    expect((await ask(4096)).log).toMatchObject({ truncated: true, endMissing: false, totalBytes: 64 * 1024 * 1024 });
  });
});

describe('a log with the token in it', () => {
  const B64 = Buffer.from(TOKEN).toString('base64');
  const filler = (count: number, label = 'ordinary') => Array.from({ length: count }, (_, at) => `${label} ${at}`);
  const text = async (body: string): Promise<string> => {
    blob(body);
    return (await ask(BIG)).log?.text ?? '';
  };

  test('keeps every ordinary line and replaces only the lines that hold the token, raw or encoded', async () => {
    const lines = filler(10_000, '2026-12-01T10:00:00.0001234Z PASS test');
    lines[5000] = `token is ${TOKEN} here`;
    lines[7000] = `encoded ${B64} here`;
    const out = (await text(`${lines.join('\n')}\n`)).split('\n');
    expect(out).toHaveLength(10_001);
    expect(out.flatMap((line, at) => (line === R ? [at] : []))).toEqual([5000, 7000]);
    expect(out[4999]).toBe(lines[4999]);
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(out.join('\n')).not.toContain(B64);
  });

  test('finds a token folded across lines, raw and base64, and replaces exactly the lines it touches', async () => {
    const lines = filler(100);
    lines[30] = `start ${TOKEN.slice(0, 15)}`;
    lines[31] = TOKEN.slice(15, 30);
    lines[32] = `${TOKEN.slice(30)} end`;
    lines[60] = `b64 ${B64.slice(0, 20)}`;
    lines[61] = `   ${B64.slice(20, 40)}   `;
    lines[62] = `${B64.slice(40)} done`;
    const out = (await text(lines.join('\n'))).split('\n');
    expect(out.flatMap((line, at) => (line === R ? [at] : []))).toEqual([30, 31, 32, 60, 61, 62]);
  });

  test('however much whitespace folds the token, it is still found', async () => {
    const gap = `\n${' \t'.repeat(30_000)}\n\n`;
    const folded = `${TOKEN.slice(0, 12)}${gap}${TOKEN.slice(12, 26)}${gap}${TOKEN.slice(26)}`;
    const out = await text(`before\n${folded}\nafter`);
    expect(out.startsWith('before\n')).toBe(true);
    expect(out.endsWith('\nafter')).toBe(true);
    expect(out).not.toContain(TOKEN.slice(0, 12));
    expect(out).not.toContain(TOKEN.slice(26));
  });

  test('a token on a window edge, whole or folded, in a log of many windows, and a second one nearby, is found', async () => {
    const edge = 64 * 1024;
    for (const shift of [-50, -30, -10, -1, 0, 5]) {
      const before = 'y'.repeat(edge + shift - 1);
      expect(await text(`${before} ${TOKEN} z\nok`)).toBe(`${R}\nok`);
      expect(await text(`${before} ${TOKEN.slice(0, 19)}\n${TOKEN.slice(19)} z\nok`)).toBe(`${R}\n${R}\nok`);
    }
    const lines = filler(9000, 'a line of ordinary text');
    const middle = Math.floor(edge / 24);
    lines[middle] = `x ${TOKEN.slice(0, 7)}`;
    lines[middle + 1] = `${TOKEN.slice(7)} y`;
    lines[middle + 40] = `again ${TOKEN}`;
    lines[8000] = `last ${B64}`;
    const out = (await text(lines.join('\n'))).split('\n');
    expect(out.flatMap((line, at) => (line === R ? [at] : []))).toEqual([middle, middle + 1, middle + 40, 8000]);
  });

  test('a very long line is checked in windows, and the token inside it blanks that line only', async () => {
    const wide = 'x '.repeat(40_000);
    const seam = 'y'.repeat(16 * 1024 - 1024 - 10);
    const body = [`${wide}${TOKEN}${wide}`, 'ordinary', `${seam}${TOKEN}${seam}`, 'after'].join('\n');
    expect(await text(body)).toBe(`${R}\nordinary\n${R}\nafter`);
  });

  test('blank lines and an empty log pass through', async () => {
    expect(await text('')).toBe('');
    expect(await text('a\n\n   \nb')).toBe('a\n\n   \nb');
  });

  test('a log that holds the token on more lines than the checks allow replaces the rest, and lets none through', async () => {
    const lines = Array.from({ length: 300 }, (_, at) => `debug ${at} auth=${TOKEN}`);
    lines.push(...filler(8000, 'ok'));
    const out = (await text(lines.join('\n'))).split('\n');
    expect(out).toHaveLength(lines.length);
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(out.slice(0, 300).every(line => line === R)).toBe(true);
    expect(out.at(-1)).toBe(R);
  });

  test('a long log that runs out of checks in its first window replaces every later window too', async () => {
    const lines = Array.from({ length: 400 }, (_, at) => `debug ${at} auth=${TOKEN}`);
    lines.push(...filler(40_000, 'a line of ordinary text'));
    lines.push(`late ${TOKEN}`);
    const out = (await text(lines.join('\n'))).split('\n');
    expect(out).toHaveLength(lines.length);
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(out.at(-1)).toBe(R);
  });

  test('a bearer too long for the overlap to cover blanks the whole log', async () => {
    const long = `ghu_${'t'.repeat(1100)}`;
    blob('one\ntwo\n\nthree');
    expect(
      (await http.logText({ url: LOGS, bearer: long, maxBytes: BIG, onApiStatus: () => undefined })).log?.text,
    ).toBe(`${R}\n${R}\n\n${R}`);
  });
});
