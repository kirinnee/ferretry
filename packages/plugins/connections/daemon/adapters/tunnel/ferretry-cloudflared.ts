import {
  installPinnedProgram,
  pickRelease,
  type PinnedProgram,
  type PinnedRelease,
} from '@ferretry/core-ferrets/contract';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { z } from 'zod';
import type { TunnelProgramInstalled, TunnelProgramRelease } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';
import { CLOUDFLARED_CHANGED } from '../../lib/tunnel/connector.ts';
import { CLOUDFLARED_PROGRAM, type CloudflaredRelease } from '../../lib/tunnel/program-release.ts';

/** What Ferretry remembers of the copy it installed: which folder is ours, and what the file in it must look like. */
/** The document this class keeps (named by `scripts/validate/store-schemas.ts`). */
export const InstalledProgramSchema = z.strictObject({
  version: z.string().regex(/^\d{4}\.\d{1,2}\.\d{1,3}$/u),
  programBytes: z.number().int().positive(),
});
type Installed = z.infer<typeof InstalledProgramSchema>;

/** Where Ferretry's own copy stands. `changed`: the note says it is ours, but the file is not the one that was put there. */
export type FerretryCopy =
  | { readonly kind: 'none' }
  | { readonly kind: 'here'; readonly path: string; readonly version: string }
  | { readonly kind: 'changed'; readonly reason: string };

type Pinned = Omit<PinnedProgram, 'releases'> & { readonly releases: readonly CloudflaredRelease[] };

const NOT_THIS_COMPUTER = 'Ferretry has no cloudflared release for this computer.';
const NOT_PLACED = 'cloudflared could not be placed in Ferretry’s own folder. Try again.';

/**
 * FERRETRY'S OWN COPY OF `cloudflared`: installed by a person's press, in a folder of this plugin that is on nobody's search path, used
 * only when the person named none and has none of their own.
 *
 * The full SHA-256 is judged when the copy is put there. Before each start only the CHEAP look runs (a plain file, no link, alone in a
 * folder chain nobody else can write, not writable by others, exactly as many bytes as the release): hashing 40 MB at every restart of a
 * connector buys little, because whoever can change this file as this user can change Ferretry itself.
 *
 * Only what the note says Ferretry installed is ever replaced or removed. A version folder a running tunnel may still be started from
 * stays until the next start of the daemon or the next install.
 */
export class FerretryCloudflared {
  #installing: Promise<TunnelProgramInstalled> | undefined;
  #inUse: () => boolean = () => false;

  constructor(
    private readonly kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn' | 'state' | 'clock'>,
    private readonly pinned: Pinned = CLOUDFLARED_PROGRAM,
    private readonly place: typeof installPinnedProgram = installPinnedProgram,
  ) {}

  /** Told once the tunnel starts: whether a connector runs, or may be started again, from the copy that is there. */
  usedBy(inUse: () => boolean): void {
    this.#inUse = inUse;
  }

  /** The release for this computer, or `undefined` where there is none. */
  async release(): Promise<TunnelProgramRelease | undefined> {
    const release = await this.#picked();
    return release === undefined
      ? undefined
      : { version: this.pinned.version, url: release.url, sizeMb: Math.round(release.bytes / 1_000_000) };
  }

  /** Read by looking, each time. */
  async copy(): Promise<FerretryCopy> {
    const note = await this.#note();
    if (note === undefined) return { kind: 'none' };
    const path = this.#at(note.version, this.pinned.member);
    const folder = this.#at(note.version);
    if (path === undefined || folder === undefined) return { kind: 'none' };
    const downloads = this.kernel.roots.root('downloads');
    const file = await downloads.lstat(path).catch(() => undefined);
    if (file === undefined) return { kind: 'none' };
    const chain = await downloads.checkPrivateChain(folder).catch(() => undefined);
    const sound =
      chain?.ok === true &&
      file.kind === 'file' &&
      file.links === 1 &&
      file.size === note.programBytes &&
      (file.mode & 0o022) === 0 &&
      (file.mode & 0o100) !== 0;
    return sound ? { kind: 'here', path, version: note.version } : { kind: 'changed', reason: CLOUDFLARED_CHANGED };
  }

  /** One install at a time; a second press while it runs is the same one. */
  async install(): Promise<TunnelProgramInstalled> {
    this.#installing ??= this.#install().finally(() => {
      this.#installing = undefined;
    });
    return await this.#installing;
  }

  /** Removes the version folders the note does not name, when no connector can be using one. Never throws. */
  async sweep(): Promise<void> {
    if (this.#inUse()) return;
    try {
      const note = await this.#note();
      const top = this.#at();
      if (note === undefined || top === undefined) return;
      const downloads = this.kernel.roots.root('downloads');
      if ((await downloads.lstat(top))?.kind !== 'directory') return;
      for (const name of await downloads.list(top)) {
        const old = this.#at(name);
        if (old === undefined || name === note.version || !InstalledProgramSchema.shape.version.safeParse(name).success)
          continue;
        if ((await downloads.lstat(old))?.kind === 'directory') await downloads.remove(old);
      }
    } catch {
      // A leftover only costs disk; the next install looks again.
    }
  }

  async #install(): Promise<TunnelProgramInstalled> {
    const release = await this.#picked();
    if (release === undefined) return { installed: false, sentence: NOT_THIS_COMPUTER };
    const { version } = this.pinned;
    await this.#clearLink(version);
    const done = await this.place(this.kernel, this.pinned, {
      accept: async candidate => await this.#printsPinned(candidate),
      refusal: `cloudflared ${version} does not run on this computer.`,
    });
    if (!done.installed) return done;
    const written = await this.kernel.state
      .write(manifest.data.state[2], InstalledProgramSchema.parse({ version, programBytes: release.programBytes }))
      .then(
        () => true,
        () => false,
      );
    if (!written || (await this.copy()).kind !== 'here') return { installed: false, sentence: NOT_PLACED };
    await this.sweep();
    return { installed: true };
  }

  /** A link (or anything but a file) at the program's own name is never published over, so it goes first: itself, never what it points at. */
  async #clearLink(version: string): Promise<void> {
    const path = this.#at(version, this.pinned.member);
    if (path === undefined) return;
    const downloads = this.kernel.roots.root('downloads');
    const there = await downloads.lstat(path).catch(() => undefined);
    // What cannot be removed is refused by the publish itself, in its own words.
    if (there !== undefined && there.kind !== 'file') await downloads.remove(path).catch(() => undefined);
  }

  /** The candidate's own answer, with nothing of the daemon's environment: no token, no proxy, no `TUNNEL_*` variable. */
  async #printsPinned(candidate: string): Promise<boolean> {
    const answer = await this.kernel.spawn.run(candidate, ['--version'], { sealed: true, timeout: seconds(10) });
    return answer.exitCode === 0 && answer.stdout.startsWith(`cloudflared version ${this.pinned.version} `);
  }

  async #picked(): Promise<CloudflaredRelease | undefined> {
    const machine = await this.kernel.spawn
      .run('uname', ['-sm'], { sealed: true, timeout: seconds(5) })
      .catch(() => undefined);
    if (machine?.exitCode !== 0) return undefined;
    const picked: PinnedRelease | undefined = pickRelease(machine.stdout, this.pinned.releases);
    return this.pinned.releases.find(release => release.target === picked?.target);
  }

  async #note(): Promise<Installed | undefined> {
    const found = await this.kernel.state.read(manifest.data.state[2]);
    const note = found.ok ? InstalledProgramSchema.safeParse(found.value) : undefined;
    return note?.success === true ? note.data : undefined;
  }

  #at(...below: readonly string[]): FencedPath | undefined {
    const at = this.kernel.roots.root('downloads').resolve([this.pinned.key, ...below].join('/'));
    return at.ok ? at.value : undefined;
  }
}
