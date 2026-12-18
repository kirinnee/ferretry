/**
 * The one door to GitHub's API: `gh api -i`, so a response's status and headers are visible.
 *
 *  - Reads can be CONDITIONAL: the ETag of the last answer is sent as `If-None-Match`, and a `304` is free (it costs no
 *    rate limit) and answers from the cached body.
 *  - Writes are SERIAL and at least `writeSpacingMs` apart, honour `Retry-After`, and back off at least
 *    `secondaryLimitBackoffSeconds` on a secondary rate limit, because GitHub asks for exactly that.
 *  - A page of anything is at most 100; callers page, and none truncates silently.
 */
import type { TrainConfig } from '../lib/config.ts';
import type { Runner } from './runner.ts';

export interface EtagCache {
  get(path: string): { readonly etag: string; readonly body: unknown } | undefined;
  set(path: string, etag: string, body: unknown): void;
}

export interface Sleeper {
  sleep(ms: number): Promise<void>;
  now(): number;
}

export class GhError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GhError';
  }
}

interface Parsed {
  readonly status: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string;
}

/** `gh api -i` output: a status line, headers, a blank line, the body. */
export function parseResponse(text: string): Parsed {
  const split = text.search(/\r?\n\r?\n/u);
  const head = split === -1 ? text : text.slice(0, split);
  const body = split === -1 ? '' : text.slice(split).replace(/^\r?\n\r?\n/u, '');
  const [statusLine = '', ...lines] = head.split(/\r?\n/u);
  const status = Number(/^HTTP\/[\d.]+ (\d{3})/u.exec(statusLine)?.[1] ?? 0);
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { status, headers, body };
}

const isRateLimit = (p: Parsed): boolean =>
  p.status === 429 ||
  (p.status === 403 &&
    (p.headers.has('retry-after') ||
      /rate limit|abuse/iu.test(p.body) ||
      p.headers.get('x-ratelimit-remaining') === '0'));

export class GhApi {
  private lastWrite = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly config: Pick<TrainConfig, 'api' | 'repo'>,
    private readonly runner: Runner,
    private readonly time: Sleeper,
    private readonly etags: EtagCache,
  ) {}

  private async call(method: string, path: string, body: unknown, extra: readonly string[]): Promise<Parsed> {
    const args = ['gh', 'api', '-i', '--method', method, ...extra, path];
    const input = body === undefined ? undefined : JSON.stringify(body);
    const result = await this.runner.run(
      input === undefined ? args : [...args, '--input', '-'],
      input === undefined ? {} : { input },
    );
    const parsed = parseResponse(result.stdout);
    if (parsed.status === 0)
      throw new GhError(0, `gh api ${method} ${path} failed: ${result.stderr.trim() || 'no response'}`);
    return parsed;
  }

  /** A GET. `conditional` sends the stored ETag and answers a 304 from the cache. */
  async get(path: string, options: { readonly conditional?: boolean } = {}): Promise<unknown> {
    const cached = options.conditional === true ? this.etags.get(path) : undefined;
    const parsed = await this.call(
      'GET',
      path,
      undefined,
      cached === undefined ? [] : ['-H', `If-None-Match: ${cached.etag}`],
    );
    if (parsed.status === 304 && cached !== undefined) return cached.body;
    if (parsed.status >= 400)
      throw new GhError(parsed.status, `GET ${path}: ${parsed.status} ${parsed.body.slice(0, 200)}`);
    const value: unknown = parsed.body.trim() === '' ? undefined : JSON.parse(parsed.body);
    const etag = parsed.headers.get('etag');
    if (options.conditional === true && etag !== undefined) this.etags.set(path, etag, value);
    return value;
  }

  /** The text of something that is not JSON (a job log). */
  async getText(path: string): Promise<string> {
    // CI logs contain ANSI colours. Read them as data for ci-report.ts, which strips the escapes before parsing.
    const result = await this.runner.run(['gh', 'api', '--allow-escape-sequences', path]);
    if (result.status !== 0) throw new GhError(result.status, `GET ${path}: ${result.stderr.trim()}`);
    return result.stdout;
  }

  async graphql<T>(query: string, variables: Readonly<Record<string, unknown>> = {}): Promise<T> {
    const parsed = await this.call('POST', 'graphql', { query, variables }, []);
    if (parsed.status >= 400)
      throw new GhError(parsed.status, `graphql: ${parsed.status} ${parsed.body.slice(0, 200)}`);
    const value = JSON.parse(parsed.body) as { data?: T; errors?: { message: string }[] };
    if (value.errors !== undefined && value.errors.length > 0)
      throw new GhError(200, `graphql: ${value.errors.map(e => e.message).join('; ')}`);
    return value.data as T;
  }

  /** A write: serial, spaced, and patient with a rate limit. A 404 on DELETE is "already gone". */
  async write(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const wait = this.lastWrite + this.config.api.writeSpacingMs - this.time.now();
      if (wait > 0) await this.time.sleep(wait);
      const parsed = await this.call(method, path, body, []);
      this.lastWrite = this.time.now();
      if (isRateLimit(parsed) && attempt < 3) {
        const asked = Number(parsed.headers.get('retry-after') ?? 0);
        const backoff = Math.max(asked, this.config.api.secondaryLimitBackoffSeconds);
        await this.time.sleep(backoff * 1000);
        continue;
      }
      if (parsed.status === 404 && method === 'DELETE') return undefined;
      if (parsed.status >= 400)
        throw new GhError(parsed.status, `${method} ${path}: ${parsed.status} ${parsed.body.slice(0, 300)}`);
      return parsed.body.trim() === '' ? undefined : JSON.parse(parsed.body);
    }
  }
}
