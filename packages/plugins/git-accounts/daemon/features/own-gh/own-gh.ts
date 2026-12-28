/**
 * THE `gh` FERRETRY BRINGS: GitHub's own release, one pinned version, in a folder of this plugin that is on nobody's search path. It is used
 * where the computer has no `gh` of its own that Ferretry trusts, and fetched without a question once a project is linked to an account.
 *
 * WHY A PROGRAM IN OUR OWN FOLDER MAY HOLD THE TOKEN. A ferret of the same user can write there, so the PLACE proves nothing. What proves the
 * program is its SHA-256, compiled into the daemon and compared with the whole file right before EVERY start (`verify`), never remembered by
 * time or size. What this claims is only that the program is the right one: between the look and the start there is a moment in which a
 * process of the same user could change the file, and such a process can read the token from `gh`'s own environment anyway (the same-user limit of
 * docs/secrets.md).
 *
 * One download at a time. After a failure the next try waits, longer each time, however many ferrets ask; "Try again" on the project's
 * page does not wait.
 */
import { installPinnedProgram, pickRelease, type PinnedProgramOutcome } from '@ferretry/core-ferrets/contract';
import { ApiError, type FencedPath, type KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds, seconds } from '@ferretry/std';
import { GIT_ACCOUNT_CODES, type GhProgram } from '../../../contract/index.ts';
import { GH_PROGRAM, type GhPin, type GhRelease } from '../../lib/gh-release.ts';

/** How long a ferret's `gh` waits for the first download before it is told to come back. */
export const GH_WAIT_MS = 60_000;
/** The pauses after one failure, two, three and every one after. */
export const GH_PAUSES_MS = [60_000, 300_000, 900_000, 3_600_000] as const;
const DO_NOT = 'Do not install gh yourself; use git meanwhile.';
const VERSION_FOLDER = /^\d+\.\d+\.\d+$/u;
const megabytes = (bytes: number): number => Math.round(bytes / 1_000_000);

/** What a run starts: the file, and the look right before the start. */
export interface OwnProgram {
  readonly program: string;
  verify(): Promise<boolean>;
}

export class OwnGh {
  #release: Promise<GhRelease | undefined> | undefined;
  #getting: { readonly done: Promise<void>; received: number; total: number } | undefined;
  #failed: { readonly reason: string; readonly count: number; readonly until: number } | undefined;
  #retry: (() => void) | undefined;

  constructor(
    private readonly kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn' | 'clock' | 'log'>,
    private readonly pin: GhPin = GH_PROGRAM,
    private readonly install: typeof installPinnedProgram = installPinnedProgram,
  ) {}

  /** A linked project may need it: fetched in the background when it is not here and no pause runs. Never throws. */
  async need(): Promise<void> {
    if (this.#paused() || (await this.#here()) !== undefined) return;
    void this.#fetch();
  }

  /** The person's "Try again": no pause. */
  async again(): Promise<void> {
    if ((await this.#here()) === undefined) void this.#fetch();
  }

  /** The program for one run, fetched first when it is not here; the refusal says what is going on, in the words a ferret acts on. */
  async program(): Promise<OwnProgram> {
    let path = await this.#here();
    if (path === undefined && !this.#paused()) {
      await Promise.race([this.#fetch(), this.kernel.clock.sleep(milliseconds(GH_WAIT_MS))]);
      path = await this.#here();
    }
    if (path === undefined) throw refusal(this.words() ?? `gh could not be fetched. ${DO_NOT}`);
    return { program: path, verify: async () => await this.#verified(path) };
  }

  /** What a ferret is told while there is none, or `undefined` when nothing is known to be wrong. */
  words(): string | undefined {
    if (this.#getting !== undefined) {
      const { received, total } = this.#getting;
      return `Ferretry is getting gh by itself (${megabytes(received)} of ${megabytes(total)} MB). Run this again in a minute. ${DO_NOT}`;
    }
    return this.#failed === undefined
      ? undefined
      : `Ferretry gets gh by itself, and that has not worked yet: ${this.#failed.reason} It tries again by itself. ${DO_NOT}`;
  }

  async state(): Promise<GhProgram> {
    if ((await this.#here()) !== undefined) return { state: 'here' };
    if (this.#getting !== undefined)
      return {
        state: 'getting',
        receivedMb: megabytes(this.#getting.received),
        totalMb: Math.max(1, megabytes(this.#getting.total)),
      };
    return this.#failed === undefined ? { state: 'none' } : { state: 'failed', reason: this.#failed.reason };
  }

  stop(): void {
    this.#retry?.();
    this.#retry = undefined;
  }

  #paused(): boolean {
    return this.#getting === undefined && this.#failed !== undefined && this.kernel.clock.nowMs() < this.#failed.until;
  }

  /** The release for this computer; a `uname` that failed is asked again next time. */
  async #picked(): Promise<GhRelease | undefined> {
    this.#release ??= this.kernel.spawn.run('uname', ['-sm'], { sealed: true, timeout: seconds(5) }).then(
      said => {
        const target = said.exitCode === 0 ? pickRelease(said.stdout, this.pin.releases)?.target : undefined;
        return this.pin.releases.find(release => release.target === target);
      },
      () => undefined,
    );
    const release = await this.#release;
    if (release === undefined) this.#release = undefined;
    return release;
  }

  #at(...below: readonly string[]): FencedPath | undefined {
    const at = this.kernel.roots.root('downloads').resolve([this.pin.key, ...below].join('/'));
    return at.ok ? at.value : undefined;
  }

  /** The cheap look: a plain file of our own with the size of the release. It is no proof; `#verified` is. */
  async #here(): Promise<string | undefined> {
    const path = this.#at(this.pin.version, this.pin.member);
    const release = await this.#picked();
    if (path === undefined || release === undefined) return undefined;
    const file = await this.kernel.roots
      .root('downloads')
      .lstat(path)
      .catch(() => undefined);
    const plain = file?.kind === 'file' && file.links === 1 && (file.mode & 0o022) === 0 && (file.mode & 0o100) !== 0;
    return plain && file.size === release.programBytes ? path : undefined;
  }

  /** The whole file against the sum in this program, read in parts. One that differs is thrown away and fetched again. */
  async #verified(path: string): Promise<boolean> {
    const downloads = this.kernel.roots.root('downloads');
    const release = await this.#picked();
    const held = await downloads.openBytes?.(path as FencedPath).catch(() => undefined);
    let sum: string | undefined;
    try {
      sum = await held?.sha256?.();
    } catch {
      sum = undefined;
    } finally {
      await held?.close().catch(() => undefined);
    }
    if (sum !== undefined && sum === release?.programSha256) return true;
    this.kernel.log.warn('git-accounts: the gh Ferretry brought is not the file it put there; it is fetched again');
    await downloads.remove(path as FencedPath).catch(() => undefined);
    void this.again();
    throw refusal(
      `Ferretry's own gh was changed on the disk, so it was not started. Ferretry gets it again: run this again in a minute. ${DO_NOT}`,
    );
  }

  #fetch(): Promise<void> {
    if (this.#getting !== undefined) return this.#getting.done;
    this.stop();
    const run = Promise.withResolvers<void>();
    const getting = { done: run.promise, received: 0, total: 1 };
    this.#getting = getting;
    void this.#picked().then(release => {
      getting.total = release?.bytes ?? 1;
    });
    void this.#install(getting).then(reason => {
      this.#getting = undefined;
      if (reason === undefined) this.#failed = undefined;
      else this.#pause(reason);
      run.resolve();
    });
    return run.promise;
  }

  #pause(reason: string): void {
    const count = (this.#failed?.count ?? 0) + 1;
    const pause = GH_PAUSES_MS[Math.min(count, GH_PAUSES_MS.length) - 1] ?? GH_PAUSES_MS[0];
    this.#failed = { reason, count, until: this.kernel.clock.nowMs() + pause };
    this.kernel.log.warn('git-accounts: gh could not be fetched', { reason });
    this.#retry = this.kernel.clock.after(milliseconds(pause), () => void this.need());
  }

  /** `undefined` when it is in its place, else why not, in one plain sentence. */
  async #install(getting: { received: number }): Promise<string | undefined> {
    if ((await this.#picked()) === undefined)
      return 'there is no gh release for this computer. Homebrew, Nix or the system’s own packages may have one.';
    const done: PinnedProgramOutcome = await this.install(
      this.kernel,
      this.pin,
      {
        accept: async candidate => {
          const said = await this.kernel.spawn.run(candidate, ['--version'], {
            env: { GH_TELEMETRY: 'false' },
            sealed: true,
            timeout: seconds(20),
          });
          return said.exitCode === 0 && said.stdout.startsWith(`gh version ${this.pin.version} `);
        },
        refusal: `gh ${this.pin.version} does not run on this computer.`,
      },
      received => {
        getting.received = received;
      },
    ).catch(() => ({ installed: false, sentence: 'gh could not be installed. Try again.' }) as const);
    if (!done.installed) return done.sentence;
    if ((await this.#here()) === undefined) return 'gh could not be placed in Ferretry’s own folder.';
    await this.#sweep();
    return undefined;
  }

  /** The versions before this one go. A leftover only costs disk. */
  async #sweep(): Promise<void> {
    const downloads = this.kernel.roots.root('downloads');
    const top = this.#at();
    for (const name of top === undefined ? [] : await downloads.list(top).catch(() => [] as readonly string[])) {
      const old = name !== this.pin.version && VERSION_FOLDER.test(name) ? this.#at(name) : undefined;
      if (old !== undefined) await downloads.remove(old).catch(() => undefined);
    }
  }
}

const refusal = (words: string): ApiError => new ApiError(403, words, GIT_ACCOUNT_CODES.invalidRequest);
