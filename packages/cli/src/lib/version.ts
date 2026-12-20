// SemVer 2.0.0 core + optional pre-release/build metadata (https://semver.org).
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * Returns the value unchanged when it is valid semver; throws otherwise (guards `--version` output). A plain pattern,
 * not a schema: `fy --version` evaluates this file and nothing else of the CLI (`src/lib/entry/route.ts`).
 */
export function assertSemver(value: string): string {
  if (!SEMVER_PATTERN.test(value)) throw new Error(`version must be a valid semver string, got "${value}"`);
  return value;
}
