import { parseNixProfileList, VersionSchema } from '@ferretry/plugin-updates/contract';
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
    launched: readonly string[],
  ): Promise<NixBranchFollow | { readonly failure: string } | undefined> {
    try {
      // The profile and the entry are found TOGETHER: the one profile whose entry `element` owns the daemon's store
      // package. An unrelated profile with an entry of the same name is never touched, and an install whose
      // `~/.nix-profile` link is absent (the XDG profile only) is found all the same.
      const found: { link: string; read: ProfileRead }[] = [];
      for (const link of await this.#profileLinks()) {
        const read = await this.#profileRead(element, link).catch(() => undefined);
        if (read !== undefined && !('failure' in read)) found.push({ link, read });
      }
      if (found.length === 0) {
        // No numbered profile could be read: the default profile still says whether this follows a branch at all.
        const plain = await this.#profileEntry(element).catch(() => undefined);
        if (plain === undefined || 'failure' in plain)
          return { failure: 'could not read the Nix profile source; refusing to update' };
        if (branchSource(plain.originalUrl, flake) === undefined) return undefined;
        return {
          failure:
            'could not find the Nix profile link (~/.nix-profile or the XDG profile), so a branch install cannot be updated and undone safely; refusing to update',
        };
      }
      // Ownership is the rule `fy daemon status` already uses: the entry holds the launched path's resolved file OR one of
      // its symlink hops (a symbolic-link join is held under its outer path), never a second rule of its own.
      const owners = found.filter(candidate => launched.length > 0 && owns(candidate.read.list, launched, element));
      const [owner] = owners;
      if (owner === undefined) {
        // Not ours to judge: a source that follows no branch keeps the rules it had.
        if (found.every(candidate => branchSource(candidate.read.entry.originalUrl, flake) === undefined))
          return undefined;
        return {
          failure:
            launched.length === 0
              ? 'could not tell which store paths the launched daemon leads through, so the Nix profile entry that owns it could not be found; refusing to update'
              : `no Nix profile holds an entry ${element} that owns the daemon's program; refusing to update`,
        };
      }
      if (owners.length > 1)
        return {
          failure: `two Nix profiles (${owners.map(candidate => candidate.link).join(', ')}) hold an entry ${element} that owns the daemon's program; refusing to guess which one to update`,
        };
      const { link } = owner;
      const { entry } = owner.read;
      const branch = branchSource(entry.originalUrl, flake);
      if (branch === undefined) return undefined;
      const held = lockedRevision(entry.url, branch);
      if (held === undefined) return { failure: 'could not read the revision this Nix profile element holds' };
      return {
        kind: branch.kind,
        base: branch.base,
        source: entry.originalUrl,
        ref: branch.ref,
        held,
        profile: { attribute: entry.attrPath, priority: entry.priority },
        link,
        launched,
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
    const { link } = branch;
    const judged = (entry: ProfileEntry): boolean =>
      entry.originalUrl === target.source &&
      entry.attrPath === profile.attribute &&
      entry.priority === profile.priority;
    const read = async (): Promise<ProfileRead | undefined> => {
      const answer = await this.#profileRead(element, link).catch(() => undefined);
      return answer === undefined || 'failure' in answer ? undefined : answer;
    };
    // Right before the move: the whole profile list is kept, and the entry must still be exactly the one judged.
    const before = await read();
    if (
      before === undefined ||
      !judged(before.entry) ||
      lockedRevision(before.entry.url, branch) !== branch.held ||
      !owns(before.list, branch.launched, element)
    )
      return failed(
        'the Nix profile element is not the one that was judged any more (its source, attribute, priority or revision changed, or it cannot be read); nothing was changed. Run the update again',
      );
    const first = await this.#generation(link);
    const highest = await this.#highestGeneration(link);
    if (first === undefined || highest === undefined)
      return failed(
        'could not read the numbers of the Nix profile generations, so the update could not be undone; nothing was changed',
      );
    const undo = `nix profile rollback --profile ${link} --to ${String(first)}`;
    // One `nix profile upgrade` is ONE new generation and keeps the element's source, attribute and priority by itself.
    const upgraded = await this.#nix(['profile', 'upgrade', '--profile', link, '--refresh'], element, observer);
    const second = await this.#generation(link);
    if (upgraded.code !== 0) {
      const said =
        second === first
          ? 'nothing was changed'
          : `the profile is at generation ${shown(second)} (it was ${String(first)}) and was not rolled back; if you want it undone: ${undo}`;
      return { ...upgraded, stderr: `${upgraded.stderr}\n${said}` };
    }
    const after = await read();
    const holds =
      after !== undefined && judged(after.entry) && lockedRevision(after.entry.url, branch) === branch.revision;
    if (second === first)
      return failed(
        `nix profile upgrade did not move ${element}: it still holds ${shortRevision(lockedRevision(after?.entry.url, branch) ?? branch.held)}, not ${shortRevision(branch.revision)} of ${branch.ref}; nothing was changed`,
      );
    // This update's OWN generation: the very next number after the highest one that existed, with the list differing in
    // OUR entry alone. Anything else (another operation landed too) is only told, never undone on our own.
    const ours =
      second === highest + 1 && after !== undefined && after.others === before.others && after.own !== before.own;
    if (ours && holds) return { ...upgraded, generation: { link, before: first, after: second } };
    const saw =
      after === undefined
        ? 'an entry that cannot be read'
        : shortRevision(lockedRevision(after.entry.url, branch) ?? '?');
    if (!ours)
      return failed(
        `nix profile upgrade left ${element} at ${saw} (the judged revision is ${shortRevision(branch.revision)} of ${branch.ref}), and the profile is at generation ${shown(second)} (it was ${String(first)}) with changes that are not this update's alone; nothing was rolled back on its own. If you want it undone: ${undo}`,
      );
    const wrong = `nix profile upgrade left ${element} at ${saw}, not the judged ${shortRevision(branch.revision)} of ${branch.ref} (the branch may have moved meanwhile)`;
    const back = await this.nixBranchRollback({ link, before: first, after: second });
    return failed(
      back.code === 0
        ? `${wrong}; the profile was put back to generation ${String(first)}`
        : `${wrong}; it could NOT be put back (${lastLine(back.stderr) ?? `exit ${String(back.code)}`}): run ${undo} yourself`,
    );
  }

  async nixBranchRollback(generation: NixGeneration): Promise<CommandOutcome> {
    const present = await this.#generation(generation.link);
    if (present !== generation.after)
      return {
        code: 1,
        stdout: '',
        stderr: `the profile is at generation ${shown(present)}, not ${String(generation.after)}, which is the one this update made; it was not rolled back`,
      };
    return this.run([...NIX, 'profile', 'rollback', '--profile', generation.link, '--to', String(generation.before)]);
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
    const read = await this.#profileRead(element, link);
    return 'failure' in read ? read : read.entry;
  }

  /** The element's record plus a fingerprint of it and of EVERY other element, so a foreign change is told from ours. */
  async #profileRead(element: string, link?: string): Promise<ProfileRead | { readonly failure: string }> {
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
      storePaths: z.array(z.string()).default([]),
    });
    const profile = z
      .object({ elements: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]) })
      .parse(JSON.parse(listed.stdout));
    const entries = Object.entries(profile.elements);
    const key = Array.isArray(profile.elements) ? String(Number(element)) : element;
    const own = entries.find(([name]) => name === key)?.[1];
    if (own === undefined) return { failure: 'could not find the Nix profile element' };
    return {
      entry: entrySchema.parse(own),
      list: JSON.parse(listed.stdout) as unknown,
      own: stable(own),
      others: stable(entries.filter(([name]) => name !== key)),
    };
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

  /**
   * The profile links this user may have: the one `~/.nix-profile` points at, and the XDG profile
   * (`~/.local/state/nix/profiles/profile`). A link counts only when it points at a numbered generation.
   */
  async #profileLinks(): Promise<string[]> {
    const home = this.options.homeDirectory?.replace(/\/+$/u, '');
    if (home === undefined) return [];
    const candidates: string[] = [];
    const pointed = await this.run(['readlink', `${home}/.nix-profile`]);
    const target = pointed.stdout.trim();
    if (pointed.code === 0 && target !== '') candidates.push(target.startsWith('/') ? target : `${home}/${target}`);
    candidates.push(`${home}/.local/state/nix/profiles/profile`);
    const links: string[] = [];
    for (const candidate of new Set(candidates)) {
      if ((await this.#generation(candidate)) !== undefined) links.push(candidate);
    }
    return links;
  }

  /** The highest generation that EXISTS in a profile: Nix numbers the next one after it, whatever the present one is. */
  async #highestGeneration(link: string): Promise<number | undefined> {
    const slash = link.lastIndexOf('/');
    const name = link.slice(slash + 1);
    const listed = await this.run(['ls', '-1', link.slice(0, slash)]);
    if (listed.code !== 0) return undefined;
    const numbers = listed.stdout
      .split('\n')
      .map(line => new RegExp(`^${name}-(\\d+)-link$`, 'u').exec(line.trim())?.[1])
      .filter((number): number is string => number !== undefined)
      .map(Number);
    return numbers.length === 0 ? undefined : Math.max(...numbers);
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
  /** The store packages the element holds: how the entry that owns the daemon's program is told from a namesake. */
  readonly storePaths: readonly string[];
}

/** One read of the profile list: the element, and fingerprints of it and of every other element. */
interface ProfileRead {
  readonly entry: ProfileEntry;
  /** The whole list as nix gave it, for the one ownership rule. */
  readonly list: unknown;
  readonly own: string;
  readonly others: string;
}

/** Whether `element` of a profile list is the entry that holds one of the launched daemon's store paths. */
const owns = (list: unknown, launched: readonly string[], element: string): boolean =>
  parseNixProfileList(list, launched).element === element;

/** JSON with its keys in sorted order, so two reads of the same record compare equal as text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value === 'object' && value !== null)
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
