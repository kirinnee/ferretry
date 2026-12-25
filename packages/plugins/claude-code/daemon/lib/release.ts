// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedProgram } from '@ferretry/core-ferrets/contract';

/**
 * The exact Claude Code release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own `dist.integrity` before the size and SHA-256 here were taken. The daemon checks
 * both before `tar` starts; npm and Node never run.
 */
export const CLAUDE_VERSION = '2.1.353';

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
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.353.tgz',
      bytes: 164_645_468,
      sha256: '5f988c55cc8cd6f5bfaa8158ab31c46cfacb715d1123f068c1eccfb7c79e7e87',
    },
    {
      target: 'linux-arm64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.353.tgz',
      bytes: 169_107_981,
      sha256: '123ec2e9629686ea53223cd3e7d0f98bab3745ed08989022b06af3bd18852e2a',
    },
    {
      target: 'darwin-x64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-x64/-/claude-code-darwin-x64-2.1.353.tgz',
      bytes: 158_530_576,
      sha256: '4763edf99029e972f5cdead31d1f18fd0e9a825e4543203254a9e75213114afa',
    },
    {
      target: 'darwin-arm64',
      url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.353.tgz',
      bytes: 159_367_734,
      sha256: '76520ecb59145aecf85df5dcb01b222ab38fda948328021aed7d01b68481fa10',
    },
  ],
};
