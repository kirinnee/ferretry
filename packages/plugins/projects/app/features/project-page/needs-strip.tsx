import { useAppHook } from '@ferretry/app';
import { AlertCircle } from 'lucide-react';
import { createElement, useCallback, useState } from 'react';
import {
  isProjectsNeedsSource,
  type ProjectNeedReading,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
} from '../../../contract/index.ts';
import { type NeedKind, needItems, NO_NEEDS, type NeedsReading, sameReading } from './needs-model.ts';

/**
 * THE "NEEDS YOU" STRIP (Projects design, "Project page"): this project's asks and red checks, one tap each to where they
 * are. Each count comes from the plugin that owns it, through its source hook: Projects reads no other plugin's store.
 * Every source says which of four it is (ready, failed, hidden, loading), so a read that failed never looks like "nothing":
 * the strip is off the page only when every source it has is ready and zero.
 */
export function NeedsStrip({
  daemon,
  project,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: string;
  readonly onNavigate: (to: string) => void;
}) {
  const asks = useAppHook(daemon, PROJECTS_NEEDS_ASKS_HOOK);
  const checks = useAppHook(daemon, PROJECTS_NEEDS_CHECKS_HOOK);
  const [reading, setReading] = useState<NeedsReading>(NO_NEEDS);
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
    ...(isProjectsNeedsSource(asks) ? (['asks'] as const) : []),
    ...(isProjectsNeedsSource(checks) ? (['checks'] as const) : []),
  ];
  const sources = [
    ...(isProjectsNeedsSource(asks)
      ? [createElement(asks.source as never, { key: 'asks', project, daemon, report: reportAsks })]
      : []),
    ...(isProjectsNeedsSource(checks)
      ? [createElement(checks.source as never, { key: 'checks', project, daemon, report: reportChecks })]
      : []),
  ];
  const shown = needItems(offered, reading);
  return (
    <>
      {sources}
      {shown.length > 0 && (
        <nav
          aria-label="Needs you"
          className="kt-panel flex flex-wrap items-center gap-sm p-panel"
          data-project-needs=""
        >
          <span className="flex items-center gap-xs text-ui font-semibold text-fg">
            <AlertCircle size={16} aria-hidden="true" className="text-warn" />
            Needs you
          </span>
          {shown.map(({ id, button, note }) => (
            <span className="flex flex-wrap items-center gap-xs" key={id}>
              {button !== undefined && (
                <button
                  className="kt-btn min-h-[44px]"
                  data-project-need={id}
                  type="button"
                  onClick={() => onNavigate(button.to)}
                >
                  {button.words}
                </button>
              )}
              {note !== undefined && (
                <span className="text-meta text-muted" data-project-need-note={id} role="status">
                  {note}
                </span>
              )}
            </span>
          ))}
        </nav>
      )}
    </>
  );
}
