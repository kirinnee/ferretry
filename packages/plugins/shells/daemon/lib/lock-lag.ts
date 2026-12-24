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

const REVISION = /\/[0-9a-f]{40}(?=[/?#]|$)/u;

/** The address of a flake without its revision, its query and its attribute: what must stay the same for a lock to still be of it. */
const addressOf = (ref: string): string => {
  const { base } = splitFlakeRef(ref);
  return base.replace(/\?.*$/u, '').replace(REVISION, '').replace(/\/$/u, '');
};

/** The revision an item names itself, if any (`…/<40 hex>` or `?rev=<40 hex>`). */
const revisionOf = (ref: string): string | undefined => {
  const { base } = splitFlakeRef(ref);
  return /[?&]rev=([0-9a-f]{40})(?:&|$)/u.exec(base)?.[1] ?? /\/([0-9a-f]{40})(?=[/?#]|$)/u.exec(base)?.[1];
};

/**
 * Whether the lock no longer says what the item says: the package list, the nixpkgs when the item names one, the flake address, its
 * attribute, and its revision only when the item pins one. A floating shell whose address is the same is NEVER behind here: where it
 * moves is for `relock`.
 */
export function lockBehind(item: ShellItem, lock: ShellLock): boolean {
  if (item.floating !== lock.floating) return true;
  // A relock the owner allowed (a floating shell, most of all) leaves `approvedHash` newer than the lock: the lock is behind what was approved.
  if (item.approvedHash !== undefined && item.approvedHash !== narHashOf(lock)) return true;
  if (item.flake !== undefined) {
    if (lock.source.kind !== 'flake') return true;
    if (addressOf(item.flake) !== addressOf(lock.source.ref)) return true;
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
