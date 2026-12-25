/**
 * "RESTART OUTDATED (N)": the press lives in the list's ⋯ menu (`restart-outdated-menu.tsx`), its answer in the page's own line
 * (`pageLines`), until dismissed: on a phone the drawer the list is in may be shut before the daemon answers.
 *
 * Why the list and not Settings: the mark that says a ferret is outdated is on the rows of this very list, so the action
 * sits beside the thing it fixes. It is offered only while something is outdated (or while it has an answer to show), so a
 * machine whose ferrets are all current carries nothing extra.
 *
 * It never restarts on its own: a person presses it. The daemon restarts the idle ferrets now and queues the busy ones for
 * their next idle moment — never forcing past what a ferret is running — and the line says which was which, in the same
 * halves `fy restart` prints.
 */
import { pageLines } from '@ferretry/app/ui';
import { useState } from 'react';
import type { ListedFerret, RestartRequest, RestartResult } from '../../../contract/index.ts';
import { OUTDATED_REQUEST, outdatedFerrets, restartSummary } from './outdated-model.ts';
import { useRestartOverlay } from './restart-overlay.ts';

export interface RestartOutdated {
  /** How many ferrets a press would act on (outdated, not already restarted or queued). */
  readonly count: number;
  readonly running: boolean;
  readonly press: () => void;
}

const failureMessage = (error: unknown): string =>
  error instanceof Error && error.message !== '' ? error.message : 'the daemon could not be reached';

/** The restart's state, kept once by the list so the menu that presses it and its count agree. */
export function useRestartOutdated(
  overlayKey: object | undefined,
  ferrets: readonly ListedFerret[] | null,
  onRestart: (request: RestartRequest) => Promise<RestartResult>,
  daemon: string | undefined,
): RestartOutdated {
  const [running, setRunning] = useState(false);
  const { overlay, record, clear } = useRestartOverlay(overlayKey);
  const count = outdatedFerrets(ferrets, overlay).length;

  const about = { daemon, act: 'restart-outdated' };

  const press = (): void => {
    setRunning(true);
    pageLines.drop(about);
    onRestart(OUTDATED_REQUEST).then(
      result => {
        record(result);
        setRunning(false);
        // Dismissing it is "seen": the marks go back to what the daemon says.
        pageLines.say(about, { kind: 'answer', says: restartSummary(result), stays: true, onDismiss: clear });
      },
      (error: unknown) => {
        setRunning(false);
        pageLines.say(about, {
          kind: 'refused',
          says: `Could not restart: ${failureMessage(error)}.`,
          onDismiss: clear,
        });
      },
    );
  };

  return { count, running, press };
}
