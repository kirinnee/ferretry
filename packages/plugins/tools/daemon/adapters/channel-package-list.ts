import { brotliDecompress } from 'node:zlib';
import { promisify } from 'node:util';
import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { CHANNEL_HOST, CHANNEL_RELEASE_HOST } from '../../contract/index.ts';
import type { PackageListSource } from '../lib/package-search.ts';

const decompress = promisify(brotliDecompress);

const CHANNEL = 'nixos-unstable';
/** The pin is 40 characters; the list is 10.6 MB packed, so it gets longer. */
const PIN_TIMEOUT_MS = 10_000;
const LIST_TIMEOUT_MS = 120_000;
/** A list bigger than this unpacked is not nixpkgs's (it is about 100 MB today). */
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024;
const MAX_PACKED_BYTES = 64 * 1024 * 1024;

/**
 * Resolve the channel once, then read `git-revision` and `packages.json.br` from that SAME immutable release. Redirects are
 * manual even outside the scoped fetch; only the official release host and a versioned release directory are accepted.
 */
export class ChannelPackageList implements PackageListSource {
  #release: URL | undefined;

  constructor(
    private readonly fetch: FetchPort,
    private readonly clock: Clock,
    private readonly channel: string = CHANNEL,
  ) {}

  async #resolve(): Promise<URL> {
    const aborter = new AbortController();
    const cancel = this.clock.after(milliseconds(PIN_TIMEOUT_MS), () => aborter.abort());
    try {
      const response = await this.fetch.request(`https://${CHANNEL_HOST}/${this.channel}/git-revision`, {
        cache: 'no-store',
        redirect: 'manual',
        signal: aborter.signal,
      });
      // Never buffer a redirect body, or follow an arbitrary second redirect.
      void response.body?.cancel().catch(() => undefined);
      const location = response.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(response.status) || location === null)
        throw new Error('the channel did not name an immutable release');
      const target = new URL(location);
      if (
        target.origin !== `https://${CHANNEL_RELEASE_HOST}` ||
        target.username !== '' ||
        target.password !== '' ||
        target.search !== '' ||
        target.hash !== '' ||
        !/^\/nixos\/(?:unstable|\d{2}\.\d{2})\/nixos-\d{2}\.\d{2}(?:pre\d+)?(?:\.\d+)?\.[0-9a-f]{7,40}\/git-revision$/u.test(
          target.pathname,
        )
      )
        throw new Error('the channel did not name an official immutable release');
      return new URL('./', target);
    } finally {
      aborter.abort();
      cancel();
    }
  }

  async #get(
    url: URL,
    timeoutMs: number,
    maxBytes: number,
    maxDecodedBytes = maxBytes,
  ): Promise<{ readonly bytes: Uint8Array; readonly decodedBrotli: boolean }> {
    const aborter = new AbortController();
    const cancel = this.clock.after(milliseconds(timeoutMs), () => aborter.abort());
    try {
      const response = await this.fetch.request(url, {
        cache: 'no-store',
        redirect: 'manual',
        signal: aborter.signal,
      });
      if (!response.ok) throw new Error(`the channel answered ${String(response.status)}`);
      if (response.body === null) throw new Error('the channel’s file has no body');
      // Fetch has already decoded HTTP Content-Encoding, even though its headers still name it. The live channel serves
      // packages.json.br with Content-Encoding: br; its visible stream must use the UNPACKED cap and must not be decoded twice.
      const decodedBrotli = response.headers.get('content-encoding')?.toLowerCase() === 'br';
      const limit = decodedBrotli ? maxDecodedBytes : maxBytes;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > limit) throw new Error('the channel’s file is larger than expected');
          chunks.push(value);
        }
        return { bytes: Buffer.concat(chunks, total), decodedBrotli };
      } finally {
        void reader.cancel().catch(() => undefined);
      }
    } finally {
      aborter.abort();
      cancel();
    }
  }

  async pin(): Promise<string> {
    this.#release = undefined;
    const release = await this.#resolve();
    const { bytes } = await this.#get(new URL('git-revision', release), PIN_TIMEOUT_MS, 1024);
    const text = new TextDecoder().decode(bytes).trim();
    if (!/^[0-9a-f]{40}$/u.test(text)) throw new Error('the channel’s revision is not a git revision');
    this.#release = release;
    return text;
  }

  async list(): Promise<unknown> {
    if (this.#release === undefined) throw new Error('read the channel revision before its package list');
    const { bytes, decodedBrotli } = await this.#get(
      new URL('packages.json.br', this.#release),
      LIST_TIMEOUT_MS,
      MAX_PACKED_BYTES,
      MAX_UNPACKED_BYTES,
    );
    const unpacked = decodedBrotli ? bytes : await decompress(bytes, { maxOutputLength: MAX_UNPACKED_BYTES });
    return JSON.parse(new TextDecoder().decode(unpacked)) as unknown;
  }
}
