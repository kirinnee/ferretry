/**
 * The pinned Codex the SIT tests launch (CODEX_SIT_BINARY; scripts/ci/pin-codex.ts installs it from config/codex-pin.json).
 *
 * Where a run REQUIRES it (GitHub's CI, the test servers: CI=true or CODEX_SIT_REQUIRED=1) a missing binary FAILS the test; it never skips. A skip
 * exits 0, which is how the Codex SIT once "passed" on servers that had no Codex at all. On a developer's own machine it still skips.
 */
export const binary = process.env.CODEX_SIT_BINARY;
export const required = process.env.CI === 'true' || process.env.CODEX_SIT_REQUIRED === '1';
/** For `test.skipIf(...)`: skip only when the binary is absent AND nothing requires it. */
export const skipSit = binary === undefined && !required;
