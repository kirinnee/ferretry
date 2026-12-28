import { useAppHook } from '@ferretry/app';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { createElement, useCallback, useState } from 'react';
import {
  isProjectsNeedsSource,
  type ProjectNeedItem,
  type ProjectNeedReading,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
} from '../../../contract/index.ts';
import { useSilentFor } from './use-silent.ts';
import { type NeedKind, needItems, NO_NEEDS, type NeedsReading, sameReading } from './needs-model.ts';

/** How many things the strip names before "N more". */
const NEEDS_SHOWN = 4;

/**
 * THE "NEEDS YOU" STRIP (Projects design, "Project page"): what a person must do or what is broken on main, each thing by its NAME on its
 * own row with a sign and an arrow ("checkout: CI fails on main", "#118 needs your Yes to merge", "Tansy asks you"), and a press goes
 * there. At most four, then "3 more". No heading, and it is not on the page when nothing is wrong. Each source says which of four it is
 * (ready, failed, hidden, loading), so a read that failed never looks like "nothing": the strip is off the page only when every source it
 * has is ready and empty, or has not answered yet. The ferrets that ask come in from the Ferrets plugin (`extra`), named once here.
 */
export function NeedsStrip({
  daemon,
  project,
  onNavigate,
  extra = [],
}: {
  readonly daemon: string;
  readonly project: string;
  readonly onNavigate: (to: string) => void;
  /** Rows the page already knows (the ferrets that ask), after the sources' own. */
  readonly extra?: readonly ProjectNeedItem[];
}) {
  const asks = useAppHook(daemon, PROJECTS_NEEDS_ASKS_HOOK);
  const checks = useAppHook(daemon, PROJECTS_NEEDS_CHECKS_HOOK);
  const [reading, setReading] = useState<NeedsReading>(NO_NEEDS);
  const [all, setAll] = useState(false);
  // A report equal by value to the one held changes nothing (the same object back, so React draws nothing).
  const reportAsks = useCallback(
    (next: ProjectNeedReading) => setReading(r => (sameReading(r.asks, next) ? r : { ...r, asks: next })),
    [],
  );
  const reportChecks = useCallback(
    (next: ProjectNeedReading) => setReading(r => (sameReading(r.checks, next) ? r : { ...r, checks: next })),
    [],
  );
  const offered: readonly NeedKind[] = [
    ...(isProjectsNeedsSource(checks) ? (['checks'] as const) : []),
    ...(isProjectsNeedsSource(asks) ? (['asks'] as const) : []),
  ];
  const sources = [
    ...(isProjectsNeedsSource(asks)
      ? [createElement(asks.source as never, { key: 'asks', project, daemon, report: reportAsks })]
      : []),
    ...(isProjectsNeedsSource(checks)
      ? [createElement(checks.source as never, { key: 'checks', project, daemon, report: reportChecks })]
      : []),
  ];
  const shown = needItems(offered, reading, useSilentFor());
  const rows: readonly ProjectNeedItem[] = [
    ...shown.flatMap(item => [
      ...(item.rows ?? []),
      ...(item.button === undefined ? [] : [{ id: `${item.id}-count`, words: item.button.words, to: item.button.to }]),
    ]),
    ...extra,
  ];
  const notes = shown.flatMap(item => (item.note === undefined ? [] : [{ id: item.id, note: item.note }]));
  const visible = all ? rows : rows.slice(0, NEEDS_SHOWN);
  const more = !all && rows.length > NEEDS_SHOWN;
  // Two columns on a wide screen: an odd last thing takes both, so its arrow stands at the end of the strip and not in the middle.
  const total = visible.length + (more ? 1 : 0) + notes.length;
  const wide = (index: number): string => (index === total - 1 && total % 2 === 1 ? ' md:col-span-2' : '');
  return (
    <>
      {sources}
      {(rows.length > 0 || notes.length > 0) && (
        <nav
          aria-label="Needs you"
          className="grid min-w-0 rounded-panel border border-warn px-[16px] py-xs md:grid-cols-2 md:gap-x-panel"
          data-project-needs=""
        >
          {visible.map((row, index) => (
            <button
              className={`flex min-h-[44px] min-w-0 items-center gap-xs border-0 bg-transparent p-0 text-left text-ui text-fg${wide(index)}`}
              data-project-need={row.id}
              key={row.id}
              type="button"
              onClick={() => onNavigate(row.to)}
            >
              <AlertCircle
                aria-hidden="true"
                className={`shrink-0 ${row.id.startsWith('main-') ? 'text-err' : 'text-warn'}`}
                size={16}
              />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.words}</span>
              <ChevronRight aria-hidden="true" className="shrink-0 text-muted" size={16} />
            </button>
          ))}
          {more && (
            <button
              className={`flex min-h-[44px] items-center border-0 bg-transparent p-0 text-left text-meta text-muted underline${wide(visible.length)}`}
              data-project-needs-more=""
              type="button"
              onClick={() => setAll(true)}
            >
              {rows.length - NEEDS_SHOWN} more
            </button>
          )}
          {notes.map(({ id, note }, index) => (
            <span
              className={`min-h-[44px] self-center text-meta text-muted${wide(visible.length + (more ? 1 : 0) + index)}`}
              data-project-need-note={id}
              key={id}
              role="status"
            >
              {note}
            </span>
          ))}
        </nav>
      )}
    </>
  );
}
