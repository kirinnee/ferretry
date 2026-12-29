import type { FerretSummary } from '../../../contract/index.ts';
import { TERMINAL_STATUSES } from './display.ts';

export interface SessionFilter {
  /** Include stopped ferrets as well as live ones. */
  readonly all?: boolean;
  /** Only ferrets in this pack. */
  readonly pack?: string;
  /** Only ferrets started under this exact ownership label (`start --label`); not trimmed, as in v4. */
  readonly label?: string;
  /** Only ferrets that carry this tag. */
  readonly tag?: string;
}

export interface SessionSelection<View extends FerretSummary = FerretSummary> {
  readonly sessions: readonly View[];
  /** What to say when the selection is empty — states which filter emptied it. */
  readonly emptyMessage?: string;
}

/**
 * Applies the `ps` filters and explains an empty result. "Running" means "not stopped", the same semantic the fleet
 * counts use, so a ferret that is idle still shows without `--all`.
 */
export function selectSessions<View extends FerretSummary>(
  views: readonly View[],
  filter: SessionFilter = {},
): SessionSelection<View> {
  const labelled = filter.label === undefined ? views : views.filter(view => view.label === filter.label);
  const { tag } = filter;
  const tagged = tag === undefined ? labelled : labelled.filter(view => view.tags?.includes(tag) === true);
  const packed = filter.pack === undefined ? tagged : tagged.filter(view => view.pack === filter.pack);
  const sessions = filter.all === true ? packed : packed.filter(view => !TERMINAL_STATUSES.includes(view.state));
  if (sessions.length > 0) return { sessions };
  if (filter.label !== undefined && labelled.length === 0)
    return { sessions, emptyMessage: `no ferrets with label "${filter.label}"` };
  if (tag !== undefined && tagged.length === 0) return { sessions, emptyMessage: `no ferrets with the tag "${tag}"` };
  if (filter.pack !== undefined && packed.length === 0)
    return { sessions, emptyMessage: `no ferrets in pack "${filter.pack}"` };
  // Said with a number: after a restart of the computer every ferret is stopped, and an empty list looked as if they were lost.
  if (packed.length > 0)
    return {
      sessions,
      emptyMessage: `no running ferrets; ${packed.length === 1 ? '1 is' : `${packed.length} are`} stopped (use -a to show ${packed.length === 1 ? 'it' : 'them'})`,
    };
  return { sessions, emptyMessage: 'no ferrets' };
}
