/**
 * WHAT THE "CLEAR NOW" ASK SHOWS, AND WHAT IT CHECKS. Pure: the page's words and comparisons, with no daemon and no clock.
 *
 * The daemon's sweep takes no list (`POST /v1/gc` is `{force}` only), so what is shown is held to what is done by the page:
 * the plan is read AGAIN at "Delete" and compared (`planKey`) with the one the person looked at; any difference deletes
 * nothing. The few milliseconds between that second read and the daemon's own re-plan stay open (declared in the PR).
 */
import type { ScratchEntry, ScratchPlanView } from '../contract/index.ts';

type Eligible = Extract<ScratchPlanView, { readonly eligible: true }>;

/** How many of the largest names the ask lists per ferret before "and N more". */
export const LARGEST_SHOWN = 5;

/** What the sweep never deletes (it counts them as failures): a link, `.git`, anything that is not a direct child. */
export const keptOnPurpose = (entry: ScratchEntry): boolean =>
  entry.kind === 'symlink' || entry.name === '.git' || entry.name.includes('/');

const whyKept = (entry: ScratchEntry): string =>
  entry.kind === 'symlink'
    ? 'a link, kept on purpose (Ferretry never deletes a link)'
    : 'kept on purpose (Ferretry never deletes .git)';

const eligibleOf = (plan: readonly ScratchPlanView[]): readonly Eligible[] =>
  plan.filter((each): each is Eligible => each.eligible);

export interface ConfirmRow {
  readonly ferret: string;
  readonly name: string;
  readonly directory: string;
  /** How many items (files and folders) the sweep will delete here (links and `.git` are not among them). */
  readonly files: number;
  readonly bytes: number;
  /** The largest names, biggest first. */
  readonly largest: readonly ScratchEntry[];
  /** Every name the sweep will delete here (the ask lists only `largest`; the report afterwards needs them all). */
  readonly names: readonly string[];
  /** How many more files than `largest` shows. */
  readonly more: number;
  /** The entries this sweep leaves, each with its reason. */
  readonly kept: readonly { readonly name: string; readonly why: string }[];
}

const bySize = (a: ScratchEntry, b: ScratchEntry): number => b.bytes - a.bytes || a.name.localeCompare(b.name);

/** The ferrets the sweep takes something from: one with nothing to delete (only a link or .git) is left out. */
export const confirmRows = (plan: readonly ScratchPlanView[]): readonly ConfirmRow[] =>
  eligibleOf(plan).flatMap(each => {
    const going = each.entries.filter(entry => !keptOnPurpose(entry)).sort(bySize);
    if (going.length === 0) return [];
    return [
      {
        ferret: each.ferret,
        name: each.name ?? each.ferret,
        directory: each.directory,
        files: going.length,
        bytes: going.reduce((sum, entry) => sum + entry.bytes, 0),
        largest: going.slice(0, LARGEST_SHOWN),
        names: going.map(entry => entry.name),
        more: Math.max(0, going.length - LARGEST_SHOWN),
        kept: each.entries.filter(keptOnPurpose).map(entry => ({ name: entry.name, why: whyKept(entry) })),
      },
    ];
  });

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

export const confirmTitle = (rows: readonly ConfirmRow[]): string =>
  `Delete the files of ${rows.length} stopped ${plural(rows.length, 'ferret', 'ferrets')}?`;

/** A folder is not a file: what goes is counted as items. */
export const itemsWords = (items: number): string => `${items} ${plural(items, 'item', 'items')}`;

/** What the eligible part of a plan IS, as one string: equal strings are the same list. */
export const planKey = (plan: readonly ScratchPlanView[]): string =>
  JSON.stringify(
    eligibleOf(plan)
      .map(each => ({
        ferret: each.ferret,
        directory: each.directory,
        bytes: each.bytes,
        entries: [...each.entries].sort((a, b) => a.name.localeCompare(b.name)).map(e => [e.name, e.bytes, e.kind]),
      }))
      .sort((a, b) => a.ferret.localeCompare(b.ferret)),
  );

export const CHANGED_NOTE = 'The list changed, look again. Nothing was deleted.';

export const EMPTY_NOTE = 'Only folders Ferretry made for ferrets, never your projects.';

export interface Left {
  readonly ferret: string;
  readonly directory: string;
  readonly name: string;
  readonly why: string;
}

/**
 * What is STILL THERE after a sweep, of what the person was shown: each entry of a shown ferret that the plan read afterwards
 * still holds, with the reason (a link and `.git` are kept on purpose; anything else could not be removed, or was not reached).
 */
export const leftAfter = (shown: readonly ConfirmRow[], plan: readonly ScratchPlanView[]): readonly Left[] => {
  const now = new Map(plan.map(each => [each.ferret as string, each] as const));
  const left: Left[] = [];
  for (const row of shown) {
    const after = now.get(row.ferret);
    if (after === undefined) continue;
    const present = new Set(after.entries.map(entry => entry.name));
    for (const name of row.names) {
      if (present.has(name))
        left.push({ ferret: row.name, directory: row.directory, name, why: 'could not be removed' });
    }
    for (const entry of row.kept) {
      if (present.has(entry.name))
        left.push({ ferret: row.name, directory: row.directory, name: entry.name, why: entry.why });
    }
  }
  return left;
};
