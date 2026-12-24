/**
 * Where releases are published and what the latest one is, copied from today's `protocol/src/lib/daemon-update.ts`.
 * Pure: reading the answer is an adapter's job.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { compareVersions, isNewerMajorVersion, majorOfVersion, VersionSchema } from './version.ts';

/**
 * The GitHub account and repository that publish releases: the root `package.json` `repository` field
 * ("github:<owner>/<repo>") is the one source, and `scripts/local/move-repo.sh` moves both constants with it
 * (`cli-contracts.sh repo-owner-single-source` refuses them drifting). The repository is NOT the product name:
 * a repository moved to `newco/fy-home` still ships the product `ferretry`.
 */
export const RELEASE_OWNER = 'kirinnee';
export const RELEASE_REPO = 'ferretry';

/** `<owner>/<repo>`: the one spelling every release address below is built from. */
export const RELEASE_SLUG = `${RELEASE_OWNER}/${RELEASE_REPO}`;

/** The `nix profile install` / flake reference of this repository. */
export const releaseFlakeReference = (): string => `github:${RELEASE_SLUG}`;

/** The Homebrew tap the cask lives in: this repository, named `<owner>/<repo>`. */
export const releaseTapName = (): string => RELEASE_SLUG;

/** Where that tap is cloned from; the tap is the whole repository, so it has no `homebrew-` prefix. */
export const releaseTapUrl = (): string => `https://github.com/${RELEASE_SLUG}`;

/** The GitHub API address of the latest published release. */
export const latestReleaseApiUrl = (): string => `https://api.github.com/repos/${RELEASE_SLUG}/releases/latest`;

/**
 * The GitHub API address of the 20 most recent releases, newest first, pre-releases included. A test build reads it because
 * `releases/latest` never names a pre-release; a stable 5.x reads it because, while 5.x is held, `releases/latest` stays on
 * 4.x. Measured 2026-12-23: one release is about 17 KB, so 20 are about 420 KB (100 would be 1.7 MB, over the 1 MiB cap).
 */
export const releasesApiUrl = (): string => `https://api.github.com/repos/${RELEASE_SLUG}/releases?per_page=20`;

/** The GitHub API address of the most recent tags — newer than the latest release while one is publishing. */
export const releaseTagsApiUrl = (): string => `https://api.github.com/repos/${RELEASE_SLUG}/tags?per_page=30`;

/** The download base of one tagged release's assets. */
export const releaseDownloadBase = (version: string): string =>
  `https://github.com/${RELEASE_SLUG}/releases/download/v${version}`;

export const LatestReleaseSchema = z.strictObject({
  version: VersionSchema,
  /** The release page, which is the changelog. */
  url: z.url(),
  publishedAt: InstantSchema.optional(),
});
export type LatestRelease = z.infer<typeof LatestReleaseSchema>;

const GitHubReleaseSchema = z.looseObject({
  tag_name: z.string(),
  html_url: z.url(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  published_at: z.string().nullable().optional(),
});

/**
 * The latest release, from a GitHub `releases/latest` answer — or `undefined` for anything that is
 * not one: a draft, a prerelease, a tag that is not `v<semver>`, or a page that is not https.
 */
export function parseGitHubLatestRelease(value: unknown): LatestRelease | undefined {
  const parsed = GitHubReleaseSchema.safeParse(value);
  if (!parsed.success || parsed.data.prerelease === true) return undefined;
  return parseGitHubRelease(parsed.data);
}

/** One release entry as a `LatestRelease`: published (not a draft), tagged `v<semver>`, page on https. */
function parseGitHubRelease(value: unknown): LatestRelease | undefined {
  const parsed = GitHubReleaseSchema.safeParse(value);
  if (!parsed.success || parsed.data.draft === true) return undefined;
  const version = parsed.data.tag_name.replace(/^v/u, '');
  if (!VersionSchema.safeParse(version).success) return undefined;
  if (!parsed.data.html_url.startsWith('https://')) return undefined;
  const published = InstantSchema.safeParse(parsed.data.published_at);
  return {
    version,
    url: parsed.data.html_url,
    ...(published.success ? { publishedAt: published.data } : {}),
  };
}

const GitHubTagsSchema = z.array(z.looseObject({ name: z.string() }));

/**
 * The highest stable `v<semver>` tag in a GitHub `tags` answer — or `undefined` when there is none.
 *
 * Tags are cut before the GitHub release, the cask and the archives catch up, so this is what a
 * source-built install (nix) will actually get; it is never the target of an install that downloads
 * release assets.
 */
export function parseGitHubNewestTag(value: unknown): LatestRelease | undefined {
  const parsed = GitHubTagsSchema.safeParse(value);
  if (!parsed.success) return undefined;
  let newest: string | undefined;
  for (const { name } of parsed.data) {
    const version = name.replace(/^v/u, '');
    if (name === version || !VersionSchema.safeParse(version).success || version.includes('-')) continue;
    if (newest === undefined || compareVersions(version, newest) === 1) newest = version;
  }
  if (newest === undefined) return undefined;
  return { version: newest, url: `https://github.com/${RELEASE_SLUG}/releases/tag/v${newest}` };
}

/** Whether a newer release is available within this major. A new major needs its migration, so it is never a plain update. */
export function isUpdateAvailable(current: string, latest: LatestRelease | undefined): boolean {
  if (latest === undefined) return false;
  return compareVersions(latest.version, current) === 1 && !isNewerMajorVersion(current, latest.version);
}

const GitHubReleaseListSchema = z.array(z.unknown());

/**
 * The newest published release of the RUNNING major in a GitHub `releases` list, pre-releases included — or
 * `undefined` when the list names none. For a test build (`5.0.0-rc.1`): the next rc, or the final `5.0.0`.
 *
 * It is bound to `current`'s major, so a v4 release never outranks anything an rc could take and a later major's
 * rc cannot hide the rc of this one. A draft, a tag that is not `v<semver>` and a page that is not https are skipped.
 */
export function parseGitHubNewestRelease(value: unknown, current: string): LatestRelease | undefined {
  const list = GitHubReleaseListSchema.safeParse(value);
  const major = majorOfVersion(current);
  if (!list.success || major === undefined) return undefined;
  let newest: LatestRelease | undefined;
  for (const item of list.data) {
    const release = parseGitHubRelease(item);
    if (release === undefined || majorOfVersion(release.version) !== major) continue;
    if (newest === undefined || compareVersions(release.version, newest.version) === 1) newest = release;
  }
  return newest;
}

/** What one read of the release list says to a stable build. */
export interface StableReleases {
  /** The newest stable release of the RUNNING major (a draft, a pre-release and another major never count). */
  readonly own: LatestRelease | undefined;
  /** The newest stable release of a LATER major: told of, never offered. */
  readonly newerMajor: LatestRelease | undefined;
  /** Whether the list holds ANY published release (not a draft, tagged `v<semver>`): false for garbage, an empty list, drafts only. */
  readonly published: boolean;
}

/** A stable tag is spelled `vX.Y.Z`: the `v`, three numbers and no pre-release part. GitHub's own flag is not trusted alone. */
const STABLE_TAG = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;

/**
 * For a stable build: the newest stable release of its own major, and the newest of a later major, from a GitHub
 * `releases` list. While 5.x is held `releases/latest` names 4.x, so the list is the only place 5.0.1 can be found.
 * A release of an EARLIER major is ignored. STABLE means the tag itself is `vX.Y.Z` (no `v` or a pre-release part
 * never counts, whatever GitHub's flag says) AND GitHub says neither draft nor pre-release.
 *
 * Only the first page of the list is read (20 releases, newest first): that is enough because the newest releases of
 * a major that is being released are of that major, and 100 would be 1.7 MB.
 */
export function parseGitHubStableReleases(value: unknown, current: string): StableReleases {
  const list = GitHubReleaseListSchema.safeParse(value);
  const major = majorOfVersion(current);
  if (!list.success || major === undefined) return { own: undefined, newerMajor: undefined, published: false };
  let own: LatestRelease | undefined;
  let newerMajor: LatestRelease | undefined;
  let published = false;
  for (const item of list.data) {
    published ||= parseGitHubRelease(item) !== undefined;
    const tag = GitHubReleaseSchema.safeParse(item);
    const release = tag.success && STABLE_TAG.test(tag.data.tag_name) ? parseGitHubLatestRelease(item) : undefined;
    const releaseMajor = release === undefined ? undefined : majorOfVersion(release.version);
    if (release === undefined || releaseMajor === undefined || releaseMajor < major) continue;
    if (releaseMajor === major) {
      if (own === undefined || compareVersions(release.version, own.version) === 1) own = release;
    } else if (newerMajor === undefined || compareVersions(release.version, newerMajor.version) === 1) {
      newerMajor = release;
    }
  }
  return { own, newerMajor, published };
}
