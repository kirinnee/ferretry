import { VersionSchema } from '@ferretry/plugin-updates/contract';
import { z } from 'zod';
import type { CommandOutcome } from '../../lib/update/machine.ts';
import { plainLine } from '../../lib/update/progress.ts';
import type { UpdateObserver, UpdatePhase } from '../../lib/update/activity.ts';
import { NixProgressTracker } from '../../lib/update/nix-progress.ts';
import type { IPackageManagerPort, LockedNixTarget, NixBranchFollow, PackageVersion } from '../../lib/update/ports.ts';
import { branchOf, lockedRevision, shortRevision } from '../../lib/update/branch-follow.ts';

/** The experimental features every `nix profile` command needs, named so no host's config decides. */
const NIX = ['nix', '--extra-experimental-features', 'nix-command flakes'] as const;

/** Makes nix describe what it is doing as events instead of a redrawn terminal line. */
const NIX_EVENTS = ['--log-format', 'internal-json', '-v'] as const;

/** Runs a command to the end, handing each line of its output to `onLine` as it appears. */
export type RunCommand = (argv: readonly string[], onLine?: (line: string) => void) => Promise<CommandOutcome>;

/**
 * The package-manager commands a self-update runs, as the user, never with `sudo`.
 *
 * Refresh only while resolving an immutable target. The later installation binds the original
 * install command names only that exact revision. Profile replacements stage it below the old
 * element's precedence, so rollback restores the old executable with one generation change.
 *
 * With an observer, a command's output is read as it happens and reported as what it means: nix is
 * asked for its activity events, brew's last line is the detail. The returned outcome is the same
 * either way, down to a failed nix command's `stderr` being its messages in words rather than events.
 */
export class CommandPackageManagers implements IPackageManagerPort {
  constructor(private readonly run: RunCommand) {}

  /** Make brew see the newest cask: tap it if it is gone, then `brew update`. Auto-update may not have run for a day. */
  async brewRefresh(tap: string, url: string, observer?: UpdateObserver): Promise<CommandOutcome> {
    const tapped = await this.run(['brew', 'tap']);
    if (tapped.code === 0 && !tapped.stdout.split('\n').some(line => line.trim() === tap)) {
      const added = await this.#brew(['brew', 'tap', tap, url], 'refreshing', observer);
      if (added.code !== 0) return added;
    }
    return this.#brew(['brew', 'update'], 'refreshing', observer);
  }

  async brewCaskVersion(cask: string): Promise<PackageVersion> {
    const answer = await this.run(['env', 'HOMEBREW_NO_AUTO_UPDATE=1', 'brew', 'info', '--cask', '--json=v2', cask]);
    try {
      const data = z
        .object({ casks: z.array(z.object({ full_token: z.string(), version: VersionSchema })).length(1) })
        .parse(JSON.parse(answer.stdout));
      const found = data.casks[0];
      if (answer.code === 0 && found?.full_token === cask) return { version: found.version };
    } catch {
      /* A failed or malformed source check always refuses. */
    }
    return { failure: `could not learn the local Homebrew cask version for ${cask}` };
  }

  async nixResolve(flake: string, element?: string): Promise<LockedNixTarget | { readonly failure: string }> {
    try {
      let source = flake;
      let profileTarget: LockedNixTarget['profile'];
      if (element !== undefined) {
        const entry = await this.#profileEntry(element);
        if ('failure' in entry) return entry;
        source = entry.originalUrl;
        profileTarget = { attribute: entry.attrPath, priority: entry.priority };
      }
      // A bare product source or one of our own immutable revision pins can advance.
      // Tags, forks and other sources are explicit pins whose intent this updater cannot change.
      // (A branch of this repository is followed, not pinned: `nixFollowed` takes it before this is asked.)
      const suffix = source.slice(flake.length);
      if (!source.startsWith(flake) || (suffix !== '' && !/^\/[a-f0-9]{40}$/u.test(suffix)))
        return {
          failure:
            'this Nix profile source is explicitly pinned or unsupported; change its source explicitly before updating',
        };
      source = flake;
      const revision = await this.#lockedRevision(source, flake);
      if (typeof revision !== 'string') return revision;
      const reference = `${flake}/${revision}`;
      const version = await this.#versionAt(reference);
      if (typeof version !== 'string') return version;
      return {
        source,
        reference,
        version,
        ...(profileTarget === undefined ? {} : { profile: profileTarget }),
      };
    } catch {
      return { failure: 'could not parse the Nix source or locked revision; refusing to install' };
    }
  }

  async nixFollowed(
    flake: string,
    element: string,
  ): Promise<NixBranchFollow | { readonly failure: string } | undefined> {
    try {
      const entry = await this.#profileEntry(element);
      // A profile that cannot be read follows nothing this updater can judge: the rules it had still apply.
      if ('failure' in entry) return undefined;
      const ref = branchOf(entry.originalUrl, flake);
      if (ref === undefined) return undefined;
      const held = lockedRevision(entry.url, flake);
      if (held === undefined) return { failure: 'could not read the revision this Nix profile element holds' };
      return {
        repository: flake,
        source: entry.originalUrl,
        ref,
        held,
        profile: { attribute: entry.attrPath, priority: entry.priority },
      };
    } catch {
      return undefined;
    }
  }

  async nixBranchHead(follow: NixBranchFollow): Promise<{ readonly revision: string } | { readonly failure: string }> {
    try {
      const revision = await this.#lockedRevision(follow.source, follow.repository);
      return typeof revision === 'string' ? { revision } : revision;
    } catch {
      return { failure: 'could not parse the locked revision of the branch; refusing to update' };
    }
  }

  async nixBranchTarget(
    follow: NixBranchFollow,
    revision: string,
  ): Promise<LockedNixTarget | { readonly failure: string }> {
    const reference = `${follow.repository}/${revision}`;
    const version = await this.#versionAt(reference);
    if (typeof version !== 'string') return version;
    return {
      source: follow.source,
      reference,
      version,
      profile: follow.profile,
      branch: { repository: follow.repository, ref: follow.ref, revision, held: follow.held },
    };
  }

  async nixBranchUpgrade(element: string, target: LockedNixTarget, observer?: UpdateObserver): Promise<CommandOutcome> {
    const branch = target.branch;
    if (branch === undefined || target.profile === undefined)
      return { code: 1, stdout: '', stderr: 'no branch or profile attribute was judged; refusing to update' };
    const failed = (stderr: string): CommandOutcome => ({ code: 1, stdout: '', stderr });
    // One `nix profile upgrade` is ONE new generation that keeps the element's source, attribute and priority by
    // itself, so one `nix profile rollback` puts everything back. `--refresh` makes nix ask the branch again.
    const before = await this.#profileEntry(element).catch(() => undefined);
    if (before === undefined || 'failure' in before) return failed('could not read the Nix profile before updating');
    const upgraded = await this.#nix(['profile', 'upgrade', '--refresh'], element, observer);
    if (upgraded.code !== 0) return upgraded;
    const after = await this.#profileEntry(element).catch(() => undefined);
    const holds = after === undefined || 'failure' in after ? undefined : lockedRevision(after.url, branch.repository);
    const kept =
      after !== undefined &&
      !('failure' in after) &&
      after.originalUrl === target.source &&
      after.attrPath === target.profile.attribute;
    if (holds === branch.revision && kept) return upgraded;
    // Nothing moved: no new generation exists, so there is nothing to roll back.
    if (
      after !== undefined &&
      !('failure' in after) &&
      after.url === before.url &&
      after.originalUrl === before.originalUrl
    )
      return failed(
        `nix profile upgrade left ${element} at ${shortRevision(branch.held)}; ${branch.ref} was not moved to ${shortRevision(branch.revision)}`,
      );
    const rolled = await this.nixProfileRollback();
    const saw = holds === undefined ? 'no readable revision' : shortRevision(holds);
    return failed(
      `nix profile upgrade left ${element} at ${saw}, not the judged ${shortRevision(branch.revision)} of ${branch.ref} (it may have moved meanwhile); ${rolled.code === 0 ? 'the profile was rolled back' : 'rollback failed; run nix profile rollback before retrying'}`,
    );
  }

  brewUpgrade(cask: string, observer?: UpdateObserver): Promise<CommandOutcome> {
    return this.#brew(['env', 'HOMEBREW_NO_AUTO_UPDATE=1', 'brew', 'upgrade', '--cask', cask], 'upgrading', observer);
  }

  async nixProfileUpgrade(
    element: string,
    target: LockedNixTarget | undefined,
    observer?: UpdateObserver,
  ): Promise<CommandOutcome> {
    const profile = target?.profile;
    if (profile === undefined || target === undefined)
      return { code: 1, stdout: '', stderr: 'no profile attribute or priority was judged; refusing to install' };
    // Higher numeric priority means LOWER precedence. Adding the new element leaves the old
    // executable active; removing the old one switches it. One rollback restores old precedence.
    const installed = await this.#nix(
      ['profile', 'install', '--no-update-lock-file', '--priority', String(profile.priority + 1)],
      `${target.reference}#${profile.attribute}`,
      observer,
    );
    if (installed.code !== 0) return installed;
    const removed = await this.run([...NIX, 'profile', 'remove', element]);
    if (removed.code === 0) return removed;
    const rollback = await this.nixProfileRollback();
    return {
      ...removed,
      stderr: `${removed.stderr}\n${rollback.code === 0 ? 'the staged profile generation was rolled back' : 'rollback failed; run nix profile rollback before retrying'}`,
    };
  }

  nixProfileRollback(): Promise<CommandOutcome> {
    return this.run([...NIX, 'profile', 'rollback']);
  }

  nixProfileInstall(flake: string, observer?: UpdateObserver, target?: LockedNixTarget): Promise<CommandOutcome> {
    return this.#nix(
      target === undefined ? ['profile', 'install', '--refresh'] : ['profile', 'install', '--no-update-lock-file'],
      target?.reference ?? flake,
      observer,
    );
  }

  #brew(argv: readonly string[], phase: UpdatePhase, observer: UpdateObserver | undefined): Promise<CommandOutcome> {
    if (observer === undefined) return this.run(argv);
    observer({ phase });
    return this.run(argv, raw => {
      const line = plainLine(raw);
      if (line !== '') observer({ phase, line });
    });
  }

  /** The profile element's own record: its source, its lock and the attribute and priority it was installed with. */
  async #profileEntry(element: string): Promise<ProfileEntry | { readonly failure: string }> {
    const listed = await this.run([...NIX, 'profile', 'list', '--json']);
    if (listed.code !== 0) return { failure: 'could not read the Nix profile source' };
    const entrySchema = z.object({
      originalUrl: z.string(),
      url: z.string().optional(),
      attrPath: z.string().regex(/^[A-Za-z0-9_.-]+$/u),
      priority: z.number().int().min(-2147483648).max(2147483646).default(5),
    });
    const profile = z
      .object({ elements: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]) })
      .parse(JSON.parse(listed.stdout));
    const entry = Array.isArray(profile.elements) ? profile.elements[Number(element)] : profile.elements[element];
    if (entry === undefined) return { failure: 'could not find the Nix profile element' };
    return entrySchema.parse(entry);
  }

  /** `nix flake metadata --refresh` for `source`, read as the immutable revision of THIS repository, or why not. */
  async #lockedRevision(source: string, flake: string): Promise<string | { readonly failure: string }> {
    const metadata = await this.run([...NIX, 'flake', 'metadata', '--refresh', '--json', source]);
    if (metadata.code !== 0) return { failure: 'could not resolve the refreshed Nix revision' };
    const locked = z
      .object({
        locked: z.object({
          type: z.literal('github'),
          owner: z.string(),
          repo: z.string(),
          rev: z.string().regex(/^[a-f0-9]{40}$/u),
        }),
      })
      .parse(JSON.parse(metadata.stdout)).locked;
    if (`github:${locked.owner}/${locked.repo}` !== flake)
      return { failure: 'the refreshed Nix revision belongs to another source' };
    return locked.rev;
  }

  /** The `VERSION` file at one immutable reference, or why it could not be read. */
  async #versionAt(reference: string): Promise<string | { readonly failure: string }> {
    const version = await this.run([
      ...NIX,
      'eval',
      '--raw',
      '--no-registries',
      '--expr',
      `builtins.readFile ((builtins.getFlake "${reference}").outPath + "/VERSION")`,
    ]);
    const parsed = VersionSchema.safeParse(version.stdout.trim());
    if (version.code !== 0 || !parsed.success) return { failure: 'could not learn VERSION at the locked Nix revision' };
    return parsed.data;
  }

  async #nix(verb: readonly string[], target: string, observer: UpdateObserver | undefined): Promise<CommandOutcome> {
    if (observer === undefined) return this.run([...NIX, ...verb, target]);
    const tracker = new NixProgressTracker();
    observer(tracker.activity());
    const outcome = await this.run([...NIX, ...verb, ...NIX_EVENTS, target], line => {
      const activity = tracker.feed(line);
      if (activity !== undefined) observer(activity);
    });
    return { ...outcome, stderr: nixMessages(outcome.stderr) };
  }
}

/** A nix run's stderr said in words: its messages and plain lines, with the activity events taken out. */
function nixMessages(stderr: string): string {
  const reader = new NixProgressTracker();
  for (const line of stderr.split('\n')) reader.feed(line);
  return reader.messages.join('\n');
}

/** What `nix profile list --json` says about one element. */
interface ProfileEntry {
  readonly originalUrl: string;
  readonly url?: string | undefined;
  readonly attrPath: string;
  readonly priority: number;
}
