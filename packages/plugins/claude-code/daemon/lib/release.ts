// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact Claude Code release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own `dist.integrity` before the size and SHA-256 here were taken. The daemon checks
 * both before `tar` starts; npm and Node never run.
 */
export const CLAUDE_VERSION = '2.1.337';

/** Where the unpacked tarball puts the program. */
export const CLAUDE_MEMBER = 'package/claude';

export const CLAUDE_PROGRAM: PinnedProgram = {
  key: 'claude-code',
  label: 'Claude Code',
  version: CLAUDE_VERSION,
  member: CLAUDE_MEMBER,
  releases: [
    {
      target: 'linux-x64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.337.tgz',
      bytes: 196_161_336,
      sha256: '707ad7e061a871d06bb8bc6ef2d0b8ea9b75402b106bfc31fae0b3e0806740e9',
    },
    {
      target: 'linux-arm64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.337.tgz',
      bytes: 194_088_942,
      sha256: '1911387cdcd5fa7ee40caa97705884d17e82e9f4f9dd7d7c94daea83eafcd20c',
    },
    {
      target: 'darwin-x64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-x64/-/claude-code-darwin-x64-2.1.337.tgz',
      bytes: 192_480_467,
      sha256: '9df25e47525c1524fde0cf71c8325d61a6db7121fa1b04ac121195ed19504d56',
    },
    {
      target: 'darwin-arm64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.337.tgz',
      bytes: 186_567_867,
      sha256: 'd5b8bd31f76cd5691b6f44fa313b6dcdd72031a98638be5cf7d8fe0cb6c17388',
    },
  ],
};
