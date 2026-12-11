import { TRY_INSTANCE } from '@ferretry/kernel/contract';

/**
 * WHETHER THIS APP IS A TEST BUILD THAT ASKS NO PASSKEY (docs/grants.md, "Test builds (try + preview)").
 *
 * The compile-time test-build fact (`TRY_INSTANCE`), read once here: in every other build it is `false`, so each prompt, offer
 * and nudge that asks it is exactly what it always was. The daemon never answers a test build's device with
 * `unlock_required` or a step-up refusal for a use or configure act, so the app has no ceremony to run; this module is what
 * keeps the REST of the app's passkey surfaces quiet too (the first-passkey offer after pairing, the reminder, the setup step,
 * a prompt for an act that still needs a fresh proof). Every reader takes the flag as a defaulted argument, so a suite can
 * say either answer without a second build.
 */
export const passkeysSkipped = (compiled: boolean = TRY_INSTANCE): boolean => compiled;
