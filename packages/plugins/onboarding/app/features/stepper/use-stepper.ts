/**
 * THE STEPPER'S STATE FOR ONE MACHINE: remembered facts at first (so a reload draws at once), the machine's own answers
 * folded in one fact at a time as each settles, a fresh batch only when a step changed on the machine, the person comes
 * back to the tab, or the machine locks or unlocks. No timer.
 *
 * ONLY THE LATEST BATCH COUNTS: starting a batch aborts the one before it, and an aborted batch is never heard again, so
 * an older answer (a locked read) can never overwrite a newer one (the same read after the unlock).
 *
 * WHEN IT READS NOTHING: a stepper that can never draw is not asked for. (1) SKIPPED on this device: it can never be visible
 * again, so nothing is read, not on opening, not on return, not when a step changes. (2) Every step is already DONE in the
 * facts this device holds and the machine is not locked: nothing is read on opening or on return to the tab, because nothing
 * is left to find out; `OnboardingChanged` still starts a batch, so a machine set up again shows it. A fact that is only
 * `'locked'` or unknown never counts as done, so a machine that locks reads (its `locked` flag is part of the rule) and one
 * that is not known to be finished reads as it always did. A passkey removed later is not noticed here: the computer's first
 * page has its own line, "Add a passkey", for that. A step still open is read as before.
 *
 * WHEN IT SHOWS: only while a step is open. A machine that is already set up shows nothing at all, whatever this device
 * remembers; "This machine is set up" is said only to a device that saw the stepper open and then saw the last step done.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { OnboardingChanged } from '../../../contract/index.ts';
import { readStepperFacts } from './stepper-facts.ts';
import {
  allDone,
  deriveSteps,
  hasKnownOpenStep,
  hasOpenStep,
  holdsPage,
  type StepperFacts,
  type StepperStep,
  UNKNOWN_FACTS,
  withFact,
} from './stepper-model.ts';
import { browserStepperStorage, readStepperMemory, type StepperStorage, writeStepperMemory } from './stepper-memory.ts';

export interface StepperReading {
  /** `undefined` until something is known (nothing remembered, nothing read): nothing is drawn, so nothing pops in. */
  readonly steps: readonly StepperStep[] | undefined;
  /** Whether the stepper should be on screen at all. */
  readonly visible: boolean;
  readonly dismiss: () => void;
  /** Whether the steps hold the machine's page ALONE (the setup hold): only while Setup itself is open and on screen. */
  readonly holds: boolean;
  /** "Skip for now": puts the rail away on this device, and lets the rest of the machine's page show. */
  readonly skip: () => void;
}

export function useStepper(
  client: Pick<PluginClient, 'call' | 'subscribe'>,
  daemon: string,
  locked: boolean,
  storage: () => StepperStorage | undefined = browserStepperStorage,
  /** The machine asks no passkey (a test instance says so on its health): the rail has no Passkey step. */
  skipsPasskey = false,
): StepperReading {
  const remembered = useMemo(() => readStepperMemory(storage(), daemon), [storage, daemon]);
  const [facts, setFacts] = useState<StepperFacts | undefined>(remembered?.facts);
  const [dismissed, setDismissed] = useState(remembered?.dismissed ?? false);
  const [seenOpen, setSeenOpen] = useState(remembered?.seenOpen ?? false);
  const [skipped, setSkipped] = useState(remembered?.skipped ?? false);

  // Nothing is left to find out: every step is known done and the machine is not waiting for an unlock. Held in a ref so the
  // reads that come later (the tab coming back) see the facts as they are THEN, without the effect starting over on each fact.
  const finished = useRef(false);
  finished.current = !locked && facts !== undefined && allDone(deriveSteps(facts, skipsPasskey));

  useEffect(() => {
    // Put away on this device: it can never be visible again, so it asks for nothing at all.
    if (skipped) return undefined;
    let batch: AbortController | undefined;
    const read = (): void => {
      batch?.abort();
      const mine = new AbortController();
      batch = mine;
      void readStepperFacts(client, locked, mine.signal, (key, fact) => {
        if (!mine.signal.aborted) setFacts(known => withFact(known ?? UNKNOWN_FACTS, key, fact));
      });
    };
    if (!finished.current) read();
    // A step that changed on the machine always starts a batch: a machine set up again shows its rail.
    const stopSteps = (client as PluginClient).subscribe(OnboardingChanged, read);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible' && !finished.current) read();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      batch?.abort();
      stopSteps();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [client, locked, skipped]); // an unlock changes the passkey fact with no step changing on the machine

  const steps = useMemo(
    () => (facts === undefined ? undefined : deriveSteps(facts, skipsPasskey)),
    [facts, skipsPasskey],
  );
  // A step opening again ends an old dismissal: the stepper has something to say.
  const open = steps !== undefined && hasOpenStep(steps);
  // "Seen open" is earned by work the machine said is not done; an Unlock card alone is not work (after the unlock a
  // machine that was already set up must show nothing, not a "set up" card for something this device never saw).
  const knownOpen = steps !== undefined && hasKnownOpenStep(steps);
  useEffect(() => {
    if (facts === undefined) return;
    const effective = open ? false : dismissed;
    if (open && dismissed) setDismissed(false);
    if (knownOpen && !seenOpen) setSeenOpen(true);
    writeStepperMemory(storage(), daemon, {
      facts,
      dismissed: effective,
      seenOpen: seenOpen || knownOpen,
      ...(skipped ? { skipped: true } : {}),
    });
  }, [facts, dismissed, open, knownOpen, seenOpen, skipped, storage, daemon]);

  const dismiss = useCallback(() => setDismissed(true), []);
  const skip = useCallback(() => setSkipped(true), []);
  const visible = !skipped && steps !== undefined && (open || (allDone(steps) && seenOpen && !dismissed));
  return { steps, visible, dismiss, holds: visible && steps !== undefined && holdsPage(steps), skip };
}
