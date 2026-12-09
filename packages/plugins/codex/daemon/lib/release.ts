// Written by scripts/local/pin-npm-harness.ts — run it to bump; never edit by hand.
import type { PinnedRelease } from '@ferretry/core-ferrets/contract';

/**
 * The exact Codex release this plugin installs. Every platform tarball below was downloaded from the npm registry
 * and its SHA-512 matched the registry's own `dist.integrity` before the size and SHA-256 here were taken; its tree was listed
 * and holds only plain files, with `bin/codex` and `codex-path/rg` in it. The daemon checks the size and SHA-256 before
 * `tar` starts; npm and Node never run.
 */
export const CODEX_VERSION = '0.174.0';

/** The Rust target triple each machine kind's tree is named for (`vendor/<triple>/`). */
export const CODEX_TRIPLES: Readonly<Record<string, string>> = {
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
};

export const CODEX_RELEASES: readonly PinnedRelease[] = [
  {
    target: 'linux-x64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-linux-x64.tgz',
    bytes: 152_999_284,
    sha256: '8e5c8e15326c377a93e4fc713120dfe3c3bb0f29582ec89d053ac8c36fb29052',
  },
  {
    target: 'linux-arm64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-linux-arm64.tgz',
    bytes: 155_233_583,
    sha256: 'f31e3687226ad881b746dae00d8398c00883c694c69b5f8672bcf1ef0534b4f2',
  },
  {
    target: 'darwin-x64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-darwin-x64.tgz',
    bytes: 148_885_797,
    sha256: 'c84f3b855c2b282f98830944bab6bf26af89bcc446e296c384f21c4bfe0f1a4b',
  },
  {
    target: 'darwin-arm64',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-darwin-arm64.tgz',
    bytes: 138_086_783,
    sha256: 'e5a1b67b210b12e19e9c4b2e6d4718900bf11c2807e893f50e18c7fec930c543',
  },
];
