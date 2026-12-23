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

export const OLD_NOTICE_RULES: readonly OldNoticeRule[] = [DAILY_LINE, HOOKS_TRUST];
