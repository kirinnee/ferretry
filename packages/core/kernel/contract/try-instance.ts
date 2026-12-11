/**
 * THE TRY-INSTANCE FACT: whether THIS build is a per-pull-request test instance (`scripts/local/try/`), and the rules
 * such a build must keep to be allowed to run at all.
 *
 * A BUILD-TIME FACT, like the hosted app's origin. `__FY_TRY_INSTANCE__` is a build define; ONLY the try build sets it
 * (`scripts/ci/hosted-app-origin.sh --defines`, asked for by `fy-try`'s in-container compile and by
 * `pwa-pages-try.yaml`). Nothing defines it in a release, a preview, a Nix build, a source run or a test, so every one of
 * those reads `false`. No file, environment variable or route can turn it on: it is compiled in or it is not.
 *
 * What it changes, and nothing else: a pairing code lives two hours instead of two minutes
 * (`pairingCodeTtlSeconds`), the daemon says on `GET /v1/health` that it is a try build, the app shows a red banner.
 * What keeps it off a real install: {@link tryBootRefusal} (the daemon refuses to boot unless it is a fy-try container
 * on a try port with a try origin) and `scripts/validate/try-instance.sh` (no release route can set the define).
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

/** The only hosted-app origins a try build may carry: one per pull request (the build script allows 1 to 7 digits). */
export const TRY_ORIGIN_PATTERN = /^https:\/\/try-pr-([1-9][0-9]{0,6})\.ferretry-try\.pages\.dev$/u;

/** The pull request a try origin names, or `undefined` when the origin is not a try origin. */
export function tryPullRequest(origin: string): number | undefined {
  const match = TRY_ORIGIN_PATTERN.exec(origin);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** The ports `fy-try` gives its three slots (`7600 + slot`), and the slots themselves. */
export const TRY_PORTS = [7600, 7601, 7602] as const;
export const TRY_SLOT_COUNT = TRY_PORTS.length;

/** What a try build checks about where it runs. */
export interface TryBootFacts {
  /** The hosted-app origin compiled into this build. */
  readonly origin: string;
  /** The port the daemon is about to listen on. */
  readonly port: number;
  /** `FY_TRY_SLOT`, as the container's environment gave it (`fy-try` sets it on every container it starts). */
  readonly slot: string | undefined;
}

/**
 * Why a try build must NOT start here, or `undefined` when it may. Pure: a non-try build never calls it.
 *
 * Three facts must all hold. The slot is a fy-try fact and not `FY_HOME` under `~/.fy-try`, because inside the
 * container `FY_HOME` is the ordinary `~/.ferretry`; `fy-try` sets `FY_TRY_SLOT` on the container itself.
 */
export function tryBootRefusal(facts: TryBootFacts): string | undefined {
  const problems: string[] = [];
  if (tryPullRequest(facts.origin) === undefined)
    problems.push(`its hosted app origin is ${facts.origin}, not a try-pr-<n>.ferretry-try.pages.dev one`);
  if (!(TRY_PORTS as readonly number[]).includes(facts.port))
    problems.push(`its port is ${facts.port}, not one of ${TRY_PORTS.join(', ')}`);
  if (facts.slot === undefined || !/^[0-2]$/u.test(facts.slot))
    problems.push('it is not running as a fy-try instance (FY_TRY_SLOT is not 0, 1 or 2)');
  if (problems.length === 0) return undefined;
  return `this is a TRY build (a test instance whose pairing codes last two hours) and it refuses to start: ${problems.join('; ')}. A try build runs only inside a fy-try container; install a release build to run Ferretry for real.`;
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
