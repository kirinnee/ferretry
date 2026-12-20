import { brotliDecompress } from 'node:zlib';
import { promisify } from 'node:util';
import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { CHANNEL_HOST } from '../../contract/index.ts';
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
 * The Nix channel's own files: `git-revision` (the pin) and `packages.json.br` (the list). Two reads, both from one host, the only
 * network the search uses. Every failure throws; the search turns it into "offline" and falls back on the copy it keeps.
 */
export class ChannelPackageList implements PackageListSource {
  constructor(
    private readonly fetch: FetchPort,
    private readonly clock: Clock,
    private readonly channel: string = CHANNEL,
  ) {}

  async #get(file: string, timeoutMs: number, maxBytes: number): Promise<Uint8Array> {
    const aborter = new AbortController();
    const cancel = this.clock.after(milliseconds(timeoutMs), () => aborter.abort());
    try {
      const response = await this.fetch.request(`https://${CHANNEL_HOST}/${this.channel}/${file}`, {
        cache: 'no-store',
        signal: aborter.signal,
      });
      if (!response.ok) throw new Error(`the channel answered ${String(response.status)}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) throw new Error('the channel’s file is larger than expected');
      return bytes;
    } finally {
      cancel();
    }
  }

  async pin(): Promise<string> {
    const text = new TextDecoder().decode(await this.#get('git-revision', PIN_TIMEOUT_MS, 1024)).trim();
    if (!/^[0-9a-f]{40}$/u.test(text)) throw new Error('the channel’s revision is not a git revision');
    return text;
  }

  async list(): Promise<unknown> {
    const packed = await this.#get('packages.json.br', LIST_TIMEOUT_MS, MAX_PACKED_BYTES);
    const unpacked = await decompress(packed, { maxOutputLength: MAX_UNPACKED_BYTES });
    return JSON.parse(new TextDecoder().decode(unpacked)) as unknown;
  }
}
