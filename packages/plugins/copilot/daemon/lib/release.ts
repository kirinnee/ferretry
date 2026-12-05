// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact GitHub Copilot CLI release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own `dist.integrity` before the size and SHA-256 here were taken. The daemon checks
 * both before `tar` starts; npm and Node never run.
 */
export const COPILOT_VERSION = '1.0.121';

/** Where the unpacked tarball puts the program. */
export const COPILOT_MEMBER = 'package/copilot';

export const COPILOT_PROGRAM: PinnedProgram = {
  key: 'copilot',
  label: 'GitHub Copilot CLI',
  version: COPILOT_VERSION,
  member: COPILOT_MEMBER,
  releases: [
    {
      target: 'linux-x64',
      url: 'https://registry.npmjs.org/@github/copilot-linux-x64/-/copilot-linux-x64-1.0.121.tgz',
      bytes: 176_483_334,
      sha256: 'b3f7d2d51998c504cf91cc443dad5c73b52001be5d55b6afa89cdce18fa4c75a',
    },
    {
      target: 'linux-arm64',
      url: 'https://registry.npmjs.org/@github/copilot-linux-arm64/-/copilot-linux-arm64-1.0.121.tgz',
      bytes: 170_761_658,
      sha256: 'bc5fd0c0a0c905b85c56a7d6689a5fcb0e2c09f900003629f5ae08b2d063849c',
    },
    {
      target: 'darwin-x64',
      url: 'https://registry.npmjs.org/@github/copilot-darwin-x64/-/copilot-darwin-x64-1.0.121.tgz',
      bytes: 169_863_796,
      sha256: 'cfb980c92dddeba010e19888af63ce5ab68ae6a727091a65cb5fde1f10663251',
    },
    {
      target: 'darwin-arm64',
      url: 'https://registry.npmjs.org/@github/copilot-darwin-arm64/-/copilot-darwin-arm64-1.0.121.tgz',
      bytes: 162_023_403,
      sha256: '479b6a1b1114cc7b17dc643867abde6834d6c85e8f26b81dbd0343c392d35952',
    },
  ],
};
