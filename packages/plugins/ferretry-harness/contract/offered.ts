/**
 * THE gate: whether the Ferretry harness is OFFERED to a person yet (owner-lane decision with britnee). While `false`, the
 * harness's `discover()` / `runtime.detect()` answer "not found" with a sentence, so no setup lists it and no runtime is created
 * for it; the launch path itself is unchanged and fully tested by calling it directly. Flipping this one constant to `true` is
 * the whole switch: `ferretryHarness` takes it as the default of its `offered` dependency, so a test injects either value
 * without mutating anything.
 */
export const FERRETRY_HARNESS_OFFERED = false;

/** The one sentence a person reads while the harness is built in but not yet offered. */
export const FERRETRY_HARNESS_NOT_OFFERED =
  'The Ferretry harness is built in; the setup that creates its runtime is coming.';
