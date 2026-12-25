/**
 * The Ed25519 public keys a standalone self-update trusts, as base64url SPKI DER.
 *
 * A list with no key makes the standalone update REFUSE rather than trust checksums alone: a checksum fetched from the
 * same place as the archive proves only that the download was not truncated. `scripts/ci/sign-daemon-release.sh` finds
 * this list by its name and refuses to sign with a key that is not listed here, so a release can never be signed by a key
 * no shipped build would accept. Each key stands on its own line in single quotes: that is how the script looks for it.
 *
 * The private half of the one key below exists only as a secret of the `daemon-release` environment. How it was made, and
 * what to do when it is lost or has leaked, is in `docs/updating.md`.
 */
export const DAEMON_RELEASE_KEYS: readonly string[] = [
  // Made 2026-12-24, before 5.0.0.
  'MCowBQYDK2VwAyEAFjudBwbguLAlpF7pT5eU_abTcaf7zEN8cX-xDrmms28',
];
