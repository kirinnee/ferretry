// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact OpenCode release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own `dist.integrity` before the size and SHA-256 here were taken. The daemon checks
 * both before `tar` starts; npm and Node never run.
 */
export const OPENCODE_VERSION = '2.4.5';

/** Where the unpacked tarball puts the program. */
export const OPENCODE_MEMBER = 'package/bin/opencode';

export const OPENCODE_PROGRAM: PinnedProgram = {
  key: 'opencode',
  label: 'OpenCode',
  version: OPENCODE_VERSION,
  member: OPENCODE_MEMBER,
  releases: [
    {
      target: 'linux-x64',
      url: 'https://registry.npmjs.org/@opencode/cli-linux-x64-baseline/-/cli-linux-x64-baseline-2.4.5.tgz',
      bytes: 132_779_872,
      sha256: 'cd01c5adb79542c9788b764da7df4f21667e3e1c4c1b1ac069be073f0714f490',
    },
    {
      target: 'linux-arm64',
      url: 'https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-2.4.5.tgz',
      bytes: 130_547_971,
      sha256: '057ac6274a93efb63f6356d4f3f32b3c76873a787abcdbd913a540c841939bfa',
    },
    {
      target: 'darwin-x64',
      url: 'https://registry.npmjs.org/@opencode/cli-darwin-x64-baseline/-/cli-darwin-x64-baseline-2.4.5.tgz',
      bytes: 117_617_672,
      sha256: '5df62c7cbf6ed35b07aecdfe4cdf8e103fa288261cb7f9adf5da9a9d39d33356',
    },
    {
      target: 'darwin-arm64',
      url: 'https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.4.5.tgz',
      bytes: 117_366_346,
      sha256: '6d3574347b05616daca69153ea3b0e571893466582be60c29f50e7a651bc079a',
    },
  ],
};
