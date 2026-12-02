import { KIRO_RELEASE_HOST } from '../../contract/index.ts';

/**
 * The official Kiro release this plugin installs, pinned. Every value below is the vendor's own
 * `https://prod.download.cli.kiro.dev/stable/latest/manifest.json` entry for 3.8.1 (read 2026-12-02): the URL, the tarball's
 * size in bytes and its SHA-256. An install refuses any byte stream whose size or hash differs, before anything is unpacked.
 * It is never the npm `kiro-cli` package (an unrelated placeholder by an individual) and never the vendor's installer script
 * (it edits the person's shell rc files).
 */
export const KIRO_VERSION = '3.8.1';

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
    bytes: 142_310_261,
    sha256: '1c7eaf812f8dc2bdb69bc514292a6b2ed6f5b42ccb70d9062fcf8c41df44e2c1',
  },
  {
    target: 'linux-aarch64',
    url: `${base}/kirocli-aarch64-linux.tar.gz`,
    bytes: 138_449_351,
    sha256: '5ab151c4733758073b50ff9a5081d4af82cd1d975257c9105fafad463a21d8b3',
  },
  {
    target: 'darwin-universal',
    url: `${base}/kirocli-universal-darwin.tar.gz`,
    bytes: 273_030_973,
    sha256: '55e0e97484c6557c9fdd230609780f3aeed24d22f7d4a3db3c18fec5c26bf101',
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
