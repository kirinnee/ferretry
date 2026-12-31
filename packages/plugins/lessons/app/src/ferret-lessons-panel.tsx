/**
 * LESSONS IN A FERRET'S TOOLBAR: "Passive lessons" (a switch) and "Scan this ferret for lessons…".
 *
 * The switch only decides whether the ferret is INSTRUCTED to file lessons. Switching a running ferret
 * re-instructs it with a queued message that costs it one turn; the daemon's own note says so, on
 * the page's own line (`pageLines`). An answer that got lost is looked up again, and what is true is said (`pressMode`).
 * A first reading that failed says so and can be asked for again. The scan opens the same dialog as the Lessons screen,
 * scoped to this ferret — estimate first, and nothing runs until Start.
 */

import { GraduationCap, ScanSearch } from 'lucide-react';
import { useState } from 'react';
import { ActionButton, Button, pageLines } from '@ferretry/app/ui';
import { plainReading, pressedLine, pressMode } from '@ferretry/plugin-conversation/contract';
import type { LessonsScanScope } from '../../contract/index.ts';
import { type LessonsConnection, useLessonsFerrets } from './api.ts';
import { usePassiveLessons } from './passive.tsx';
import { ScanDialog } from './scan-dialog.tsx';
import { useLessonsScan } from './use-scan.ts';

export interface FerretLessonsPanelProps {
  readonly connection: LessonsConnection;
  /** The ferret the toolbar is for. */
  readonly ferretId: string;
  /** "View in Lessons" after a scan: the host takes the reader to the screen. */
  readonly onViewLessons?: () => void;
  /** Test seam: how often an open scan dialog re-reads a running scan. */
  readonly scanPollMs?: number;
}

export function FerretLessonsPanel({
  connection,
  ferretId,
  onViewLessons,
  scanPollMs,
}: FerretLessonsPanelProps) {
  const lessons = usePassiveLessons(connection);
  const toggle = async (next: boolean): Promise<void> => {
    const about = { daemon: connection.daemon, ferret: ferretId, act: 'passive-lessons' };
    pageLines.drop(about);
    const pressed = await pressMode('Passive lessons', next, {
      are: true,
      write: async () => {
        const { lessons: stands, reinstructed, note } = await lessons.set(ferretId, next);
        return { ferret: ferretId, enabled: stands.passive, restartRequired: !reinstructed, note };
      },
      read: async () => plainReading('Passive lessons', await lessons.look(ferretId), true),
    });
    pageLines.say(about, pressedLine(pressed));
  };
  const [scanScope, setScanScope] = useState<LessonsScanScope | null>(null);
  const known = lessons.records !== null;
  const on = lessons.passive.has(ferretId);

  return (
    <div className="flex min-w-0 flex-col gap-2" data-ferret-lessons="">
      <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-ui">
        <input
          type="checkbox"
          role="switch"
          aria-checked={on}
          checked={on}
          disabled={!known}
          onChange={event => void toggle(event.target.checked)}
        />
        <GraduationCap size={15} aria-hidden="true" />
        Passive lessons
        <span className="text-meta text-muted">
          {known ? (on ? 'On' : 'Off') : lessons.unavailable ? 'Could not read it' : ''}
        </span>
      </label>
      {lessons.unavailable ? (
        <ActionButton
          className="min-h-[44px] self-start"
          data-lessons-again=""
          onAction={async () => await lessons.look(ferretId).catch(() => undefined)}
        >
          Try again
        </ActionButton>
      ) : null}
      <Button
        className="min-h-[44px] items-center gap-1.5"
        onClick={() => setScanScope({ kind: 'ferrets', ferretIds: [ferretId] })}
      >
        <ScanSearch size={15} aria-hidden="true" />
        Scan this ferret for lessons…
      </Button>
      {scanScope !== null && (
        <FerretScanHost
          connection={connection}
          scope={scanScope}
          onClose={() => setScanScope(null)}
          onView={() => {
            setScanScope(null);
            onViewLessons?.();
          }}
          passive={lessons.passive}
          pollMs={scanPollMs}
        />
      )}
    </div>
  );
}

/**
 * Mounted only while the dialog is open, so a ferret's toolbar reads neither scans it never shows nor the directory of ferrets, which on a
 * machine with thousands of them is the longest answer by far and held up every other line of the options.
 */
function FerretScanHost({
  connection,
  scope,
  onClose,
  onView,
  passive,
  pollMs,
}: {
  readonly connection: LessonsConnection;
  readonly scope: LessonsScanScope;
  readonly onClose: () => void;
  readonly onView: () => void;
  readonly passive: ReadonlySet<string>;
  readonly pollMs: number | undefined;
}) {
  const control = useLessonsScan(connection, pollMs);
  const ferrets = useLessonsFerrets(connection);
  return (
    <ScanDialog
      connection={connection}
      control={control}
      initialScope={scope}
      onClose={onClose}
      onView={onView}
      ferrets={ferrets}
      passive={passive}
    />
  );
}
