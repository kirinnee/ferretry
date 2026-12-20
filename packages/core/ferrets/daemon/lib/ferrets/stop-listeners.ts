/**
 * Who hears a ferret's pane being let go, and why (the `ferret.stopping` moment, with its intent and launch). A feature
 * subscribes here instead of the composition root growing a wire, so adding a listener edits no shared file.
 *
 * A listener that throws never breaks or delays the stop it hears: it is called synchronously after the stop's own
 * announcement and its failure is swallowed (a listener is told a fact; it never decides one).
 */

import type { FerretId } from '../../../contract/index.ts';

export type StopIntentKind = 'stop' | 'replace' | 'ended';

export type StopListener = (ferret: FerretId, intent: StopIntentKind, launch: string | undefined) => void;

export class StopListeners {
  private readonly listeners: StopListener[] = [];

  /** Adds a listener; every later announcement reaches it, in the order listeners were added. */
  add(listener: StopListener): void {
    this.listeners.push(listener);
  }

  /** Tells every listener; one that throws is skipped and never reaches the caller. */
  tell(ferret: FerretId, intent: StopIntentKind, launch: string | undefined): void {
    for (const listener of this.listeners) {
      try {
        listener(ferret, intent, launch);
      } catch {
        // A listener's own failure is never the stop's.
      }
    }
  }
}
