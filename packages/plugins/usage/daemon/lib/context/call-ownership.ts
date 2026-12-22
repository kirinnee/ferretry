import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import type { FerretFold } from './fold-state.ts';

const instant = (value: string | undefined): number | undefined => {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
};

/** The copied file keeps timestamps while only session ids change. An exact daemon byte receipt takes precedence. */
export function inheritedEvent(
  fold: Pick<FerretFold, 'spendFromOffset' | 'ownerCreatedAt'>,
  event: ContextEvent,
): boolean {
  if (fold.spendFromOffset !== undefined) return event.offset < fold.spendFromOffset;
  const birth = instant(fold.ownerCreatedAt);
  const at = instant(event.at);
  // Missing non-usage metadata never invents a fresh user turn. Usage itself refuses any uncertainty below.
  return birth === undefined || at === undefined || at < birth;
}

/** Determines usage ownership, or leaves a per-ferret refusal rather than plausible financial totals. */
export function inheritedCall(fold: FerretFold, event: Extract<ContextEvent, { kind: 'usage' }>): boolean {
  if (fold.spendFromOffset !== undefined) return inheritedEvent(fold, event);
  const at = instant(event.at);
  if (at === undefined) {
    fold.accountingDoubt = 'Usage is unknown: a request has no readable timestamp.';
    return false;
  }
  if (instant(fold.ownerCreatedAt) === undefined) {
    fold.accountingDoubt = 'Usage is unknown: the ferret has no readable original creation time.';
    return false;
  }
  const history = inheritedEvent(fold, event);
  if (history && fold.sawOwnedUsage) {
    fold.accountingDoubt = 'Usage is unknown: request timestamps cross backwards over the ferret’s creation time.';
    return false;
  }
  if (!history) fold.sawOwnedUsage = true;
  return history;
}
