import { useAppHook } from '@ferretry/app';
import { AlertCircle } from 'lucide-react';
import { createElement, useCallback, useState } from 'react';
import {
  isProjectsNeedsSource,
  type ProjectNeed,
  PROJECTS_NEEDS_ASKS_HOOK,
  PROJECTS_NEEDS_CHECKS_HOOK,
} from '../../../contract/index.ts';
import { asksWords, checksWords, countedNeed, NO_NEEDS, type NeedsReading } from './needs-model.ts';

/**
 * THE "NEEDS YOU" STRIP (Projects design, "Project page"): this project's asks and red checks, one tap each to where they
 * are. Each count comes from the plugin that owns it, through its source hook: Projects reads no other plugin's store.
 * The sources draw nothing, so while none has answered, or all answered "nothing", the strip is not on the page.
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
  const reportAsks = useCallback(
    (need: ProjectNeed | null) => setReading(r => ({ ...r, asks: countedNeed(need) })),
    [],
  );
  const reportChecks = useCallback(
    (need: ProjectNeed | null) => setReading(r => ({ ...r, checks: countedNeed(need) })),
    [],
  );
  const sources = [
    ...(isProjectsNeedsSource(asks)
      ? [createElement(asks.source as never, { key: 'asks', project, daemon, report: reportAsks })]
      : []),
    ...(isProjectsNeedsSource(checks)
      ? [createElement(checks.source as never, { key: 'checks', project, daemon, report: reportChecks })]
      : []),
  ];
  const shown = [
    ...(reading.asks === null ? [] : [{ id: 'asks', words: asksWords(reading.asks.count), to: reading.asks.to }]),
    ...(reading.checks === null
      ? []
      : [{ id: 'checks', words: checksWords(reading.checks.count), to: reading.checks.to }]),
  ];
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
          {shown.map(item => (
            <button
              className="kt-btn min-h-[44px]"
              data-project-need={item.id}
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.to)}
            >
              {item.words}
            </button>
          ))}
        </nav>
      )}
    </>
  );
}
