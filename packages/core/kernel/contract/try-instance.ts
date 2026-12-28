/**
 * THE TEST-BUILD FACT: whether THIS build is a test instance, and the rules such a build must keep to be allowed to run at
 * all. There are exactly two kinds: a per-pull-request TRY instance (`scripts/local/try/`) and the owner's 5.0 PREVIEW
 * (the default hosted app address, his `fy5` test install on port 7457). One define and one origin check ({@link testInstanceKind}) tell them apart.
 *
 * A BUILD-TIME FACT, like the hosted app's origin. `__FY_TRY_INSTANCE__` is a build define; ONLY a test build sets it
 * (`scripts/ci/hosted-app-origin.sh --defines`, asked for by `fy-try`'s in-container compile and the preview's own daemon compile,
 * and only on one of the two test origins). Nothing defines it in a
 * release, a Nix build, a source run or a test, so every one of those reads `false`. No file, environment variable or route can turn it on: it is compiled in or it is not.
 *
 * What it changes, and nothing else: a pairing code lives two hours instead of two minutes
 * (`pairingCodeTtlSeconds`), and the daemon says on `GET /v1/health` (`testInstance`, `tryInstance`) that it is a test build. THE APP IS NEVER A TEST BUILD: it is one bundle
 * for every machine, so it reads that answer PER MACHINE to draw the red banner and to skip the passkey prompts for THAT machine alone.
 * What keeps it off a real install: {@link tryBootRefusal} (the daemon refuses to boot unless it is a fy-try container
 * on a try port with a try origin, or the preview on its own origin, port and marker) and `scripts/validate/try-instance.sh` (no release route can set the define).
 */

import { DEFAULT_HOSTED_APP_ORIGIN } from './hosted-app.ts';

/** The build define; absent in every build but a test build (try or preview). */
declare const __FY_TRY_INSTANCE__: boolean | undefined;

/** Whether the compiled define is exactly `true`. Anything else (absent, a string, `1`) is not a try build. */
export function tryInstanceBuild(compiled: unknown): boolean {
  return compiled === true;
}

/** Whether THIS build is a try build. */
export const TRY_INSTANCE: boolean = tryInstanceBuild(
  typeof __FY_TRY_INSTANCE__ === 'undefined' ? undefined : __FY_TRY_INSTANCE__,
);

/** The only hosted-app origins a try build may carry: one per pull request (the build script allows 1 to 7 digits). */
export const TRY_ORIGIN_PATTERN = /^https:\/\/try-pr-([1-9][0-9]{0,6})\.ferretry-try\.pages\.dev$/u;

/**
 * The 5.0 PREVIEW's port and unit marker, and its origin: Ferretry 5's one address (the default), since the app address is no longer a
 * test slot. A test build is known by its SWITCH (`__FY_TRY_INSTANCE__`), never by this address alone: the same address is a real build
 * without it. The owner's `fy5` test install (a second test-build shape).
 */
export const PREVIEW_ORIGIN: string = DEFAULT_HOSTED_APP_ORIGIN;
export const PREVIEW_PORT = 7457;
/** The one environment marker the preview's unit sets (`FY_PREVIEW_INSTANCE=1`); a preview build refuses to boot without it. */
export const PREVIEW_MARKER_NAME = 'FY_PREVIEW_INSTANCE';

/** The two kinds of test build: a per-pull-request try instance, or the owner's 5.0 preview. */
export type TestInstanceKind = 'try' | 'preview';

/**
 * THE ONE ORIGIN CHECK: which kind of test build an origin names, or `undefined` when it names neither (so no test build may
 * carry it). The boot guard, the banner and `scripts/ci/hosted-app-origin.sh` (which holds the same two shapes in shell) all ask this.
 */
export function testInstanceKind(origin: string): TestInstanceKind | undefined {
  if (origin === PREVIEW_ORIGIN) return 'preview';
  return TRY_ORIGIN_PATTERN.test(origin) ? 'try' : undefined;
}

/** The pull request a try origin names, or `undefined` when the origin is not a try origin. */
export function tryPullRequest(origin: string): number | undefined {
  const match = TRY_ORIGIN_PATTERN.exec(origin);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The ports `fy-try` gives its three slots (`7600 + slot`), and the slots themselves. */
export const TRY_PORTS = [7600, 7601, 7602] as const;
export const TRY_SLOT_COUNT = TRY_PORTS.length;

/** What a test build checks about where it runs. */
export interface TryBootFacts {
  /** The hosted-app origin compiled into this build. */
  readonly origin: string;
  /** The port the daemon is about to listen on. */
  readonly port: number;
  /** `FY_TRY_SLOT`, as the container's environment gave it (`fy-try` sets it on every container it starts). */
  readonly slot: string | undefined;
  /** `FY_PREVIEW_INSTANCE`, as the preview's unit gave it. */
  readonly preview: string | undefined;
}

/**
 * Why a test build must NOT start here, or `undefined` when it may. Pure: a non-test build never calls it.
 *
 * Exactly two shapes boot. TRY: a try origin, a try port, and `FY_TRY_SLOT` 0 to 2 (a fy-try fact and not `FY_HOME` under
 * `~/.fy-try`, because inside the container `FY_HOME` is the ordinary `~/.ferretry`). PREVIEW: exactly the preview origin, exactly
 * port 7457 and `FY_PREVIEW_INSTANCE=1`. Every wrong field is named; any other origin names both shapes.
 */
export function tryBootRefusal(facts: TryBootFacts): string | undefined {
  const problems: string[] = [];
  const kind = testInstanceKind(facts.origin);
  if (kind === undefined)
    problems.push(
      `its hosted app origin is ${facts.origin}, not a try-pr-<n>.ferretry-try.pages.dev one or ${PREVIEW_ORIGIN}`,
    );
  if (kind === 'preview') {
    if (facts.port !== PREVIEW_PORT) problems.push(`its port is ${facts.port}, not ${PREVIEW_PORT}`);
    if (facts.preview !== '1') problems.push(`it is not running as the preview (${PREVIEW_MARKER_NAME} is not 1)`);
  } else if (kind === 'try') {
    if (!(TRY_PORTS as readonly number[]).includes(facts.port))
      problems.push(`its port is ${facts.port}, not one of ${TRY_PORTS.join(', ')}`);
    if (facts.slot === undefined || !/^[0-2]$/u.test(facts.slot))
      problems.push('it is not running as a fy-try instance (FY_TRY_SLOT is not 0, 1 or 2)');
  }
  if (problems.length === 0) return undefined;
  const what =
    kind === 'preview'
      ? 'PREVIEW build (a test instance that asks no passkey)'
      : 'TEST build (pairing codes last two hours and no passkey is asked)';
  return `this is a ${what} and it refuses to start: ${problems.join('; ')}. A test build runs only in a fy-try container or as the 5.0 preview on port ${PREVIEW_PORT}; install a release build to run Ferretry for real.`;
}

/** The pull request a try BUILD belongs to, for the daemon to report; `undefined` for every other build. */
export function tryInstancePullRequest(tryBuild: boolean, origin: string): number | undefined {
  return tryBuild ? tryPullRequest(origin) : undefined;
}

/**
 * NO PASSKEY IN A TRY BUILD (owner decision, 2026-12-11: "a no-passkey mode for testing"). A try instance has no passkey to ask
 * for, so a paired device is treated as unlocked and stepped up for every use and configure act: Gate's admission asks no
 * ceremony and the app draws no passkey prompt, offer or setup step. Grants still apply exactly as before. It is the
 * compile-time fact {@link TRY_INSTANCE} and nothing else, so in every other build it is `false` and the branches it guards are
 * dead; {@link tryBootRefusal} keeps such a build off a real install. What each skipped act leaves in the audit log is this reason.
 */
export const PASSKEY_SKIPPED_REASON = 'passkey skipped: test build';
