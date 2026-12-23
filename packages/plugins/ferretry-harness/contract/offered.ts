/**
 * THE gate: whether the Ferretry harness is OFFERED to a person yet (owner-lane decision with britnee). While `false`, the
 * harness's `discover()` / `runtime.detect()` answer "not found" with a sentence, so no setup lists it and no runtime is created
 * for it, and every start is refused with the same sentence (by `start.decide`, and by the launch itself). Flipping this one constant to `true` is
 * the whole switch: `ferretryHarness` takes it as the default of its `offered` dependency, so a test injects either value
 * without mutating anything.
 *
 * `false` since 2026-12-23: the agent's shell acts with the owner's rights. It goes back to `true` with that fix.
 */
export const FERRETRY_HARNESS_OFFERED: boolean = false;

/** The one sentence a person reads while the harness is built in but not offered. */
export const FERRETRY_HARNESS_NOT_OFFERED =
  'Ferretry’s own agent is paused until its safety fix lands. Use Claude Code or Codex';
