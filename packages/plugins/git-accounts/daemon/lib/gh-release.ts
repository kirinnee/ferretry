/**
 * THE ONE RELEASE OF `gh` THIS FERRETRY BRINGS, per system: GitHub's own release files (github.com/cli/cli), never "latest".
 *
 * A NEW VERSION COMES IN BY A PERSON'S CHANGE HERE, IN GIT, so its security fixes reach people with a Ferretry release: the nightly
 * reminder (`tests/realworld/own-gh.realworld.test.ts`) says when this one is older than 60 days. Every sum was counted from the loaded file; the
 * archives' sums are also GitHub's own digests of them. No sum is ever read from a page at run time.
 *
 * GitHub answers a release file with one redirect to its file host, so the pin names the two hosts it may land on and no other.
 */
import type { PinnedProgram, PinnedRelease } from '@ferretry/core-ferrets/contract';
import { GH_FILE_HOSTS } from '../../contract/index.ts';

const VERSION = '2.108.0';
/** The day GitHub released it. */
export const GH_RELEASED_AT = '2026-12-16';
const at = (system: string, kind: 'tar.gz' | 'zip') => ({
  url: `https://github.com/cli/cli/releases/download/v${VERSION}/gh_${VERSION}_${system}.${kind}`,
  member: `gh_${VERSION}_${system}/bin/gh`,
  landsOn: GH_FILE_HOSTS,
});

/** One system's file, and the program inside it: its size (the cheap look) and its own SHA-256, compared right before every start. */
export interface GhRelease extends PinnedRelease {
  readonly programBytes: number;
  readonly programSha256: string;
}

const RELEASES: readonly GhRelease[] = Object.freeze([
  {
    target: 'linux-x64',
    ...at('linux_amd64', 'tar.gz'),
    bytes: 15_257_291,
    sha256: '09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e',
    programBytes: 41_722_016,
    programSha256: '2b97bfda7384af0f6015b4dbe90e5179e85d875e0f074d83b29a38c62ac11bba',
  },
  {
    target: 'linux-arm64',
    ...at('linux_arm64', 'tar.gz'),
    bytes: 13_866_349,
    sha256: '46bb1b078dc84ce817b6a14dc1eeb3e1d7c7e6c16f61a84b73ed8a2f4466df02',
    programBytes: 38_731_936,
    programSha256: 'd7f9fa5505fb353d7d9f885a63d5a5e18aa537a85311139a3d4f4e60c1437c36',
  },
  {
    target: 'darwin-x64',
    ...at('macOS_amd64', 'zip'),
    zip: true,
    bytes: 15_944_025,
    sha256: '6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4',
    programBytes: 42_798_192,
    programSha256: 'd5c3af438b5d64bb440b6c170f27b5d7c9e8bdec9d0528fa6124e35de6c42d19',
  },
  {
    target: 'darwin-arm64',
    ...at('macOS_arm64', 'zip'),
    zip: true,
    bytes: 14_320_655,
    sha256: '1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509',
    programBytes: 39_519_776,
    programSha256: 'c4e10bba44aa5b8cc93233174b03479b85c9bb312c415d9757bac1dfbc51ad70',
  },
]);

export type GhPin = Omit<PinnedProgram, 'releases'> & { readonly releases: readonly GhRelease[] };
export const GH_PROGRAM: GhPin = { key: 'gh', label: 'gh', version: VERSION, releases: RELEASES, member: 'gh' };
