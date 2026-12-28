/**
 * THE ITEM THAT IS THE YES TO A PLAN (or to a design): the Board raises it for ONE version of one task, under a raise key that names both
 * (`board.spec:F12:v4`, `board.design:F12:v2`, and `…:after-A9` for a later item of the same version). Its Approve IS the approval of the task,
 * so its page must know which text the yes is for. It is told by who raised it and that key, never by its words. PURE.
 */

import type { SpecSeen } from '../../contract/slots.ts';
import type { ItemTab } from './item-page.ts';

export interface PlanAsk {
  readonly kind: 'spec' | 'design';
  readonly task: string;
  readonly version: number;
}

const KEY = /^board\.(spec|design):([BFIC][1-9][0-9]*):v([1-9][0-9]*)(?::after-A[1-9][0-9]*)?$/u;

export const planAskOf = (
  ask: { readonly raiser?: string | undefined; readonly raiseKey?: string | undefined } | undefined,
): PlanAsk | undefined => {
  if (ask?.raiser !== 'board' || ask.raiseKey === undefined) return undefined;
  const [, kind, task, version] = KEY.exec(ask.raiseKey) ?? [];
  return task === undefined
    ? undefined
    : { kind: kind === 'design' ? 'design' : 'spec', task, version: Number(version) };
};

/** The option of such an item that says the yes (`SPEC_APPROVE`). "Change it" and "Not now" are never held back: they start nothing. */
export const PLAN_YES = 'approve';

/**
 * What stands in the tab: `panel`, the Board's own view of the document, or `copy`, the text the item was raised with. The item's own text is
 * always there and is always the version asked about, so it stands wherever the Board's view cannot show THAT version.
 */
export type PlanShown =
  | { readonly by: 'panel'; readonly seen: SpecSeen | undefined }
  | { readonly by: 'copy'; readonly newest?: number };

/**
 * The first text the panel names decides: another version than the one asked about is never shown over this item's buttons as if it were it.
 * An item of a DESIGN holds no text of its own, so there is nothing to give way to: the Board's view stays, with its own "Reading" and "Try again",
 * and the yes waits for the very version there. What it said last still tells of a newer version.
 */
export const planShown = (plan: PlanAsk, before: PlanShown, seen: SpecSeen | null): PlanShown => {
  if (plan.kind === 'design') {
    if (seen !== null) return { by: 'panel', seen };
    const last = before.by === 'panel' ? before.seen : undefined;
    return { by: 'panel', seen: last === undefined ? undefined : { ...last, whole: false } };
  }
  if (before.by === 'copy') return seen === null ? before : { by: 'copy', newest: seen.newest };
  if (seen === null) return { by: 'copy' };
  if (before.seen === undefined && seen.version !== plan.version) return { by: 'copy', newest: seen.newest };
  return { by: 'panel', seen };
};

/** The version that took this one's place, as far as this page knows. */
export const newerThan = (plan: PlanAsk, shown: PlanShown): number | undefined => {
  const newest = shown.by === 'copy' ? shown.newest : shown.seen?.newest;
  return newest !== undefined && newest > plan.version ? newest : undefined;
};

/** The pages of an item's own copy of its document: the first has the plain id, a long one goes on in `plan-2` and so on. */
export const isPlanCopy = (tab: ItemTab): boolean =>
  tab.kind === 'own' && /^(?:plan|spec|design)(?:-[0-9]+)?$/u.test(tab.id);

/**
 * Whether the yes can be pressed: the text it is for stands on the screen whole (`copyStands`: the item's own copy does), and it is still the one that waits. The machine asks the second again, for
 * the version in the item's key, so a yes that comes too late is refused there.
 */
export const planCanBeApproved = (plan: PlanAsk, shown: PlanShown, copyStands: boolean): boolean =>
  newerThan(plan, shown) === undefined &&
  (shown.by === 'copy' ? copyStands : shown.seen?.version === plan.version && shown.seen.whole);
