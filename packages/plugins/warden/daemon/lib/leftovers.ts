/**
 * Leftover cleanup without an investigation.
 *
 * A finished ferret that left a headless browser running under its pane is not a mystery worth an LLM:
 * the turn is over, nothing of the agent's own is running, and the browser only holds memory. The Warden paid
 * an investigation each time to read that off the screen and answer "harmless, leave it" — or "a leaked
 * browser, stop the session", which threw the conversation away to free one browser.
 *
 * THE RULE. A ferret whose turn is over (at its prompt, or its done marker written), with no tool command
 * running, whose pane has had a browser it launched for at least {@link LEFTOVER_BROWSER_GRACE_MS}, gets
 * that browser closed — only the browser, never the ferret — when the owner lets the Warden
 * `closeLeftovers` alone. The process tree is read again at the moment of closing (`WardenRemedyPort`),
 * so a decision made on an older look can never close something else.
 *
 * Pure: no IO, no clock, no globals.
 */

import { ledgerAges } from './sus.ts';
import { instantMs } from './time.ts';
import { isTerminalStatus, livenessLedgerOf, WARDEN_LABEL, type WardenSessionView } from './types.ts';

/** How long a browser must outlive the turn before it is a leftover rather than about to be used. */
const LEFTOVER_BROWSER_GRACE_MS = 10 * 60_000;

export interface LeftoverBrowserCandidate {
  readonly sessionId: string;
  /** Since when the browser has been running under the pane, this turn. */
  readonly since: string;
}

/** The ferrets whose leftover browser may be closed now. */
export function leftoverBrowserCandidates(
  sessions: readonly WardenSessionView[],
  nowMs: number,
  options: { readonly graceMs?: number; readonly tickSeconds: number },
): readonly LeftoverBrowserCandidate[] {
  const graceMs = options.graceMs ?? LEFTOVER_BROWSER_GRACE_MS;
  const candidates: LeftoverBrowserCandidate[] = [];
  for (const view of sessions) {
    const since = view.leftoverBrowserSince;
    // The grace runs from the later of the browser's sighting and the turn's end: a browser the turn used
    // for an hour is not a leftover the moment the turn ends.
    const sinceMs = Math.max(instantMs(since) ?? Number.NaN, instantMs(view.state.turnStateAt) ?? 0);
    if (since === undefined || !Number.isFinite(sinceMs) || nowMs - sinceMs < graceMs) continue;
    // A person's own terminal and a warden's own session are never cleaned up after.
    if (view.config.mode === 'interactive' || view.config.label === WARDEN_LABEL || view.config.wardenLineage) continue;
    if (isTerminalStatus(view.state.status)) continue;
    const turnOver = view.state.turnState === 'your-turn' || view.hasDoneMarker === true;
    if (!turnOver || view.state.turnState === 'working' || view.state.turnState === 'needs-input') continue;
    const ages = ledgerAges(livenessLedgerOf(view.state), nowMs);
    if (ages.subprocess <= 2 * options.tickSeconds) continue;
    candidates.push({ sessionId: view.config.id, since });
  }
  return candidates;
}

// ---------------------------------------------------------------------------------------------------------------------
// The disk guard: which leftover folders may go to the 7-day trash, and when starts are held.
//
// Design: warden lifecycle "Done, never said so" (`Then:`), machine case 10 "Disk fills" and case 16 "Leftover work
// folders". This half only DECIDES. Moving a folder is `trash.ts`, reading a folder is a port, and nothing here reads a
// disk, a clock or git.
//
// THE SAFETY RULE, in one line: a folder is moved only when every fact below is positively KNOWN and safe. A fact that
// could not be read is `unknown`, and `unknown` is never safe: it refuses, so a broken `git` or a missing record can
// only ever leave a folder where it is.
// ---------------------------------------------------------------------------------------------------------------------

/** How long a trashed folder stays restorable (decided 15 Dec). */
export const TRASH_RETENTION_MS = 7 * 24 * 60 * 60_000;

/** Free disk below which the guard also clears folders it would otherwise leave. */
export const DISK_CLEAR_BELOW = 0.1;
/** Free disk below which new starts are held. */
export const DISK_HOLD_BELOW = 0.05;

/** A ferret that ended this recently may still be revived or resumed, so its folder is left for now. */
const ENDED_GRACE_MS = 60 * 60_000;
/** A temp or test folder touched this recently may still be in use. */
const TEMP_QUIET_MS = 60 * 60_000;

/** `ok`: nothing to do. `clear`: also clear older folders. `hold`: also hold new starts. */
export type DiskPressure = 'ok' | 'clear' | 'hold';

/**
 * The pressure a free-disk fraction (0..1) means. A reading that is missing or not a fraction is `ok`: not knowing is
 * never a reason to delete, nor to hold every start on the machine.
 */
export function diskPressure(freeFraction: number | undefined): DiskPressure {
  if (freeFraction === undefined || !Number.isFinite(freeFraction) || freeFraction < 0 || freeFraction > 1) return 'ok';
  if (freeFraction < DISK_HOLD_BELOW) return 'hold';
  return freeFraction < DISK_CLEAR_BELOW ? 'clear' : 'ok';
}

/** A fact the port could not read. It refuses; it never passes. */
export type Known<T> = T | 'unknown';

/** One ferret that worked in a folder, as Ferrets records it. */
export interface WorkFolderOwner {
  readonly sessionId: string;
  /** Whether the ferret has ended for good. A ferret that could not be read is `unknown`, which is not ended. */
  readonly ended: Known<boolean>;
  /** When it ended; absent when it did not say. */
  readonly endedAt?: string;
}

/** What is known about one work folder, read at one moment. */
export interface WorkFolderFacts {
  readonly path: string;
  /** Only a linked worktree is ever moved: never a main checkout, never a folder git does not know. */
  readonly kind: 'linked-worktree' | 'main-checkout' | 'not-git' | 'missing' | 'unknown';
  /** The commit the folder is on. Read again before a move: a folder that moved on meanwhile is not the one judged. */
  readonly head?: string;
  /** Every ferret that has worked here. None, or any that is not ended, keeps the folder. */
  readonly owners: readonly WorkFolderOwner[];
  /** `clean` is no staged, unstaged, untracked or conflicted change and no dirty submodule, in a read that was not cut short. */
  readonly tree: Known<'clean' | 'dirty'>;
  /** Whether every commit of the folder is on some remote branch. */
  readonly onRemote: Known<'all' | 'some-missing'>;
  /** Whether every commit of the folder is already in the remote's default branch. */
  readonly merged: Known<'all' | 'some-missing'>;
  readonly locked: Known<boolean>;
  /** A rebase, merge, cherry-pick or bisect that is half done. */
  readonly operation: Known<'none' | 'in-progress'>;
  /** Whether a terminal or a process of anybody's has this folder as its working folder. */
  readonly inUse: Known<boolean>;
}

/** Why a folder stays. Closed, so a surface and a test name exactly the reason. */
export type FolderRefusal =
  | 'not-a-linked-worktree'
  | 'no-owner'
  | 'owner-not-ended'
  | 'ended-too-recently'
  | 'touched-too-recently'
  | 'locked'
  | 'in-use'
  | 'operation-in-progress'
  | 'uncommitted-changes'
  | 'changes-unknown'
  | 'unpushed-commits'
  | 'commits-unknown'
  | 'pushed-not-merged'
  | 'pushed-not-old-enough'
  | 'not-under-disk-pressure'
  | 'unsafe-path';

export type FolderVerdict =
  | { readonly trash: true; readonly because: 'merged' | 'pushed-and-old' | 'unused-temp' }
  | { readonly trash: false; readonly refusal: FolderRefusal };

const refuse = (refusal: FolderRefusal): FolderVerdict => ({ trash: false, refusal });

/**
 * A path the guard will touch at all: absolute, canonical, and not a root. Anything else is refused before any other
 * question, because the rest of the rule is only as good as the path it was asked about.
 */
export function isMovablePath(path: string): boolean {
  if (!path.startsWith('/') || path.includes('\0') || path.length < 2) return false;
  const parts = path.split('/').slice(1);
  if (parts.some(part => part === '' || part === '.' || part === '..')) return false;
  // `/home`, `/tmp` and the like are never a leftover: a leftover is at least two levels down.
  return parts.length >= 2;
}

/**
 * Whether one work folder may go to the trash now.
 *
 * Normal case: the folder's ferrets all ended (at least an hour ago), nothing is uncommitted, and every commit is
 * already in the remote's default branch. Under disk pressure a folder whose commits are on a remote branch but not
 * merged also goes, once its ferrets ended over 7 days ago. Unpushed work is never touched, under any pressure.
 */
export function workFolderVerdict(facts: WorkFolderFacts, pressure: DiskPressure, nowMs: number): FolderVerdict {
  if (!isMovablePath(facts.path)) return refuse('unsafe-path');
  if (facts.kind !== 'linked-worktree') return refuse('not-a-linked-worktree');
  if (facts.owners.length === 0) return refuse('no-owner');
  if (facts.owners.some(owner => owner.ended !== true)) return refuse('owner-not-ended');
  // The newest end counts: a folder two ferrets shared is as recent as the later of them. An end with no readable
  // instant is "now", not "long ago".
  const endedMs = Math.max(...facts.owners.map(owner => instantMs(owner.endedAt) ?? nowMs));
  if (nowMs - endedMs < ENDED_GRACE_MS) return refuse('ended-too-recently');
  if (facts.locked !== false) return refuse('locked');
  if (facts.inUse !== false) return refuse('in-use');
  if (facts.operation !== 'none') return refuse('operation-in-progress');
  if (facts.tree === 'unknown') return refuse('changes-unknown');
  if (facts.tree !== 'clean') return refuse('uncommitted-changes');
  if (facts.onRemote === 'unknown' || facts.merged === 'unknown') return refuse('commits-unknown');
  // Merged implies on a remote, but both are asked so a read that contradicts itself still refuses.
  if (facts.onRemote !== 'all') return refuse('unpushed-commits');
  if (facts.merged === 'all') return { trash: true, because: 'merged' };
  if (pressure === 'ok') return refuse('pushed-not-merged');
  return nowMs - endedMs >= TRASH_RETENTION_MS
    ? { trash: true, because: 'pushed-and-old' }
    : refuse('pushed-not-old-enough');
}

/** What is known about one of Ferretry's own temp or test folders. */
export interface TempFolderFacts {
  readonly path: string;
  /** The port lists only folders it recognises as Ferretry's own; this says which kind. */
  readonly kind: 'temp' | 'test';
  /** When anything in it last changed; absent when it could not be read. */
  readonly touchedAt?: string;
  /** Whether a process of anybody's has it as its working folder or holds a file open in it. */
  readonly inUse: Known<boolean>;
}

/** Temp and test folders are cleared only while the disk is short, and only when nothing is using them. */
export function tempFolderVerdict(facts: TempFolderFacts, pressure: DiskPressure, nowMs: number): FolderVerdict {
  if (!isMovablePath(facts.path)) return refuse('unsafe-path');
  if (pressure === 'ok') return refuse('not-under-disk-pressure');
  if (facts.inUse !== false) return refuse('in-use');
  const touchedMs = instantMs(facts.touchedAt);
  if (touchedMs === undefined || nowMs - touchedMs < TEMP_QUIET_MS) return refuse('touched-too-recently');
  return { trash: true, because: 'unused-temp' };
}

/** Whether a trashed folder has stayed its 7 days. An entry whose instant cannot be read stays: it is never purged on a guess. */
export function trashExpired(trashedAt: string, nowMs: number): boolean {
  const trashedMs = instantMs(trashedAt);
  return trashedMs !== undefined && nowMs - trashedMs >= TRASH_RETENTION_MS;
}
