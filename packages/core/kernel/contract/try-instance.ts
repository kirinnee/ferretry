/**
 * THE TRY-INSTANCE FACT: whether THIS build is a per-pull-request test instance (`scripts/local/try/`).
 *
 * A BUILD-TIME FACT, like the hosted app's origin. `__FY_TRY_INSTANCE__` is a build define; ONLY the try build sets it
 * (`scripts/ci/hosted-app-origin.sh --defines`, asked for by `fy-try`'s in-container compile and by `pwa-pages-try.yaml`).
 * Nothing defines it in a release, a preview, a Nix build, a source run or a test, so every one of those reads `false`.
 * No file, environment variable or route can turn it on: it is compiled in or it is not.
 *
 * What it changes here, and nothing else: a paired device is never asked for a passkey ((see `docs/grants.md`, "Test builds ask no passkey")).
 */

/** The build define; absent in every build but a try build. */
declare const __FY_TRY_INSTANCE__: boolean | undefined;

/** Whether the compiled define is exactly `true`. Anything else (absent, a string, `1`) is not a try build. */
export function tryInstanceBuild(compiled: unknown): boolean {
  return compiled === true;
}

/** Whether THIS build is a try build. */
export const TRY_INSTANCE: boolean = tryInstanceBuild(
  typeof __FY_TRY_INSTANCE__ === 'undefined' ? undefined : __FY_TRY_INSTANCE__,
);

/**
 * NO PASSKEY IN A TRY BUILD (owner decision, 2026-12-11: "a no-passkey mode for testing"). A try instance has no passkey to ask
 * for, so a paired device is treated as unlocked and stepped up for every use and configure act: Gate's admission asks no
 * ceremony and the app draws no passkey prompt, offer or setup step. Grants still apply exactly as before. It is this
 * compile-time fact and nothing else, so in every other build it is `false` and the branches it guards are dead. What each
 * skipped act leaves in the audit log is {@link PASSKEY_SKIPPED_REASON}.
 */
export const PASSKEY_SKIPPED_REASON = 'passkey skipped: test build';
