/**
 * THIS BUILD'S STAMP: the unix time, in seconds, of the commit it was built from. Two builds with the same version
 * number (every 5.0 preview is `5.0.0`) are told apart, and ordered, by it: the daemon says it on `GET /v1/health` and
 * the app compares it with its own (`remedyFor`).
 *
 * A BUILD-TIME FACT, like the hosted app's origin. `__FY_BUILD_TIME__` is a build define that both the app build
 * (`packages/app/vite.config.ts`) and the daemon compile (`scripts/release/compile-executable.ts`) take from the one
 * script, `scripts/ci/build-time.sh`. A source run and a test define nothing and read `0`: older than every real build.
 */

/** The build define; absent in a source run and a test. */
declare const __FY_BUILD_TIME__: number | undefined;

/** The stamp of THIS build, or `0` when none was defined. */
export const BUILD_TIME: number = typeof __FY_BUILD_TIME__ === 'number' ? __FY_BUILD_TIME__ : 0;
