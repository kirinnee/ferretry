/**
 * When a shell's lock is BEHIND its file (§9.2): the owner edited `config/shells/<name>.yaml` (a package added, another nixpkgs, another
 * flake attribute) and allowed it, but the lock still says what the file said before. A ferret then starts on the last good lock and says
 * so; the lock-maker makes the new one. Everything here is judged WITHOUT the network, so a start can ask it at any time.
 */
import type { Instant } from '@ferretry/std';
import type { ShellItem, ShellLock } from '../../contract/index.ts';
import { narHashOf, splitFlakeRef } from './source.ts';

/** Why the newer lock is not there yet: a CLOSED list of ours, never nix's own words (they can hold a path or a token). */
export type LagReason = 'waits-for-you' | 'no-nix' | 'not-made' | 'failed' | 'cannot-build';

/** Whether a reason can heal by itself (network, a nix error): only those are tried again. */
export const healsByItself = (reason: LagReason): boolean =>
  reason === 'not-made' || reason === 'failed' || reason === 'cannot-build';

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].toSorted().every((entry, index) => entry === [...b].toSorted()[index]);

/** A repository host nix has a short spelling for: `github:<owner>/<repository>`, then a branch or a revision. */
const FORGE = /^((?:github|gitlab|sourcehut):[^/?]+\/[^/?]+)/u;

/** The repository a reference names, when its LOCKED spelling still names it the same way; `undefined` when that cannot be told. */
const repositoryOf = (base: string): string | undefined =>
  FORGE.exec(base)?.[1] ?? (base.startsWith('git+') ? base.replace(/\?.*$/u, '').replace(/\/$/u, '') : undefined);

const asked = (base: string, key: 'dir' | 'ref'): string | undefined => {
  const at = base.indexOf('?');
  const value = at < 0 ? null : new URLSearchParams(base.slice(at + 1)).get(key);
  return value === null || value === '' ? undefined : value.replace(/^refs\/heads\//u, '');
};

/**
 * Whether the item names ANOTHER flake than the lock was made of. A lock keeps the address as nix LOCKED it, never as the owner wrote
 * it, and nix (measured, 2.35.6) drops the branch of `github:me/shells/main` and turns a registry name (`nixpkgs`) or a tarball that
 * redirects into quite another address. So only what survives the locking is compared: the repository, its folder (`dir`), and the
 * branch where the lock kept one (`git+…?ref=`). What cannot be told is NOT behind: such an edit is taken up by `relock`, and a shell
 * that is up to date is never said to be old.
 */
function namesAnother(itemRef: string, lockRef: string): boolean {
  const { base } = splitFlakeRef(itemRef);
  const { base: locked } = splitFlakeRef(lockRef);
  const repository = repositoryOf(base);
  if (repository === undefined) return false;
  if (repository !== repositoryOf(locked) || asked(base, 'dir') !== asked(locked, 'dir')) return true;
  const branch = asked(base, 'ref');
  const kept = asked(locked, 'ref');
  return branch !== undefined && kept !== undefined && branch !== kept;
}

/** The revision an item names itself, if any (`…/<40 hex>` or `?rev=<40 hex>`). */
const revisionOf = (ref: string): string | undefined => {
  const { base } = splitFlakeRef(ref);
  return /[?&]rev=([0-9a-f]{40})(?:&|$)/u.exec(base)?.[1] ?? /\/([0-9a-f]{40})(?=[/?#]|$)/u.exec(base)?.[1];
};

/**
 * Whether the lock no longer says what the item says: the package list, the nixpkgs when the item names one, the flake address (as far
 * as a locked one can tell, {@link namesAnother}), its attribute, and its revision only when the item pins one. A floating shell whose address is the same is NEVER behind here: where it
 * moves is for `relock`.
 */
export function lockBehind(item: ShellItem, lock: ShellLock): boolean {
  if (item.floating !== lock.floating) return true;
  // A relock the owner allowed (a floating shell, most of all) leaves `approvedHash` newer than the lock: the lock is behind what was approved.
  if (item.approvedHash !== undefined && item.approvedHash !== narHashOf(lock)) return true;
  if (item.flake !== undefined) {
    if (lock.source.kind !== 'flake') return true;
    if (namesAnother(item.flake, lock.source.ref)) return true;
    if (splitFlakeRef(item.flake).attr !== splitFlakeRef(lock.source.ref).attr) return true;
    const pinned = revisionOf(item.flake);
    return pinned !== undefined && pinned !== lock.source.rev;
  }
  if (lock.source.kind !== 'packages' || item.packages === undefined) return true;
  if (!sameSet(item.packages, lock.source.packages)) return true;
  return (
    item.nixpkgs !== undefined &&
    (item.nixpkgs.rev !== lock.source.nixpkgs.rev || item.nixpkgs.narHash !== lock.source.nixpkgs.narHash)
  );
}

const reasonWords = (reason: LagReason, name: string, client: string): string => {
  switch (reason) {
    case 'waits-for-you':
      return `the new content waits for you: run \`${client} shell relock ${name}\``;
    case 'no-nix':
      return 'nix is not installed';
    case 'failed':
      return 'it could not be made, and it is tried again';
    case 'cannot-build':
      return 'it could not be built';
    case 'not-made':
      return 'it has not been made yet';
  }
};

/** A moment in words with its zone, in the machine's own zone unless a zone is given. */
export const momentWords = (at: Instant, zone?: string): string =>
  new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(zone === undefined ? {} : { timeZone: zone }),
  }).format(new Date(at));

/** The line a ferret's start text carries while its shell's lock is behind. */
export const behindSentence = (
  name: string,
  lock: ShellLock,
  reason: LagReason,
  client: string,
  zone?: string,
): string =>
  `The shell "${name}" starts with its version of ${momentWords(lock.resolvedAt, zone)}; the newer one is not ready: ${reasonWords(reason, name, client)}.`;
