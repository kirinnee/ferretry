/**
 * Which ferrets truly need a restart, and how the list says so (docs/launch-settings.md, "Restart only when it is needed").
 *
 * The daemon decides: a summary carries `outdated` only while a restart alone can apply something (the harness it runs was
 * upgraded, or a launch setting the person changed), and the daemon says WHY in words. A Ferretry build rewording its own
 * instructions never marks a ferret. The page never recomputes that; it counts the marks and shows the daemon's words.
 */
import type { ListedFerret, RestartRequest, RestartResult } from '../../../contract/index.ts';
import { isStopped } from '../list/list-model.ts';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A ferret that is still live and needs a restart for a reason the daemon gave: the ones a restart can fix. */
export const isOutdated = (ferret: ListedFerret): boolean => ferret.outdated !== undefined && !isStopped(ferret);

/** The reasons, as the daemon worded them: "Claude Code was upgraded (2.1.4 → 2.1.9); model changed to sonnet". */
const outdatedReasonWords = (ferret: ListedFerret): string =>
  (ferret.outdated?.reasons ?? []).map(reason => reason.words).join('; ');

/** The mark's tooltip and accessible name: why a restart is needed. */
export const outdatedLabel = (ferret: ListedFerret): string => {
  const why = outdatedReasonWords(ferret);
  return `Needs a restart${why === '' ? '' : `: ${why}`}`;
};

/** The ferrets "Restart outdated" would act on: outdated, and not already restarted or queued by the press the page remembers. */
export const outdatedFerrets = (
  ferrets: readonly ListedFerret[] | null,
  overlay?: { readonly restarted: ReadonlySet<string>; readonly queued: ReadonlySet<string> },
): readonly ListedFerret[] =>
  (ferrets ?? []).filter(
    ferret =>
      isOutdated(ferret) && !(overlay?.restarted.has(ferret.id) ?? false) && !(overlay?.queued.has(ferret.id) ?? false),
  );

/** The menu row's label: the count it will act on. */
export const restartButtonLabel = (count: number): string => `Restart outdated (${count})`;

/** The request the press sends: only what is outdated, never every ferret. */
export const OUTDATED_REQUEST: RestartRequest = { scope: 'outdated' };

/** What the restart did, as the halves a person cares about: restarted now, waiting for an idle moment, failed. */
export const restartSummary = (result: RestartResult): string => {
  const parts = [
    result.restarted.length === 0 ? '' : `${plural(result.restarted.length, 'ferret')} restarted now`,
    result.queued.length === 0 ? '' : `${plural(result.queued.length, 'ferret')} queued for their next idle moment`,
    result.failed.length === 0 ? '' : `${plural(result.failed.length, 'restart')} failed`,
  ].filter(part => part !== '');
  return parts.length === 0 ? 'Nothing needed restarting.' : `${parts.join(', ')}.`;
};
