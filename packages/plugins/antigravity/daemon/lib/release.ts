// Written by scripts/local/pin-agy.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact Antigravity CLI release this plugin installs. Every tarball below was downloaded from the vendor's storage bucket
 * and its SHA-512 matched the vendor manifest before the size and our own SHA-256 here were taken (the manifest is unsigned, so
 * this SHA-256 is the trust anchor). The daemon checks size and SHA-256 before `tar` starts; the vendor's install script
 * never runs, and `agy install` is never called.
 */
export const ANTIGRAVITY_VERSION = '1.5.32';

/** Where the unpacked tarball puts the program. */
export const ANTIGRAVITY_MEMBER = 'antigravity';

export const ANTIGRAVITY_PROGRAM: PinnedProgram = {
  key: 'agy',
  label: 'Antigravity',
  version: ANTIGRAVITY_VERSION,
  member: ANTIGRAVITY_MEMBER,
  releases: [
    {
      target: 'linux-x64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-x64/cli_linux_x64.tar.gz',
      bytes: 126_349_382,
      sha256: 'e27ebe5049e0dd31d5d7340ac02375e15cacc892e879050343ad2446ffb35a5b',
    },
    {
      target: 'linux-arm64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-arm/cli_linux_arm64.tar.gz',
      bytes: 115_834_273,
      sha256: '81645d3773b58e47a172b714110cc86ac98ff3533d60bd6169b736234817fa32',
    },
    {
      target: 'darwin-x64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/darwin-x64/cli_mac_x64.tar.gz',
      bytes: 110_043_302,
      sha256: '788ffe1d0044d2b927a3764d51abbc60d2a03cb45882489d4f149dfd473db992',
    },
    {
      target: 'darwin-arm64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/darwin-arm/cli_mac_arm64.tar.gz',
      bytes: 102_872_311,
      sha256: '635d63a0ef40890a9f5ed2079278925e3de568ae543e777309ead23b33699c82',
    },
  ],
};
