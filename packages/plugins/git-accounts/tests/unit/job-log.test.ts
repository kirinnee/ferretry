/**
 * A job's log (P4): the token goes to `api.github.com` and nowhere else. GitHub answers the logs endpoint with ONE redirect
 * to a signed blob address; that address is fetched without the Authorization header or a cookie, only on an allowed
 * `https:` host, never followed again, and only the TAIL of a long log is kept.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError, type FetchPort } from '@ferretry/kernel/contract';
import { FetchGithubHttp } from '../../daemon/adapters/github-http.ts';
import { breathe } from '../support/breathe.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const LOGS = 'https://api.github.com/repos/octo/hello/actions/jobs/42/logs';
const BLOB = 'https://productionresultssa7.blob.core.windows.net/actions-results/abc?sig=signed';

interface Seen {
  readonly url: string;
  readonly headers: Record<string, string>;
}
function world(answers: Record<string, () => Response>) {
  const seen: Seen[] = [];
  reported = [];
  const network: FetchPort = {
    request: async (url, init) => {
      const target = new URL(url).toString();
      seen.push({ url: target, headers: { ...(init?.headers as Record<string, string>) } });
      const answer = answers[new URL(url).host];
      if (answer === undefined) throw new Error(`no answer scripted for ${new URL(url).host}`);
      return answer();
    },
  };
  return { seen, http: new FetchGithubHttp(network, breathe) };
}
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
/** What `api.github.com` itself answered, as the reader reported it (cleared by `world`). */
let reported: number[] = [];
const ask = (http: FetchGithubHttp, maxBytes = 1024 * 1024) =>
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
const lines = (count: number) => Array.from({ length: count }, (_, at) => `line ${at}\n`).join('');

describe('a job log', () => {
  test('sends the token to api.github.com only, and reads the redirect without any credential', async () => {
    const { http, seen } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response('step one\nstep two\n'),
    });
    const answer = await ask(http);
    expect(answer).toEqual({
      status: 200,
      log: { text: 'step one\nstep two\n', truncated: false, totalBytes: 18, endMissing: false },
    });
    expect(seen.map(each => new URL(each.url).host)).toEqual([
      'api.github.com',
      'productionresultssa7.blob.core.windows.net',
    ]);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    const second = seen[1] as Seen;
    expect(Object.keys(second.headers).map(name => name.toLowerCase())).not.toContain('authorization');
    expect(Object.keys(second.headers).map(name => name.toLowerCase())).not.toContain('cookie');
    expect(JSON.stringify(second)).not.toContain(TOKEN);
  });

  test('also reads a pipelines.actions.githubusercontent.com address', async () => {
    const { http } = world({
      'api.github.com': () => redirect('https://pipelines.actions.githubusercontent.com/x/y?sig=z'),
      'pipelines.actions.githubusercontent.com': () => new Response('ok\n'),
    });
    expect((await ask(http)).log?.text).toBe('ok\n');
  });

  test('refuses a redirect to a host that is not allow-listed, to http:, to a lookalike, or with credentials', async () => {
    for (const location of [
      'https://evil.example/log',
      'http://productionresultssa7.blob.core.windows.net/x',
      'https://blob.core.windows.net.evil.example/x',
      'https://evilblob.core.windows.net/x',
      'https://user:pass@productionresultssa7.blob.core.windows.net/x',
      'https://productionresultssa7.blob.core.windows.net:8443/x',
      'https://github.com/octo/hello/log',
      '/relative/path',
    ]) {
      const { http, seen } = world({ 'api.github.com': () => redirect(location) });
      const error = await refusal(ask(http));
      expect(error.status).toBe(502);
      expect(seen).toHaveLength(1);
    }
  });

  test('refuses a second redirect', async () => {
    const { http, seen } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () =>
        redirect('https://productionresultssa7.blob.core.windows.net/other'),
    });
    expect((await refusal(ask(http))).status).toBe(502);
    expect(seen).toHaveLength(2);
  });

  test('reports the API host’s status before the blob host is asked, so a failing or stalled download cannot lose it', async () => {
    let heardBeforeBlob: number[] | undefined;
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => {
        heardBeforeBlob = [...reported];
        throw new Error('the blob host timed out');
      },
    });
    expect((await refusal(ask(http))).status).toBe(502);
    expect(heardBeforeBlob).toEqual([302]);
    expect(reported).toEqual([302]);
    const refused = world({ 'api.github.com': () => new Response('{}', { status: 401 }) });
    await ask(refused.http);
    expect(reported).toEqual([401]);
  });

  test('answers GitHub’s own status when there is no redirect or the blob says no', async () => {
    const gone = world({ 'api.github.com': () => new Response('{}', { status: 404 }) });
    expect(await ask(gone.http)).toEqual({ status: 404 });
    expect(reported).toEqual([404]);
    const expired = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response('expired', { status: 403 }),
    });
    expect(await ask(expired.http)).toEqual({ status: 403 });
    expect(reported).toEqual([302]);
    const direct = world({ 'api.github.com': () => new Response('text', { status: 200 }) });
    expect((await refusal(ask(direct.http))).status).toBe(502);
  });

  test('keeps the LAST maxBytes, starting at a whole line, and says it was cut', async () => {
    const whole = lines(2000);
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(whole),
    });
    const answer = await ask(http, 1024);
    const log = answer.log;
    expect(log?.truncated).toBe(true);
    expect(log?.totalBytes).toBe(whole.length);
    expect(log?.text.endsWith('line 1999\n')).toBe(true);
    expect(log?.text.length).toBeLessThanOrEqual(1024);
    expect(log?.text.startsWith('line ')).toBe(true);
    expect(whole.endsWith(log?.text ?? 'x')).toBe(true);
  });

  test('a streamed body in many small chunks gives the same tail', async () => {
    const whole = lines(500);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(whole);
        for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.subarray(at, at + 7));
        controller.close();
      },
    });
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(body),
    });
    const log = (await ask(http, 2048)).log;
    expect(log?.truncated).toBe(true);
    expect(whole.endsWith(log?.text ?? 'x')).toBe(true);
    expect(log?.text.endsWith('line 499\n')).toBe(true);
  });

  test('masks the token if the log ever holds it, and refuses a request that is not the logs endpoint', async () => {
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(`leak ${TOKEN} end\n`),
    });
    const text = (await ask(http)).log?.text ?? '';
    expect(text).not.toContain(TOKEN);
    expect(text).toContain('[redacted]');
    for (const url of [
      'https://api.github.com/user',
      'https://api.github.com/repos/o/r/actions/jobs/1/logs?x=1',
      'http://api.github.com/repos/o/r/actions/jobs/1/logs',
      'https://evil.example/repos/o/r/actions/jobs/1/logs',
    ])
      await expect(
        http.logText({ url, bearer: TOKEN, maxBytes: 1024, onApiStatus: () => undefined }),
      ).rejects.toBeInstanceOf(TypeError);
  });

  test('keeps every ordinary line of a long timestamped log and masks only the lines that hold the token', async () => {
    const stamped = Array.from(
      { length: 10_000 },
      (_, at) => `2026-12-01T10:00:00.${String(at % 1000).padStart(3, '0')}1234Z PASS test ${at}`,
    );
    stamped[5000] = `2026-12-01T10:00:00.0000000Z token is ${TOKEN} here`;
    stamped[7000] = `2026-12-01T10:00:00.0000000Z encoded ${Buffer.from(TOKEN).toString('base64')} here`;
    const body = `${stamped.join('\n')}\n`;
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(body),
    });
    const text = (await ask(http, 8 * 1024 * 1024)).log?.text ?? '';
    const out = text.split('\n');
    expect(out).toHaveLength(10_001);
    expect(out[0]).toBe(stamped[0]);
    expect(out[4999]).toBe(stamped[4999]);
    expect(out[9999]).toBe(stamped[9999]);
    expect(out[5000]).toBe('[redacted]');
    expect(out[7000]).toBe('[redacted]');
    expect(out.filter(line => line === '[redacted]')).toHaveLength(2);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(Buffer.from(TOKEN).toString('base64'));
  });

  test('a very long line is checked in windows: the token inside it (on a window seam too) blanks that line only', async () => {
    const filler = 'x '.repeat(40_000);
    const seam = 'y'.repeat(16 * 1024 - 1024 - 10);
    const body = [`${filler}${TOKEN}${filler}`, 'ordinary', `${seam}${TOKEN}${seam}`, 'after'].join('\n');
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(body),
    });
    const text = (await ask(http, 8 * 1024 * 1024)).log?.text ?? '';
    expect(text).toBe('[redacted]\nordinary\n[redacted]\nafter');
  });

  test('a chunk bigger than the cap is copied from its end only, and the tail is the log’s real end', async () => {
    const whole = 'a'.repeat(5000) + '\n' + lines(100);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(whole));
        controller.close();
      },
    });
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(body),
    });
    const log = (await ask(http, 2048)).log;
    expect(log?.endMissing).toBe(false);
    expect(whole.endsWith(log?.text ?? 'x')).toBe(true);
    expect(log?.text.endsWith('line 99\n')).toBe(true);
  });

  test('a tail with no line break is one long line: it is kept, not erased', async () => {
    const whole = 'b'.repeat(10_000);
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(whole),
    });
    const log = (await ask(http, 1024)).log;
    expect(log?.truncated).toBe(true);
    expect(log?.text).toBe('b'.repeat(1024));
  });

  test('a long final line is kept whether or not a line break ends it', async () => {
    const line = 'c'.repeat(3000);
    for (const end of ['', '\n', '\r\n']) {
      const { http } = world({
        'api.github.com': () => redirect(BLOB),
        'productionresultssa7.blob.core.windows.net': () => new Response(`${line}${end}`),
      });
      const log = (await ask(http, 1024)).log;
      expect(log?.truncated).toBe(true);
      expect(log?.text.startsWith('ccc')).toBe(true);
      expect(log?.text.replace(/[\r\n]+$/u, '')).toBe('c'.repeat(1024 - end.length));
    }
  });

  test('a token folded across lines in the tail is masked through the adapter too', async () => {
    const body = `ok\nsplit ${TOKEN.slice(0, 10)}\n${TOKEN.slice(10)} end\nfine\n`;
    const { http } = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(body),
    });
    expect((await ask(http)).log?.text).toBe('ok\n[redacted]\n[redacted]\nfine\n');
  });

  test('a log past the read ceiling says its end was NOT read, and a log of exactly that size does not', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    const stream = (megabytes: number) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let each = 0; each < megabytes; each += 1) controller.enqueue(chunk);
          controller.close();
        },
      });
    const over = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(stream(65)),
    });
    const past = (await ask(over.http, 4096)).log;
    expect(past).toMatchObject({ truncated: true, endMissing: true, totalBytes: 64 * 1024 * 1024 });
    const exact = world({
      'api.github.com': () => redirect(BLOB),
      'productionresultssa7.blob.core.windows.net': () => new Response(stream(64)),
    });
    expect((await ask(exact.http, 4096)).log).toMatchObject({ truncated: true, endMissing: false });
  });
});
