/**
 * The only network this plugin uses: the kernel's fetch port to `github.com` and `api.github.com`, bounded, never
 * following a redirect, and never logging. A request can carry a token or a device code, so a failure is a short code
 * for its KIND (a timeout, a DNS name error), never the address, the message or the body.
 */
import { type EchoMask, echoMask, maskText } from '@ferretry/core-vault/contract';
import type { FetchPort } from '@ferretry/kernel/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { GIT_ACCOUNT_CODES, type GitApiHeaders } from '../../contract/index.ts';
import type {
  GithubFileRequest,
  GithubFileResponse,
  GithubHttp,
  GithubLogRequest,
  GithubLogResponse,
  GithubRequest,
  GithubResponse,
} from '../lib/github-http.ts';
import { FILE_MASK_LIMITS, maskAnswer } from './file-mask.ts';
import { maskLog } from './log-mask.ts';

const TIMEOUT_MS = 15_000;
/** A page of pull requests or check runs can be a few hundred kilobytes; the device flow's answers are tiny. */
const MAX_BYTES = 4 * 1024 * 1024;
const USER_AGENT = 'ferretry-git-accounts';
const REDACTED = '[redacted]';

/**
 * The only places a request may go: the two device-flow endpoints, and `api.github.com` (REST and `/graphql`). The device
 * flow's addresses never take a query; an API address may (pagination), made of plain characters only.
 */
const ALLOWED = [
  { host: 'github.com', path: /^\/login\/(device\/code|oauth\/access_token)$/u, query: false },
  { host: 'api.github.com', path: /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/u, query: true },
] as const;
/** A log is read to its end only up to this much, however long GitHub keeps going. */
const MAX_LOG_READ_BYTES = 64 * 1024 * 1024;
const LOG_TIMEOUT_MS = 60_000;
/** A picture of 5 MB on a slow line; an answer in JSON is far smaller. */
const FILE_TIMEOUT_MS = 30_000;
/** The logs endpoint, and where the redirect it answers may lead (whole-label suffixes, mirrored by `GIT_JOB_LOG_HOSTS`). */
const LOG_PATH = /^\/repos\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/actions\/jobs\/[0-9]{1,20}\/logs$/u;
const LOG_HOST_SUFFIXES = ['.actions.githubusercontent.com', '.blob.core.windows.net'] as const;
/** One file of a repository at one full commit: the only place raw bytes are read from. */
const FILE_PATH = /^\/repos\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/contents(?:\/[A-Za-z0-9._~!'()*%-]+)+$/u;
const FILE_QUERY = /^\?ref=[0-9a-f]{40,64}$/u;
/** `PUT /repos/{owner}/{repo}/pulls/{n}/merge`: the only PUT this adapter sends. */
const MERGE_PATH = /^\/repos\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/pulls\/[1-9][0-9]{0,9}\/merge$/u;
const SAFE_QUERY = /^\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,1024}$/u;

function transportReason(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'TIMEOUT';
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,63}$/u.test(code) ? code : 'UNKNOWN';
}

/** A body whole, or `undefined` once it is longer than `most`: the reading stops there. */
async function boundedBytes(response: Response, most: number): Promise<Uint8Array | undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole;
}

async function boundedText(response: Response): Promise<string> {
  const whole = await boundedBytes(response, MAX_BYTES);
  if (whole === undefined)
    throw new ApiError(502, 'GitHub answered with too much data', GIT_ACCOUNT_CODES.providerUnreachable);
  return new TextDecoder().decode(whole);
}

/** The few response headers the seam hands on; each is metadata about the call, none can carry a token. */
function headersOf(response: Response, around: EchoMask | undefined): GitApiHeaders {
  const pick = (name: string): string | undefined => {
    const value = response.headers.get(name);
    if (value === null || value.length > 2048) return undefined;
    return around === undefined ? value : maskText(value, around);
  };
  const etag = pick('etag');
  const link = pick('link');
  const remaining = pick('x-ratelimit-remaining');
  const reset = pick('x-ratelimit-reset');
  const retryAfter = pick('retry-after');
  const scopes = pick('x-oauth-scopes');
  return {
    ...(etag === undefined ? {} : { etag }),
    ...(link === undefined ? {} : { link }),
    ...(remaining === undefined ? {} : { rateLimitRemaining: remaining }),
    ...(reset === undefined ? {} : { rateLimitReset: reset }),
    ...(retryAfter === undefined ? {} : { retryAfter }),
    ...(scopes === undefined ? {} : { oauthScopes: scopes }),
  };
}

/** The one place a job log may be fetched from: https, a plain port, no credentials in the address, an allowed host. */
function logTarget(location: string | null): URL | undefined {
  if (location === null || !URL.canParse(location)) return undefined;
  const url = new URL(location);
  const plain = url.username === '' && url.password === '' && (url.port === '' || url.port === '443');
  const host = url.hostname.toLowerCase();
  const allowed = LOG_HOST_SUFFIXES.some(suffix => host.length > suffix.length && host.endsWith(suffix));
  return url.protocol === 'https:' && plain && allowed ? url : undefined;
}

/**
 * Reads a body, keeping the last `keep` bytes in ONE buffer of that size (a chunk longer than `keep` is only copied from
 * its end), and reads to the end unless more than `ceiling` bytes come first: then it stops and says the end was not read.
 */
async function tailOf(
  response: Response,
  keep: number,
  ceiling: number,
): Promise<{ bytes: Uint8Array; read: number; cut: boolean; endMissing: boolean }> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { bytes: new Uint8Array(0), read: 0, cut: false, endMissing: false };
  const ring = new Uint8Array(keep);
  let read = 0;
  let endMissing = false;
  for (;;) {
    if (read >= ceiling) {
      // Exactly the ceiling is fine when the body ends there; anything more is a log whose end was never read.
      const probe = await reader.read();
      if (!probe.done) {
        endMissing = true;
        await reader.cancel();
      }
      break;
    }
    const { done, value } = await reader.read();
    if (done) break;
    const take = value.byteLength > keep ? value.subarray(value.byteLength - keep) : value;
    const position = (read + value.byteLength - take.byteLength) % keep;
    const first = Math.min(take.byteLength, keep - position);
    ring.set(take.subarray(0, first), position);
    ring.set(take.subarray(first), 0);
    read += value.byteLength;
  }
  if (read <= keep) return { bytes: ring.slice(0, read), read, cut: false, endMissing };
  const start = read % keep;
  const bytes = new Uint8Array(keep);
  bytes.set(ring.subarray(start), 0);
  bytes.set(ring.subarray(0, start), keep - start);
  return { bytes, read, cut: true, endMissing };
}

export class FetchGithubHttp implements GithubHttp {
  /** `breathe` gives the daemon its turn while a long file is checked: it comes from the kernel's clock. */
  constructor(
    private readonly network: FetchPort,
    private readonly breathe: () => Promise<void>,
  ) {}

  async logText(request: GithubLogRequest): Promise<GithubLogResponse> {
    const url = new URL(request.url);
    if (url.protocol !== 'https:' || url.host !== 'api.github.com' || url.search !== '' || !LOG_PATH.test(url.pathname))
      throw new TypeError('git-accounts: a log request outside the GitHub allow-list');
    const unreachable = (error: unknown): ApiError =>
      new ApiError(
        502,
        `GitHub could not be reached (${transportReason(error)})`,
        GIT_ACCOUNT_CODES.providerUnreachable,
      );
    let first: Response;
    try {
      first = await this.network.request(url, {
        method: 'GET',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${request.bearer}`,
          'user-agent': USER_AGENT,
          'x-github-api-version': '2022-11-28',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw unreachable(error);
    }
    // The sign-in's verdict is known now: it is reported before the blob host is asked for anything.
    request.onApiStatus(first.status);
    // The answer to a request that carried a token is never read as text: only its status and its `Location` matter.
    await first.body?.cancel();
    if (first.status < 300 || first.status >= 400) {
      if (first.status >= 200 && first.status < 300)
        throw new ApiError(502, 'GitHub did not answer with a log address', GIT_ACCOUNT_CODES.providerRefused);
      return { status: first.status };
    }
    const target = first.status === 302 ? logTarget(first.headers.get('location')) : undefined;
    if (target === undefined)
      throw new ApiError(
        502,
        'GitHub pointed the log somewhere it is not read from',
        GIT_ACCOUNT_CODES.providerRefused,
      );
    // The second request: no token, no cookie, nothing of the first. The signed address is the whole credential.
    let second: Response;
    try {
      second = await this.network.request(target, {
        method: 'GET',
        headers: { accept: '*/*', 'user-agent': USER_AGENT },
        redirect: 'manual',
        signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
      });
    } catch (error) {
      throw unreachable(error);
    }
    if (second.status >= 300 && second.status < 400) {
      await second.body?.cancel();
      throw new ApiError(
        502,
        'the log address sent the reader on again, which is refused',
        GIT_ACCOUNT_CODES.providerRefused,
      );
    }
    if (second.status !== 200) {
      await second.body?.cancel();
      return { status: second.status };
    }
    let tail: Awaited<ReturnType<typeof tailOf>>;
    try {
      tail = await tailOf(second, request.maxBytes, MAX_LOG_READ_BYTES);
    } catch (error) {
      throw unreachable(error);
    }
    let text = new TextDecoder().decode(tail.bytes);
    // A cut front starts mid-line (and maybe mid-character): begin at the next whole line. When that would leave nothing
    // (no line break, or the only one ends the tail) the tail is one long line: it is kept (without the broken first
    // character), never erased.
    if (tail.cut) {
      const newline = text.indexOf('\n');
      text = newline < 0 || newline === text.length - 1 ? text.replace(/^\uFFFD+/u, '') : text.slice(newline + 1);
    }
    const around = echoMask([request.bearer, `Bearer ${request.bearer}`], REDACTED);
    return {
      status: 200,
      log: { text: maskLog(text, around), truncated: tail.cut, totalBytes: tail.read, endMissing: tail.endMissing },
    };
  }

  async fileBytes(request: GithubFileRequest): Promise<GithubFileResponse> {
    const url = new URL(request.url);
    // The address must come out of the parser as it went in: a `..` it resolved away would name another file, or another door.
    if (
      url.href !== request.url ||
      url.origin !== 'https://api.github.com' ||
      !FILE_PATH.test(url.pathname) ||
      !FILE_QUERY.test(url.search)
    )
      throw new TypeError('git-accounts: a file request outside the GitHub allow-list');
    const unreachable = (error: unknown): ApiError =>
      new ApiError(
        502,
        `GitHub could not be reached (${transportReason(error)})`,
        GIT_ACCOUNT_CODES.providerUnreachable,
      );
    let response: Response;
    try {
      response = await this.network.request(url, {
        method: 'GET',
        headers: {
          accept: 'application/vnd.github.raw+json',
          authorization: `Bearer ${request.bearer}`,
          'user-agent': USER_AGENT,
          'x-github-api-version': '2022-11-28',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
      });
    } catch (error) {
      throw unreachable(error);
    }
    request.onApiStatus(response.status);
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: response.status };
    }
    let bytes: Uint8Array | undefined;
    try {
      bytes = await boundedBytes(response, request.maxBytes);
    } catch (error) {
      throw unreachable(error);
    }
    if (bytes === undefined) return { status: 200 };
    // Bytes are no JSON the check above could read; a file that holds what was sent, as it was sent, is refused whole.
    if (Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(request.bearer))
      throw new ApiError(
        502,
        'GitHub answered with something that is not passed on',
        GIT_ACCOUNT_CODES.providerRefused,
      );
    return { status: 200, bytes };
  }

  async request(request: GithubRequest): Promise<GithubResponse> {
    const url = new URL(request.url);
    const rule = ALLOWED.find(
      each => url.protocol === 'https:' && url.host === each.host && each.path.test(url.pathname),
    );
    const plainPath = !url.pathname.includes('..') && !url.pathname.includes('//');
    const queryOk = url.search === '' || (rule?.query === true && SAFE_QUERY.test(url.search));
    if (rule === undefined || !plainPath || !queryOk)
      throw new TypeError('git-accounts: a request outside the GitHub allow-list');
    // The one PUT: a pull request's merge. A PUT anywhere else would write what no seam method names.
    if (request.method === 'PUT' && (url.search !== '' || !MERGE_PATH.test(url.pathname)))
      throw new TypeError('git-accounts: a PUT outside the pull request merge');
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': USER_AGENT,
      'x-github-api-version': '2022-11-28',
    };
    if (request.bearer !== undefined) headers.authorization = `Bearer ${request.bearer}`;
    if (request.ifNoneMatch !== undefined) headers['if-none-match'] = request.ifNoneMatch;
    let body: string | undefined;
    if (request.form !== undefined) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(request.form).toString();
    } else if (request.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(request.json);
    }
    let response: Response;
    try {
      response = await this.network.request(url, {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new ApiError(
        502,
        `GitHub could not be reached (${transportReason(error)})`,
        GIT_ACCOUNT_CODES.providerUnreachable,
      );
    }
    // The verdict on the sign-in is known from the headers alone: it is reported before the body is read.
    request.onApiStatus?.(response.status);
    const text = await boundedText(response);
    // A request that carried a token gets its answer sanitized the way the Vault sanitizes a minted exchange: only JSON
    // is kept, every string (keys too) is decoded and checked, and a string that holds the bearer in any form it can be
    // read in is replaced WHOLE. A reply the check cannot finish is refused, never passed on unchecked.
    const around =
      request.bearer === undefined ? undefined : echoMask([request.bearer, `Bearer ${request.bearer}`], REDACTED);
    let parsed: unknown;
    if (text.trim() !== '') {
      try {
        parsed =
          around === undefined
            ? JSON.parse(text)
            : await maskAnswer(text, around, { ...FILE_MASK_LIMITS, breathe: this.breathe });
      } catch (error) {
        if (error instanceof SyntaxError) parsed = null;
        else
          throw new ApiError(
            502,
            'GitHub answered with something too complex to check, so it was not passed on',
            GIT_ACCOUNT_CODES.providerRefused,
          );
      }
    }
    return { status: response.status, body: parsed, headers: headersOf(response, around) };
  }
}
