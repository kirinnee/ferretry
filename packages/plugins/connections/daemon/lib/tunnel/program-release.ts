/**
 * THE ONE RELEASE OF `cloudflared` THIS FERRETRY INSTALLS, per system: Cloudflare's own release files on GitHub, never "latest".
 *
 * A NEW VERSION COMES IN BY A PERSON'S CHANGE HERE, IN GIT. Every sum below was counted from the loaded file and compared with GitHub's
 * own digest of it; the sums Cloudflare writes in its release notes are the same for Linux, and for the Mac they are the sums of the
 * program INSIDE the archive (checked too). No sum is ever read from a page at run time.
 *
 * GitHub answers a release file with one redirect to its file host, so the pin names the two hosts it may land on and no other.
 */
import type { PinnedProgram, PinnedRelease } from '@ferretry/core-ferrets/contract';

const VERSION = '2026.12.2';
export const CLOUDFLARED_RELEASE_HOST = 'github.com';
export const CLOUDFLARED_FILE_HOSTS: readonly string[] = Object.freeze([
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const at = (file: string) => ({
  url: `https://${CLOUDFLARED_RELEASE_HOST}/cloudflare/cloudflared/releases/download/${VERSION}/${file}`,
  landsOn: CLOUDFLARED_FILE_HOSTS,
});

/** One system's file, and how big the program itself is on the disk (the cheap look before each start). */
export interface CloudflaredRelease extends PinnedRelease {
  readonly programBytes: number;
}

export const CLOUDFLARED_RELEASES: readonly CloudflaredRelease[] = Object.freeze([
  {
    target: 'linux-x64',
    ...at('cloudflared-linux-amd64'),
    bare: true,
    bytes: 40_733_367,
    programBytes: 40_733_367,
    sha256: '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2',
  },
  {
    target: 'linux-arm64',
    ...at('cloudflared-linux-arm64'),
    bare: true,
    bytes: 38_129_246,
    programBytes: 38_129_246,
    sha256: '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947',
  },
  {
    target: 'darwin-x64',
    ...at('cloudflared-darwin-amd64.tgz'),
    bytes: 22_082_726,
    programBytes: 42_939_504,
    sha256: 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
  },
  {
    target: 'darwin-arm64',
    ...at('cloudflared-darwin-arm64.tgz'),
    bytes: 20_120_113,
    programBytes: 39_933_952,
    sha256: '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
  },
]);

export const CLOUDFLARED_PROGRAM = {
  key: 'cloudflared',
  label: 'Cloudflare’s cloudflared',
  version: VERSION,
  releases: CLOUDFLARED_RELEASES,
  member: 'cloudflared',
} as const satisfies PinnedProgram;
