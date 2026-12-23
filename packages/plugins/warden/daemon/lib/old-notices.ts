/**
 * OLD NOTICES CLOSE THEMSELVES. The Warden raised notices that are over (a ferret that waited for a login in an older build, a
 * notice about a ferret that has since been removed or archived), and an owner who never closed them met a pile. At the Warden's
 * start and then with every ordinary pass this closes what is OVER, with the Warden's own reason (`source-gone`), so each one stays
 * findable. It closes ONLY what is over: a notice that still needs the owner stays, and so does a notice whose fact cannot be read.
 *
 * Pure but for its ports: which notices are open, which ferrets are live, and the act of closing.
 */

/** One of the Warden's own open notices (type `notice`; never a permission, never an ask that needs an answer). */
export interface OldNotice {
  readonly id: string;
  /** The raise key the notice was raised with; a long or odd one was hashed (`w-…`) and says nothing. */
  readonly key: string;
  readonly title: string;
  /** The ferret the notice is about; absent for a notice about the machine. */
  readonly ferret?: string;
  /** When it was raised, in epoch milliseconds. */
  readonly atMs: number;
}

/** What a rule needs besides the notice: every other open notice, and the clock. */
export interface OldNoticeContext {
  readonly open: readonly OldNotice[];
  readonly nowMs: number;
}

/**
 * One reason a kind of notice is over. `isOver` answers `true` only on a fact it READ (a stored time, a ferret's state, a newer
 * notice of the same kind); `false` or `undefined` (it could not be read) leaves the notice where it is.
 */
export interface OldNoticeRule {
  readonly matches: (notice: OldNotice) => boolean;
  readonly isOver: (notice: OldNotice, context: OldNoticeContext) => Promise<boolean | undefined>;
}

export interface OldNoticePorts {
  /** The Warden's own open notices. THROWS when they cannot be read: nothing is closed then. */
  open(): Promise<readonly OldNotice[]>;
  /** The ids of the ferrets that are live (not removed, not archived), or `undefined` when they cannot be read or none is listed. */
  liveFerrets(): Promise<ReadonlySet<string> | undefined>;
  /** Closes them with the Warden's own reason. */
  close(ids: readonly string[]): Promise<void>;
  nowMs(): number;
  /** The kinds of notice that end by a fact (a time, a ferret that runs again, a newer day). */
  readonly rules: readonly OldNoticeRule[];
}

/** A ferret's own notice that an older build raised for a ferret waiting for a login: the one machine notice replaces it. */
const AUTO_MOVE_KEY = /^f\.[A-Za-z0-9_-]+\.warden-auto-move(?::|$)/u;
/** The same notice when its key was hashed (an episode's `|` is not a key character): only its old title says what it was. */
const AUTO_MOVE_TITLE = /^(?:\S+ could not be moved|Moving \S+ failed): /u;
const HASHED_KEY = /^w-[0-9a-f]{40}$/u;

/** At most this many notices are closed by one pass: a pile is cleared over a few passes, never in one long loop. */
const OLD_NOTICE_BATCH = 100;

/** Whether the notice is an old build's per-ferret notice of a ferret that waited for a login or could not be moved. */
const isOldAutoMove = (notice: OldNotice): boolean =>
  notice.ferret !== undefined &&
  (AUTO_MOVE_KEY.test(notice.key) || (HASHED_KEY.test(notice.key) && AUTO_MOVE_TITLE.test(notice.title)));

/**
 * One pass. Returns how many notices it closed. Idempotent: a second pass finds them closed and does nothing. Throws only when the
 * open notices cannot be read (nothing is closed); a rule that throws or cannot tell leaves its notice standing.
 */
export async function closeOldNotices(ports: OldNoticePorts): Promise<number> {
  const open = await ports.open();
  if (open.length === 0) return 0;
  const live = await ports.liveFerrets().catch(() => undefined);
  const context: OldNoticeContext = { open, nowMs: ports.nowMs() };
  const over: string[] = [];
  for (const notice of open) {
    if (over.length >= OLD_NOTICE_BATCH) break;
    if (isOldAutoMove(notice)) {
      over.push(notice.id);
      continue;
    }
    // A ferret that is no longer in the live list is removed or archived; an unreadable or empty list proves nothing.
    if (notice.ferret !== undefined && live !== undefined && !live.has(notice.ferret)) {
      over.push(notice.id);
      continue;
    }
    for (const rule of ports.rules) {
      if (!rule.matches(notice)) continue;
      if ((await rule.isOver(notice, context).catch(() => undefined)) === true) over.push(notice.id);
      break;
    }
  }
  if (over.length > 0) await ports.close(over);
  return over.length;
}
