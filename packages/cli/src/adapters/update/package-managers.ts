import { VersionSchema } from '@ferretry/plugin-updates/contract';
import { z } from 'zod';
import type { CommandOutcome } from '../../lib/update/machine.ts';
import { plainLine } from '../../lib/update/progress.ts';
import type { UpdateObserver, UpdatePhase } from '../../lib/update/activity.ts';
import { NixProgressTracker } from '../../lib/update/nix-progress.ts';
import type {
  IPackageManagerPort,
  LockedNixTarget,
  NixBranchFollow,
  NixBranchMove,
  NixGeneration,
  PackageVersion,
} from '../../lib/update/ports.ts';
import {
  branchSource,
  lockedRevision,
  repositoryUrl,
  revisionReference,
  shortRevision,
} from '../../lib/update/branch-follow.ts';
import { lastLine } from '../../lib/update/profile-switch.ts';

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
  constructor(
    private readonly run: RunCommand,
    private readonly options: { readonly homeDirectory?: string } = {},
  ) {}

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
      // The profile link is found once and given to every profile call that follows: list, upgrade and rollback.
      const link = await this.#profileLink();
      const entry = await this.#profileEntry(element, link);
      // An element that cannot be read cannot be judged either way: that is a refusal, never a fall through.
      if ('failure' in entry) return { failure: `${entry.failure}; refusing to update` };
      const branch = branchSource(entry.originalUrl, flake);
      if (branch === undefined) return undefined;
      if (link === undefined)
        return {
          failure:
            'could not find the Nix profile link (~/.nix-profile), so a branch install cannot be updated and undone safely; refusing to update',
        };
      const held = lockedRevision(entry.url, branch);
      if (held === undefined) return { failure: 'could not read the revision this Nix profile element holds' };
      return {
        kind: branch.kind,
        base: branch.base,
        source: entry.originalUrl,
        ref: branch.ref,
        held,
        profile: { attribute: entry.attrPath, priority: entry.priority },
      };
    } catch {
      return { failure: 'could not parse the Nix profile; refusing to update' };
    }
  }

  async nixBranchHead(follow: NixBranchFollow): Promise<{ readonly revision: string } | { readonly failure: string }> {
    // `git ls-remote --heads` names only real branches, asks no API (so no rate limit) and gives the 40-hex commit.
    const answer = await this.run([
      'env',
      'GIT_TERMINAL_PROMPT=0',
      'git',
      'ls-remote',
      '--heads',
      repositoryUrl(follow),
      `refs/heads/${follow.ref}`,
    ]);
    if (answer.code !== 0)
      return {
        failure: `could not ask GitHub for the newest commit of ${follow.ref} (git ls-remote failed: ${lastLine(answer.stderr) ?? `exit ${String(answer.code)}`})`,
      };
    const line = answer.stdout
      .split('\n')
      .map(text => text.trim().split(/\s+/u))
      .find(([, name]) => name === `refs/heads/${follow.ref}`);
    const revision = line?.[0];
    if (revision === undefined || !/^[a-f0-9]{40}$/u.test(revision))
      return {
        failure:
          'this Nix profile source is explicitly pinned or unsupported (its name is not a branch of the repository); change its source explicitly before updating',
      };
    return { revision };
  }

  async nixBranchBuild(
    follow: NixBranchFollow,
    revision: string,
    observer?: UpdateObserver,
  ): Promise<{ readonly outPath: string } | { readonly failure: string }> {
    const reference = `${revisionReference(follow, revision)}#${follow.profile.attribute}`;
    const built = await this.#nix(['build', '--no-link', '--print-out-paths'], reference, observer);
    const outPath = built.stdout
      .split('\n')
      .map(line => line.trim())
      .find(line => line.startsWith('/nix/store/'));
    if (built.code !== 0 || outPath === undefined)
      return {
        failure: `could not build ${follow.ref} ${shortRevision(revision)}: ${lastLine(built.stderr) ?? `exit ${String(built.code)}`}; nothing was changed`,
      };
    return { outPath };
  }

  async nixBranchCommitTime(follow: NixBranchFollow, revision: string): Promise<number | undefined> {
    try {
      const metadata = await this.run([...NIX, 'flake', 'metadata', '--json', revisionReference(follow, revision)]);
      if (metadata.code !== 0) return undefined;
      return z
        .object({ locked: z.object({ lastModified: z.number().int().nonnegative() }) })
        .parse(JSON.parse(metadata.stdout)).locked.lastModified;
    } catch {
      return undefined;
    }
  }

  async nixBranchUpgrade(element: string, target: LockedNixTarget, observer?: UpdateObserver): Promise<NixBranchMove> {
    const branch = target.branch;
    const profile = target.profile;
    const failed = (stderr: string): NixBranchMove => ({ code: 1, stdout: '', stderr });
    if (branch === undefined || profile === undefined)
      return failed('no branch or profile attribute was judged; refusing to update');
    const judged = (entry: ProfileEntry): boolean =>
      entry.originalUrl === target.source &&
      entry.attrPath === profile.attribute &&
      entry.priority === profile.priority;
    const link = await this.#profileLink();
    if (link === undefined) return failed('could not find the Nix profile link (~/.nix-profile); nothing was changed');
    const readEntry = async (): Promise<ProfileEntry | undefined> => {
      const read = await this.#profileEntry(element, link).catch(() => undefined);
      return read === undefined || 'failure' in read ? undefined : read;
    };
    // Right before the move: the entry must still be exactly the one that was judged.
    const before = await readEntry();
    if (before === undefined || !judged(before) || lockedRevision(before.url, branch) !== branch.held)
      return failed(
        'the Nix profile element is not the one that was judged any more (its source, attribute, priority or revision changed, or it cannot be read); nothing was changed. Run the update again',
      );
    const first = await this.#generation(link);
    if (first === undefined)
      return failed(
        'could not read the number of the current Nix profile generation, so the update could not be undone; nothing was changed',
      );
    // One `nix profile upgrade` is ONE new generation and keeps the element's source, attribute and priority by itself.
    const upgraded = await this.#nix(['profile', 'upgrade', '--profile', link, '--refresh'], element, observer);
    // The new generation is whatever number stands there NOW: Nix numbers after the highest that exists, so it is not
    // `first + 1` after a way back (8 back to 7, then the next move makes 9).
    const second = await this.#generation(link);
    if (upgraded.code !== 0) {
      const said =
        second === first
          ? 'nothing was changed'
          : `the profile is at generation ${shown(second)} (it was ${String(first)}) and was not rolled back`;
      return { ...upgraded, stderr: `${upgraded.stderr}\n${said}` };
    }
    const after = await readEntry();
    const holds = after !== undefined && judged(after) && lockedRevision(after.url, branch) === branch.revision;
    if (holds && second !== undefined && second > first)
      return { ...upgraded, generation: { before: first, after: second } };
    if (second === first)
      return failed(
        `nix profile upgrade did not move ${element}: it still holds ${shortRevision(lockedRevision(after?.url, branch) ?? branch.held)}, not ${shortRevision(branch.revision)} of ${branch.ref}; nothing was changed`,
      );
    const saw =
      after === undefined ? 'an entry that cannot be read' : shortRevision(lockedRevision(after.url, branch) ?? '?');
    const wrong = `nix profile upgrade left ${element} at ${saw}, not the judged ${shortRevision(branch.revision)} of ${branch.ref} (the branch may have moved meanwhile)`;
    if (second === undefined || second < first)
      return failed(
        `${wrong}; the profile is at generation ${shown(second)} (it was ${String(first)}), which cannot be told to be the one this update made, so it was NOT rolled back: read nix profile history`,
      );
    const back = await this.nixBranchRollback({ before: first, after: second });
    return failed(
      back.code === 0
        ? `${wrong}; the profile was put back to generation ${String(first)}`
        : `${wrong}; it could NOT be put back (${lastLine(back.stderr) ?? `exit ${String(back.code)}`}): run nix profile rollback --to ${String(first)} yourself`,
    );
  }

  async nixBranchRollback(generation: NixGeneration): Promise<CommandOutcome> {
    const link = await this.#profileLink();
    const present = link === undefined ? undefined : await this.#generation(link);
    if (present !== generation.after)
      return {
        code: 1,
        stdout: '',
        stderr: `the profile is at generation ${shown(present)}, not ${String(generation.after)}, which is the one this update made; it was not rolled back`,
      };
    return this.run([...NIX, 'profile', 'rollback', '--profile', link ?? '', '--to', String(generation.before)]);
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
  async #profileEntry(element: string, link?: string): Promise<ProfileEntry | { readonly failure: string }> {
    const listed = await this.run([
      ...NIX,
      'profile',
      'list',
      '--json',
      ...(link === undefined ? [] : ['--profile', link]),
    ]);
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

  #link: Promise<string | undefined> | undefined;

  /**
   * The profile link this user's `~/.nix-profile` points at (`…/profiles/profile`), found ONCE. Every profile call of a
   * branch update names it with `--profile`, so list, upgrade and rollback cannot act on different profiles.
   */
  #profileLink(): Promise<string | undefined> {
    this.#link ??= this.#findProfileLink();
    return this.#link;
  }

  async #findProfileLink(): Promise<string | undefined> {
    const home = this.options.homeDirectory?.replace(/\/+$/u, '');
    if (home === undefined) return undefined;
    const read = await this.run(['readlink', `${home}/.nix-profile`]);
    const target = read.stdout.trim();
    if (read.code !== 0 || target === '') return undefined;
    const link = target.startsWith('/') ? target : `${home}/${target}`;
    // It is the profile link when it points at a numbered generation.
    return (await this.#generation(link)) === undefined ? undefined : link;
  }

  /** The number of the generation a profile link points at (`profile-<n>-link`); `undefined` when it cannot be read. */
  async #generation(link: string): Promise<number | undefined> {
    const read = await this.run(['readlink', link]);
    const number = /(?:^|\/)profile-(\d+)-link$/u.exec(read.stdout.trim())?.[1];
    return read.code === 0 && number !== undefined ? Number(number) : undefined;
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

const shown = (generation: number | undefined): string => (generation === undefined ? 'unknown' : String(generation));

/** What `nix profile list --json` says about one element. */
interface ProfileEntry {
  readonly originalUrl: string;
  readonly url?: string | undefined;
  readonly attrPath: string;
  readonly priority: number;
}
