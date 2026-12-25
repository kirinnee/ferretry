/**
 * Whether a limit notice the owner still has open is still TRUE (docs/budgets.md): "<login> hit its $1.00 daily spend limit" stops
 * being true once that login is no longer past that hard limit for that period, and the item then closes by itself, without a word to
 * anybody. Pure; the service reads it after every tick and closes what it names.
 *
 * What the CLOCK and the CONFIGURATION know closes without a measure: the period's reset has passed, or the limit in effect is no
 * longer the one the title names (raised, lowered or removed). That the login is no longer past a limit that is still in effect needs
 * the SPEND: a login that could not be measured completely (a ferret not read, a short roster, a pause restored after a restart, no read
 * yet) leaves its item exactly as it is. Not knowing is never a reason to close: an item closed by mistake does not come back that day.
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
 * The references among `open` that no longer hold. `measured` is whether what was SPENT is known whole (the meter has read and the
 * roster of ferrets is complete); `states` are the budgeted logins of a configuration that was read whole.
 */
export function staleNoticeRefs(
  open: readonly string[],
  states: ReadonlyMap<string, LoginBudgetState>,
  measured: boolean,
  nowMs: number,
): readonly string[] {
  const parsedAll = open.map(ref => ({ ref, parsed: parseNoticeRef(ref) }));
  return parsedAll
    .filter(({ parsed }) => {
      // A key this does not know is not ours to close.
      if (parsed === undefined) return false;
      // The period is over: the clock alone knows it.
      if (parsed.resetsAtMs <= nowMs) return true;
      const state = states.get(parsed.login);
      // The login has no budget any more, or is gone: nothing can hold it. (The configuration was read whole to get here.)
      if (state === undefined) return true;
      const period = state.periods[parsed.period];
      const hard = period?.limit.hard;
      // This period has no hard limit any more: it was removed.
      if (period === undefined || hard === undefined) return true;
      // The limit in effect is not the one the title names: the title is untrue whatever was spent.
      if (parsed.hardCents !== undefined && parsed.hardCents !== hardCents(hard)) return true;
      // Past it now, in this very period: it holds.
      if (period.level === 'over_hard' && period.span.endMs === parsed.resetsAtMs) return false;
      // An item of an earlier build names no amount: once the item of this build stands for the same period, it goes (they say one thing).
      if (
        parsed.hardCents === undefined &&
        parsedAll.some(
          other =>
            other.parsed?.hardCents !== undefined &&
            other.parsed.login === parsed.login &&
            other.parsed.period === parsed.period &&
            other.parsed.resetsAtMs === parsed.resetsAtMs,
        )
      )
        return true;
      // Not past it now. A partial reading is a floor of what was spent: it can prove a limit is still passed, never that it is not.
      return measured && !state.periods.daily?.partial && !state.periods.weekly?.partial;
    })
    .map(({ ref }) => ref);
}
