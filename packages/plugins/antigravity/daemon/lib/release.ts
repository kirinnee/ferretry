// Written by scripts/local/pin-agy.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact Antigravity CLI release this plugin installs. Every tarball below was downloaded from the vendor's storage bucket
 * and its SHA-512 matched the vendor manifest before the size and our own SHA-256 here were taken (the manifest is unsigned, so
 * this SHA-256 is the trust anchor). The daemon checks size and SHA-256 before `tar` starts; the vendor's install script
 * never runs, and `agy install` is never called.
 */
export const ANTIGRAVITY_VERSION = '1.5.26';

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
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-x64/cli_linux_x64.tar.gz',
      bytes: 109_211_890,
      sha256: 'd89c1b6bdb55695f108265deb7c524cf1a2d93a3d325d23376b0c53c385f90b0',
    },
    {
      target: 'linux-arm64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-arm/cli_linux_arm64.tar.gz',
      bytes: 99_744_999,
      sha256: '75ce6c8443e8041a165dd69df590178463ed04c459d435a03f8b638e1a8561e6',
    },
    {
      target: 'darwin-x64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/darwin-x64/cli_mac_x64.tar.gz',
      bytes: 97_021_450,
      sha256: 'c2477381a984705059c66f60e5b89699a2519633242053d4e8f7431add9280c2',
    },
    {
      target: 'darwin-arm64',
      url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/darwin-arm/cli_mac_arm64.tar.gz',
      bytes: 90_876_686,
      sha256: '20149228cba6b4a08fd78251c64ab60db17265495a2fb3d03d1596bc29ac5ab5',
    },
  ],
};
