/**
 * Whether a limit notice the owner still has open is still TRUE (docs/budgets.md): "<login> hit its $1.00 daily spend limit" stops
 * being true once that login is no longer past that hard limit for that period, and the item then closes by itself, without a word to
 * anybody. Pure; the service reads it after every tick and closes what it names.
 *
 * It closes only on what it KNOWS. A login that could not be measured completely (a ferret not read, a pause restored after a restart,
 * no read at all yet) leaves its item exactly as it is: not knowing is never a reason to close.
 */
import type { BudgetPeriod } from '../../../contract/index.ts';
import { hardCents } from './notice.ts';
import type { LoginBudgetState } from './state.ts';

/** `budget:<login>:<period>:<reset instant>[:h<cents>]`: the cents are absent only on a reference raised before they were part of it. */
const REF = /^budget:(.+):(daily|weekly):(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)(?::h(\d+))?$/u;

export interface ParsedNoticeRef {
  readonly login: string;
  readonly period: BudgetPeriod;
  readonly resetsAtMs: number;
  /** Absent on a reference from before the limit was part of it. */
  readonly hardCents?: number;
}

export function parseNoticeRef(ref: string): ParsedNoticeRef | undefined {
  const match = REF.exec(ref);
  if (match === null) return undefined;
  const at = Date.parse(match[3] ?? '');
  if (!Number.isFinite(at)) return undefined;
  return {
    login: match[1] ?? '',
    period: match[2] === 'weekly' ? 'weekly' : 'daily',
    resetsAtMs: at,
    ...(match[4] === undefined ? {} : { hardCents: Number(match[4]) }),
  };
}

/**
 * The references among `open` that no longer hold. `measured` is whether the meter has read at all; `states` are the budgeted logins
 * of a configuration that was read whole (an unreadable one skips the tick before this is asked).
 */
export function staleNoticeRefs(
  open: readonly string[],
  states: ReadonlyMap<string, LoginBudgetState>,
  measured: boolean,
): readonly string[] {
  return open.filter(ref => {
    const parsed = parseNoticeRef(ref);
    // A key this does not know is not ours to close.
    if (parsed === undefined) return false;
    const state = states.get(parsed.login);
    // The login has no budget any more, or is gone: nothing can hold it. (The configuration was read whole to get here.)
    if (state === undefined) return true;
    // Not measured: leave it.
    if (!measured) return false;
    const period = state.periods[parsed.period];
    // This period has no limit any more: the limit was removed.
    if (period === undefined) return true;
    const holds =
      period.level === 'over_hard' &&
      period.limit.hard !== undefined &&
      period.span.endMs === parsed.resetsAtMs &&
      (parsed.hardCents === undefined || parsed.hardCents === hardCents(period.limit.hard));
    if (holds) return false;
    // Not past it now. A partial reading is a floor of what was spent: it can prove a limit is still passed, never that it is not.
    return !state.periods.daily?.partial && !state.periods.weekly?.partial;
  });
}
