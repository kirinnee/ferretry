import { AUTO_MOVE_FAILED_REF } from './auto-move-failures.ts';
import type { OldNotice, OldNoticeContext, OldNoticeRule } from './old-notices.ts';

/**
 * The kinds of notice that end by a FACT the Warden stored or can read now (a time it named, a ferret that runs again, a newer day's
 * notice of the same kind). Each answers `true` only on a fact it READ; with none the notice stays.
 */

const DAY = '(\\d{4}-\\d{2}-\\d{2})';

/**
 * A day's notice ends when a NEWER day's notice of the same kind is open: the older one only informs. The day and the kind are in the
 * raise key the Warden raised the notice with (never in its words); a key that was hashed names nothing and the notice stays.
 */
function supersededByNewerDay(pattern: RegExp): OldNoticeRule {
  const parse = (notice: OldNotice): { readonly kind: string; readonly day: string } | undefined => {
    const found = pattern.exec(notice.key);
    return found?.[2] === undefined ? undefined : { kind: found[1] ?? '', day: found[2] };
  };
  return {
    matches: notice => parse(notice) !== undefined,
    isOver: async (notice: OldNotice, context: OldNoticeContext) => {
      const own = parse(notice);
      if (own === undefined) return undefined;
      return context.open.some(other => {
        const found = other.id === notice.id ? undefined : parse(other);
        return found !== undefined && found.kind === own.kind && found.day > own.day;
      });
    },
  };
}

/** The daily line (`warden:daily-line:<day>`): a new day's line closes the older open ones. */
const DAILY_LINE = supersededByNewerDay(new RegExp(`^(warden:daily-line):${DAY}$`, 'u'));

/** The review-screen notice (`warden:hooks-trust:<login>:<day>`): a newer day's notice for the same login closes the older one. */
const HOOKS_TRUST = supersededByNewerDay(new RegExp(`^(warden:hooks-trust:.+):${DAY}$`, 'u'));

const RULES_BY_DAY: readonly OldNoticeRule[] = [DAILY_LINE, HOOKS_TRUST];

const HOOKS_TRUST_KEY = /^warden:hooks-trust:/u;
/** The titles under which older builds asked the owner to say yes to FERRETRY'S OWN hooks ("press 2, Trust all and continue"). */
const OWN_HOOKS_TITLE = /^(?:Trust Ferretry's hooks in Codex\? |Codex asks you one question before it starts$)/u;

/**
 * An older build's question about Ferretry's own hooks is over: a launch approves those itself now, so the screen can only be about
 * somebody else's hooks, and the old words would ask for a yes to them in Ferretry's name. The notice of this build says what is true.
 */
const OWN_HOOKS_ASKED: OldNoticeRule = {
  matches: notice => HOOKS_TRUST_KEY.test(notice.key) && OWN_HOOKS_TITLE.test(notice.title),
  isOver: async () => true,
};

/** What the rules that read a fact beyond the notices themselves need. */
export interface OldNoticeFacts {
  /**
   * The ferrets that are on the ONE machine notice of ferrets that wait for a login or could not be moved now, or `undefined` when
   * that list cannot be read.
   */
  listedForMove(): Promise<ReadonlySet<string> | undefined>;
  /**
   * Whether the ferret still waits for a login: it is running and sits on a usage limit. `false` once it works again or is stopped
   * (a stopped ferret needs no move); `undefined` when the ferret or its limit cannot be read.
   */
  waitsForLogin(ferret: string): Promise<boolean | undefined>;
  /**
   * When the auto-revive pause the Warden stored ends, in epoch milliseconds; `null` when it stored none (none open, or it lapsed);
   * THROWS when the Warden's memory cannot be read.
   */
  breakerUntilMs(): Promise<number | null>;
  /** Whether what the notice of a ferret that hangs (its key) told still holds. THROWS when the Warden's memory cannot be read. */
  stillHangs(ferret: string, key: string): Promise<boolean>;
  /** Whether the ferret runs again (it is not stopped); `undefined` when that cannot be read. */
  ferretRuns(ferret: string): Promise<boolean | undefined>;
}

const REVIVE_BREAKER = /^f\.[A-Za-z0-9_-]+\.warden-revive-breaker$/u;
const REVIVE_CAP = /^f\.[A-Za-z0-9_-]+\.warden-revive-cap$/u;

/**
 * "Auto-revive is paused until …" ends when the pause the Warden STORED has ended (or it stored none): the time is read from its own
 * memory, never from the notice's words. "… was left stopped" ends when the ferret runs again.
 */
const reviveRules = (facts: OldNoticeFacts): readonly OldNoticeRule[] => [
  {
    matches: notice => REVIVE_BREAKER.test(notice.key),
    // The pause is the machine's, not the ferret's that tripped it: it ends by its time, never because that ferret is gone.
    ignoresGone: true,
    isOver: async (_notice, context) => {
      const until = await facts.breakerUntilMs();
      return until === null || until <= context.nowMs;
    },
  },
  {
    matches: notice => REVIVE_CAP.test(notice.key),
    isOver: async notice => (notice.ferret === undefined ? undefined : await facts.ferretRuns(notice.ferret)),
  },
];

/** A ferret's own notice that an older build raised for a ferret waiting for a login: the one machine notice replaces it. */
const AUTO_MOVE_KEY = /^f\.[A-Za-z0-9_-]+\.warden-auto-move(?::|$)/u;
/** The same notice when its key was hashed (an episode's `|` is not a key character): only its old title says what it was. */
const AUTO_MOVE_TITLE = /^(?:\S+ could not be moved|Moving \S+ failed): /u;
const HASHED_KEY = /^w-[0-9a-f]{40}$/u;
/** The lead-fallback card of a move that did not happen (`cannot_move`, `move_rejected`): the same matter, the same proof. */
const LEAD_MOVE_KEY = /^f\.[A-Za-z0-9_-]+\.warden-lead-report\.(?:cannot_move|move_rejected)\./u;

/**
 * An older build's per-ferret notice of a ferret that waited for a login or could not be moved ends only on a fact that was READ:
 * the ferret is on the ONE list now, or it no longer waits (it works again, or is stopped). A ferret that still waits and is not
 * listed yet keeps its notice until the sweep lists it; an unreadable list or ferret leaves it too. (A ferret that is gone ends
 * every notice about it, before any rule.)
 */
const movedRule = (facts: OldNoticeFacts): OldNoticeRule => ({
  matches: notice =>
    notice.ferret !== undefined &&
    (AUTO_MOVE_KEY.test(notice.key) ||
      LEAD_MOVE_KEY.test(notice.key) ||
      (HASHED_KEY.test(notice.key) && AUTO_MOVE_TITLE.test(notice.title))),
  isOver: async (notice, context) => {
    if (notice.ferret === undefined) return undefined;
    const listed = await facts.listedForMove();
    // On the one list AND its notice stands open (the raise that put it there succeeded): the matter is represented.
    if (listed?.has(notice.ferret) === true && context.open.some(other => other.key === AUTO_MOVE_FAILED_REF))
      return true;
    const waits = await facts.waitsForLogin(notice.ferret);
    return waits === undefined ? undefined : !waits;
  },
});

const STOPPED_KEY = /^f\.[A-Za-z0-9_-]+\.warden-stopped\./u;

/**
 * The notice of a stopped ferret that still needs the owner (a move report that could not go on the one list) is over only when the
 * ferret is READ as running again; a ferret that is gone ends it before this rule (complete roster). Unread stays.
 */
const stoppedRule = (facts: OldNoticeFacts): OldNoticeRule => ({
  matches: notice => notice.ferret !== undefined && STOPPED_KEY.test(notice.key),
  isOver: async notice => (notice.ferret === undefined ? undefined : await facts.ferretRuns(notice.ferret)),
});

const DIED_KEY = /^f\.[A-Za-z0-9_-]+\.warden-lead-report\.died\./u;

/**
 * The notice a ferret that died left on the owner's agenda (`It died. It is stopped. …`, the fallback when no lead took the report) is
 * over once the ferret is READ as running again; a ferret that is gone ends it before this rule (complete roster). Stopped or unread stays.
 */
const diedRule = (facts: OldNoticeFacts): OldNoticeRule => ({
  matches: notice => notice.ferret !== undefined && DIED_KEY.test(notice.key),
  isOver: async notice => (notice.ferret === undefined ? undefined : await facts.ferretRuns(notice.ferret)),
});

const HANGS_KEY = /^f\.[A-Za-z0-9_-]+\.warden-lead-report\.unanswered\./u;

/** The one notice of a ferret that hangs is over once the Warden READ that it shows life or was started again. Unread stays. */
const hangsRule = (facts: OldNoticeFacts): OldNoticeRule => ({
  matches: notice => notice.ferret !== undefined && HANGS_KEY.test(notice.key),
  isOver: async notice =>
    notice.ferret === undefined ? undefined : !(await facts.stillHangs(notice.ferret, notice.key)),
});

/** Every rule the clean-up knows. */
export const oldNoticeRules = (facts: OldNoticeFacts): readonly OldNoticeRule[] => [
  movedRule(facts),
  stoppedRule(facts),
  diedRule(facts),
  hangsRule(facts),
  OWN_HOOKS_ASKED,
  ...RULES_BY_DAY,
  ...reviveRules(facts),
];
