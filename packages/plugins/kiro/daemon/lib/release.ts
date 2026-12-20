import { KIRO_RELEASE_HOST } from '../../contract/index.ts';

/**
 * The official Kiro release this plugin installs, pinned. Every value below is the vendor's own
 * `https://prod.download.cli.kiro.dev/stable/latest/manifest.json` entry for 3.11.1 (read 2026-12-17; the linux-x86_64 tarball was also downloaded and its size, SHA-256 and `kirocli/bin/kiro-cli` layout matched): the URL, the tarball's
 * size in bytes and its SHA-256. An install refuses any byte stream whose size or hash differs, before anything is unpacked.
 * It is never the npm `kiro-cli` package (an unrelated placeholder by an individual) and never the vendor's installer script
 * (it edits the person's shell rc files).
 */
export const KIRO_VERSION = '3.11.1';

export interface KiroRelease {
  readonly target: string;
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

const base = `https://${KIRO_RELEASE_HOST}/stable/${KIRO_VERSION}`;

export const KIRO_RELEASES: readonly KiroRelease[] = [
  {
    target: 'linux-x86_64',
    url: `${base}/kirocli-x86_64-linux.tar.gz`,
    bytes: 141_629_983,
    sha256: 'b6c8e1099e2b3cff2758d365e2f26c7ca5e97f343cb4bc501745e25b0a00e343',
  },
  {
    target: 'linux-aarch64',
    url: `${base}/kirocli-aarch64-linux.tar.gz`,
    bytes: 137_701_797,
    sha256: 'f2f21cfb371bff886fefc6e8368796e1ec3ba02eccf942df750bce612f997cdd',
  },
  {
    target: 'darwin-universal',
    url: `${base}/kirocli-universal-darwin.tar.gz`,
    bytes: 272_126_436,
    sha256: '7c361522ea6ae1d4096d224f995bae28c9f77340dae1aa221b5081e55754ed5e',
  },
];

/** The release for `uname -sm` output, or `undefined` for a machine this plugin has no pinned release for (musl, Windows). */
export function releaseFor(uname: string): KiroRelease | undefined {
  const [system, machine] = uname.trim().split(/\s+/u);
  const key =
    system === 'Linux' && machine === 'x86_64'
      ? 'linux-x86_64'
      : system === 'Linux' && (machine === 'aarch64' || machine === 'arm64')
        ? 'linux-aarch64'
        : system === 'Darwin'
          ? 'darwin-universal'
          : undefined;
  return KIRO_RELEASES.find(release => release.target === key);
}

/** Where the unpacked release puts its program, below the version folder. */
export const KIRO_BINARY_PATH = 'kirocli/bin/kiro-cli';
