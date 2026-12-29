import { lockPrivateFile } from '@ferretry/kernel/host';
import { mkdtemp, open, rename, rm, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { releaseDownloadBase } from '@ferretry/plugin-updates/contract';
import type { CommandOutcome } from '../../lib/update/machine.ts';
import type { UpdateObserver } from '../../lib/update/activity.ts';
import type {
  IStandaloneReleasePort,
  StagedRelease,
  StandaloneRefusal,
  StandalonePendingState,
  StandaloneDaemonState,
} from '../../lib/update/ports.ts';
import {
  checksumFor,
  installerCommand,
  parseReleaseSignature,
  releaseArchiveName,
  signedReleaseMessage,
} from '../../lib/update/release-files.ts';
import type { ReleaseFetch } from './latest-release.ts';
import { StandaloneTransaction, type ReleaseRename } from './standalone-transaction.ts';

export interface StandaloneReleaseOptions {
  readonly clientName: string;
  /** `process.platform` and `process.arch` of this host. */
  readonly platform: string;
  readonly arch: string;
  /** Every binary a release archive carries and a swap replaces: client, daemon, browser worker. */
  readonly binaries: readonly string[];
  /**
   * Binaries the archive carries that belong to a machine only some installs have (the worker `fyw` and its browser program):
   * each is swapped, verified and rolled back exactly like the others, but only where one is ALREADY installed beside `fy`.
   * An update never puts a worker on a machine that did not have one.
   */
  readonly alongside?: readonly string[];
  /** Trusted Ed25519 keys, base64url SPKI DER. Empty refuses every standalone update. */
  readonly keys: readonly string[];
  readonly fetcher?: ReleaseFetch;
  /** Unpacks the archive; `tar` from `PATH` by default. */
  readonly run: (argv: readonly string[]) => Promise<CommandOutcome>;
  readonly timeoutMs?: number;
  /** Waits before files that do not match are downloaded again; the clock by default. */
  readonly pause?: (ms: number) => Promise<void>;
  /** Filesystem rename seam, including journal commits and recovery. */
  readonly rename?: ReleaseRename;
  /** Descriptor sync seam; production syncs both extracted contents and the executable mode. */
  readonly syncFile?: (file: FileHandle) => Promise<void>;
}

const DOWNLOAD_TIMEOUT_MS = 300_000;
/** While a release is being put up an old file can stand beside a new one: all of them are downloaded again after each of these waits. */
const TRY_AGAIN_AFTER_MS = [20_000, 60_000];

const UNMATCHED = 'has a signature that does not match its checksums';

const NEW = '.new';

const b64url = (bytes: ArrayBuffer | Uint8Array): string => Buffer.from(bytes as ArrayBuffer).toString('base64url');

/**
 * A standalone install's update: a GoReleaser archive, verified twice, swapped in by rename.
 *
 * VERIFIED BY SIGNATURE FIRST, CHECKSUM SECOND. The checksum list arrives from the same place as the
 * archive, so on its own it proves only that the download is whole; the signature over it, by a key
 * compiled into this `fy`, is what proves Ferretry published it. With no trusted key there is nothing
 * to prove it with, and the update refuses — naming the installer, which is what a person would run
 * by hand and which verifies checksums only, so that choice stays theirs.
 *
 * NOTHING A RUNNING DAEMON USES CHANGES BEFORE `swap`. Staging unpacks into a temporary directory
 * inside the install directory, so every later rename stays on one filesystem and is atomic.
 */
export class StandaloneRelease implements IStandaloneReleasePort {
  private readonly fetcher: ReleaseFetch;
  private readonly timeoutMs: number;
  private readonly transaction: StandaloneTransaction;
  readonly #locked = new Set<string>();

  constructor(private readonly options: StandaloneReleaseOptions) {
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
    this.transaction = new StandaloneTransaction(options.rename);
  }

  async lock(directory: string): Promise<() => void> {
    const busy = 'Another updater is using this installation. Wait for it to finish, then retry.';
    if (this.#locked.has(directory)) throw new Error(busy);
    const release = lockPrivateFile(directory, '.update.lock', 'standalone update');
    if (release === undefined) throw new Error(busy);
    this.#locked.add(directory);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.#locked.delete(directory);
      release();
    };
  }

  async #underLock<T>(directory: string, action: () => Promise<T>): Promise<T> {
    if (this.#locked.has(directory)) return await action();
    const release = await this.lock(directory);
    try {
      return await action();
    } finally {
      release();
    }
  }

  async recover(directory: string): Promise<boolean> {
    return await this.#underLock(directory, () => this.transaction.recover(directory));
  }

  /** `fy update --check`: reads the journal and nothing else — no lock file, no recovery — so it works on a read-only install. */
  async pending(directory: string): Promise<boolean> {
    return await this.transaction.pending(directory);
  }

  async pendingState(directory: string): Promise<StandalonePendingState | undefined> {
    return await this.transaction.pendingState(directory);
  }

  async completeRecovery(directory: string): Promise<void> {
    await this.#underLock(directory, () => this.transaction.completeRecovery(directory));
  }

  async recoveryDaemon(directory: string): Promise<StandaloneDaemonState | undefined> {
    return await this.transaction.recoveryDaemon(directory);
  }

  async commit(directory: string): Promise<void> {
    await this.#underLock(directory, () => this.transaction.commit(directory));
  }

  async settle(directory: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: string }> {
    return await this.#underLock(directory, () => this.transaction.settle(directory));
  }

  async stage(
    version: string,
    directory: string,
    observer?: UpdateObserver,
  ): Promise<StagedRelease | StandaloneRefusal> {
    return await this.#underLock(directory, () => this.#stage(version, directory, observer));
  }

  async #stage(
    version: string,
    directory: string,
    observer?: UpdateObserver,
  ): Promise<StagedRelease | StandaloneRefusal> {
    if (await this.transaction.recover(directory))
      return { refused: 'The previous binaries are restored; daemon recovery is pending. Run the update again.' };
    const { clientName } = this.options;
    const instead = `update with the installer instead: ${installerCommand(version)}`;
    if (this.options.keys.length === 0) {
      return {
        refused: `this ${clientName} carries no release-signing key, so it cannot verify a standalone update; ${instead}`,
      };
    }
    const archive = releaseArchiveName(clientName, this.options.platform, this.options.arch);
    if (archive === undefined) {
      return { refused: `no release archive is published for ${this.options.platform}/${this.options.arch}` };
    }
    for (let tried = 0; ; tried += 1) {
      const got = await this.#checked(version, archive, instead, observer);
      if (got instanceof Uint8Array) {
        observer?.({ phase: 'unpacking' });
        return await this.#unpack(got, directory);
      }
      const pause = TRY_AGAIN_AFTER_MS[tried];
      if (!got.again || pause === undefined) return { refused: got.refused };
      await (this.options.pause ?? Bun.sleep)(pause);
    }
  }

  /** The archive, downloaded and verified. `again`: the files do not belong together, so ALL of them are worth another download. */
  async #checked(
    version: string,
    archive: string,
    instead: string,
    observer: UpdateObserver | undefined,
  ): Promise<Uint8Array | (StandaloneRefusal & { readonly again: boolean })> {
    const base = releaseDownloadBase(version);
    const downloaded = await this.#download(
      [`${base}/checksums.txt`, `${base}/checksums.txt.sig`, `${base}/${archive}`],
      observer,
    );
    if ('refused' in downloaded) return { ...downloaded, again: false };
    const [checksums, signature, bytes] = downloaded.files as [Uint8Array, Uint8Array, Uint8Array];
    observer?.({ phase: 'verifying' });
    const trusted = await this.#verifySignature(checksums, new TextDecoder().decode(signature));
    if (trusted !== undefined)
      return { refused: `${version} ${trusted}; nothing changed — ${instead}`, again: trusted === UNMATCHED };
    const expected = checksumFor(new TextDecoder().decode(checksums), archive);
    const actual = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    if (expected === undefined || expected !== actual) {
      return {
        refused: `${archive} does not match its signed checksum, also after ${String(TRY_AGAIN_AFTER_MS.length + 1)} downloads. A new version may still be going up: try again in a few minutes. Nothing was changed.`,
        again: true,
      };
    }
    return bytes;
  }

  async swap(staged: StagedRelease, daemon?: StandaloneDaemonState): Promise<void> {
    await this.#underLock(staged.directory, () => this.transaction.swap(staged, daemon));
  }

  async rollback(directory: string): Promise<void> {
    await this.#underLock(directory, () => this.transaction.rollback(directory));
  }

  /** Every binary a release swap may replace: the ones every install has, then the ones only some do. */
  #names(): readonly string[] {
    return [...this.options.binaries, ...(this.options.alongside ?? [])];
  }

  get #alongside(): ReadonlySet<string> {
    return new Set(this.options.alongside ?? []);
  }

  async #download(
    urls: readonly string[],
    observer: UpdateObserver | undefined,
  ): Promise<{ readonly files: readonly Uint8Array[] } | StandaloneRefusal> {
    const files: Uint8Array[] = [];
    observer?.({ phase: 'downloading' });
    for (const url of urls) {
      try {
        const response = await this.fetcher(url, { signal: AbortSignal.timeout(this.timeoutMs) });
        if (!response.ok) return { refused: `${url} answered ${String(response.status)}; nothing changed` };
        files.push(await readBody(response, observer));
      } catch {
        return { refused: `could not download ${url}; nothing changed` };
      }
    }
    return { files };
  }

  /** `undefined` when a trusted key signed these exact checksums; otherwise what is wrong. */
  async #verifySignature(checksums: Uint8Array, text: string): Promise<string | undefined> {
    const signature = parseReleaseSignature(text);
    if (signature === undefined) return 'carries no readable signature';
    for (const key of this.options.keys) {
      const der = Buffer.from(key, 'base64url');
      if (b64url(await crypto.subtle.digest('SHA-256', der)) !== signature.fingerprint) continue;
      const publicKey = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']);
      const valid = await crypto.subtle.verify(
        { name: 'Ed25519' },
        publicKey,
        Buffer.from(signature.signature, 'base64url'),
        signedReleaseMessage(checksums),
      );
      return valid ? undefined : UNMATCHED;
    }
    return 'is signed by a key this fy does not trust';
  }

  async #unpack(bytes: Uint8Array, directory: string): Promise<StagedRelease | StandaloneRefusal> {
    const scratch = await mkdtemp(join(directory, '.update-'));
    try {
      const archive = join(scratch, 'release.tar.gz');
      await Bun.write(archive, bytes);
      const unpacked = await this.options.run(['tar', '-xzf', archive, '-C', scratch]);
      if (unpacked.code !== 0) return { refused: `could not unpack the release: ${unpacked.stderr.trim()}` };
      const names: string[] = [];
      for (const name of this.#names()) {
        const source = join(scratch, name);
        if (this.#alongside.has(name) && !(await exists(join(directory, name)))) continue;
        if (!(await exists(source))) return { refused: `the release archive is missing ${name}; nothing changed` };
        if (!(await stat(source)).isFile())
          return { refused: `the release archive has no regular ${name} binary; nothing changed` };
        names.push(name);
      }
      for (const name of names) {
        const source = join(scratch, name);
        const file = await open(source, 'r+');
        const sync = this.options.syncFile ?? ((handle: FileHandle) => handle.sync());
        try {
          await sync(file);
          await file.chmod(0o755);
          await sync(file);
        } finally {
          await file.close();
        }
      }
      for (const name of names) await rename(join(scratch, name), join(directory, `${name}${NEW}`));
      if (names.length === 0) return { refused: 'the release archive carries none of the expected binaries' };
      return { directory, names };
    } catch (error: unknown) {
      return {
        refused: `could not stage the release durably: ${error instanceof Error ? error.message : String(error)}; nothing changed`,
      };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The body of `response`, reporting bytes against `Content-Length` as they arrive when there is one to report against. */
async function readBody(response: Response, observer: UpdateObserver | undefined): Promise<Uint8Array> {
  const expected = Number(response.headers.get('content-length') ?? 0);
  if (observer === undefined || response.body === null || !(expected > 0)) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const chunks: Uint8Array[] = [];
  let done = 0;
  for await (const chunk of response.body) {
    chunks.push(chunk);
    done += chunk.byteLength;
    observer({ phase: 'downloading', bytes: { done, expected: Math.max(expected, done) } });
  }
  return Buffer.concat(chunks);
}
