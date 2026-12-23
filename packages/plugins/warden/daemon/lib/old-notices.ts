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
  /** The notice is about the machine though it names a ferret (a pause for every ferret): a gone ferret does not end it. */
  readonly ignoresGone?: true;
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

/** At most this many notices are closed by one pass: a pile is cleared over a few passes, never in one long loop. */
const OLD_NOTICE_BATCH = 100;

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
    const rule = ports.rules.find(candidate => candidate.matches(notice));
    // A notice about a ferret is closed only on a roster that was read COMPLETE: no ferret is taken for gone from an unread one, and
    // no rule about a ferret runs on it either. A machine-wide notice (no ferret, or a pause that is the machine's) still may.
    if (rule?.ignoresGone !== true && notice.ferret !== undefined) {
      if (live === undefined) continue;
      if (!live.has(notice.ferret)) {
        over.push(notice.id);
        continue;
      }
    }
    if (rule !== undefined && (await rule.isOver(notice, context).catch(() => undefined)) === true)
      over.push(notice.id);
  }
  if (over.length > 0) await ports.close(over);
  return over.length;
}
