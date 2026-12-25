import type { OwnerReachView } from '@ferretry/core-vault/contract';

/**
 * What Asks' one rule says of a ferret, as the phone approval reads it: nothing for the owner's own ferret (its push goes as ever), and for
 * one that works by itself the nearest live ferret above it BY ID, which is what `tell` takes. The rule's `lead` is the call name for the
 * sentence and `fy send`: a lead whose name is not its id would never be told by it. A rule that cannot be read is "by itself, nobody above".
 */
export function phoneReachOf(
  reach: OwnerReachView | undefined,
): { readonly lead?: string; readonly unreadable?: true } | undefined {
  if (reach?.allowed === true) return undefined;
  if (reach === undefined || reach.unreadable === true) return { unreadable: true };
  return reach.leadId === undefined ? {} : { lead: reach.leadId };
}
