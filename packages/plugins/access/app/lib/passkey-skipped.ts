import { useSyncExternalStore } from 'react';

/**
 * WHETHER A MACHINE IS A TEST INSTANCE THAT ASKS NO PASSKEY (docs/grants.md, "Test builds ask no passkey").
 *
 * A PER-MACHINE RUNTIME FACT, not a build flag. The app is one bundle that serves every machine, so it cannot know from how
 * it was built; the daemon says so on `GET /v1/health` (`testInstance`), the shell hands that reading to the passkey
 * provision as `skipsPasskey(daemon)`, and the provision leaves it here (the pattern of `holdPasskeyReach`). A try or preview
 * daemon never answers its device with `unlock_required` or a step-up refusal, so the app has no ceremony to run for THAT
 * machine; every other machine in the same app keeps asking exactly as it always did.
 *
 * Safe by construction: a daemon claiming to be a test instance can only stop THIS app from asking ITS own passkey, and the
 * daemon is the only one that enforces its own gate, so a lying daemon waives nothing it did not already control. Until a
 * machine's health is read it is NOT a test instance, so an unread machine asks as a real one does.
 */
export interface PasskeySkipSource {
  /** Whether this machine said it is a test instance. */
  readonly skips: (daemon: string) => boolean;
  /** Told when any machine's answer may have changed; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
}

let held: PasskeySkipSource | undefined;

/** Called once by the passkey provision with the shell's reading; a later provision replaces it. */
export function holdPasskeySkips(source: PasskeySkipSource | undefined): void {
  held = source;
}

/** Whether `daemon` is a test instance that asks no passkey; `false` for an unread or unknown machine. */
export function passkeysSkipped(daemon: string | undefined, source: PasskeySkipSource | undefined = held): boolean {
  return daemon !== undefined && source?.skips(daemon) === true;
}

// Subscribed to the source only when a component first draws (the shell's runtime exists by then, not when the provision is built).
const subscribe = (listener: () => void): (() => void) => held?.subscribe(listener) ?? (() => undefined);

/** The same answer for a component, redrawn when the machine's health lands. */
export function usePasskeysSkipped(daemon: string | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => passkeysSkipped(daemon),
    () => false,
  );
}
