/**
 * THE ROLLING PREVIEW (`docs/updating.md`): how a computer that runs a preview build knows of a newer one, and which way that one is
 * put in. Every preview is version 5.0.0, so nothing here compares versions: a program carries the time of its commit
 * (`BUILD_TIME`), and `preview.txt` on the release page names the same number for the newest build.
 *
 * Pure, and the one rule for the daemon's button and for `fy update`: they cannot say two things about one computer.
 */
import type { InstallFacts, InstallMethod } from './install.ts';
import { RELEASE_SLUG } from './release.ts';

/** Where the newest preview says which one it is. */
export const previewTextUrl = (): string =>
  `https://github.com/${RELEASE_SLUG}/releases/download/v5-preview/preview.txt`;

/** The one other host GitHub sends a download on to. The daemon follows a redirect there and nowhere else. */
export const PREVIEW_ASSET_HOST = 'release-assets.githubusercontent.com';

/** One preview build, as `preview.txt` names it. */
export interface PreviewBuild {
  readonly commit: string;
  /** The unix time, in seconds, of that commit: what its programs carry as `BUILD_TIME`. */
  readonly stamp: number;
  /** Its public number (`config/public-versions.txt`, "69.13"); absent in a text from before there were numbers. */
  readonly number?: string;
}

/** Reads `preview.txt`. A text without a whole commit or a stamp (the ones before Dec 26) says nothing: `undefined`. */
export function parsePreviewText(text: string): PreviewBuild | undefined {
  const facts = new Map(
    text.split('\n').flatMap(line => {
      const at = line.indexOf('=');
      return at <= 0 ? [] : [[line.slice(0, at), line.slice(at + 1).trim()] as const];
    }),
  );
  const commit = facts.get('commit') ?? '';
  const stamp = facts.get('stamp') ?? '';
  if (!/^[0-9a-f]{40}$/u.test(commit) || !/^[1-9][0-9]{0,11}$/u.test(stamp)) return undefined;
  const number = facts.get('number') ?? '';
  return { commit, stamp: Number(stamp), ...(/^\d+\.\d+$/u.test(number) ? { number } : {}) };
}

/** A Nix profile entry that follows the preview's branch, by the address it was installed from (`nix profile list --json`, `originalUrl`). */
export function followsPreviewBranch(url: string | undefined): boolean {
  if (url === undefined) return false;
  const [address = '', query = ''] = url.split('?');
  const github = `github:${RELEASE_SLUG}`;
  const git = `git+https://github.com/${RELEASE_SLUG}`;
  // Nix keeps the branch of `github:<owner>/<repo>/<branch>` as one part of the path, its slash written `%2F`.
  const named = address.startsWith(`${github}/`)
    ? address.slice(github.length + 1).replace(/%2f/giu, '/')
    : [github, git, `${git}.git`].includes(address)
      ? (new URLSearchParams(query).get('ref') ?? '')
      : '';
  return named.replace(/^refs\/heads\//u, '') === 'rebuild/preview';
}

/** How a preview is updated on this computer. `bin` is the folder its `fy` and `fyd` are started from. */
export type PreviewWay =
  | { readonly kind: 'installer'; readonly bin: string }
  | { readonly kind: 'nix'; readonly bin: string; readonly entry: string }
  /** Nothing here can be pressed: a person runs the line of this kind of install (the update scripts are for Linux). */
  | { readonly kind: 'line'; readonly on: 'mac' | 'mac-nix' | 'other' };

const folderOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 1));

/**
 * The way of this install, or `undefined` when it does NOT follow the preview. A release build is always `undefined`: the preview is
 * unsigned, and an install that demands a signature never leaves that for it.
 */
export function previewWay(facts: InstallFacts, method: InstallMethod, previewBuild: boolean): PreviewWay | undefined {
  if (method.kind === 'nix-profile') {
    if (!followsPreviewBranch(facts.nixProfileUrl)) return undefined;
    if (facts.platform !== 'linux') return { kind: 'line', on: 'mac-nix' };
    return { kind: 'nix', bin: folderOf(facts.launchedPath), entry: method.element };
  }
  if (!previewBuild) return undefined;
  if (method.kind !== 'standalone') return { kind: 'line', on: 'other' };
  if (facts.platform === 'darwin') return { kind: 'line', on: 'mac' };
  // The installer's own folder, and nothing else: a program put anywhere by hand is replaced by the hand that put it there.
  const own = `${facts.homeDirectory.replace(/\/+$/u, '')}/.local/bin`;
  return facts.platform === 'linux' && folderOf(facts.launchedPath) === own
    ? { kind: 'installer', bin: own }
    : { kind: 'line', on: 'other' };
}

/** One public version, as a person is told of it: its number, and when it came out (ISO 8601). */
export interface PublicBuild {
  readonly number?: string;
  readonly at: string;
}

/**
 * What `GET /v1/update-door` answers. ITS FORM IS FROZEN: an app of any later build reads it on a computer that is behind, where
 * nothing else can be read. A field may be added; none may go, change its type or its meaning
 * (`tests/unit/update-door.test.ts` holds the literal JSON). It is answered while the computer is locked, so it holds no path and
 * no text of the computer.
 */
export interface UpdateDoor {
  readonly door: 1;
  /** `press`: the app may send `POST /v1/update-door`. `line`: a person runs the line for `way`. */
  readonly can: 'press' | 'line';
  readonly way: 'installer' | 'nix' | 'mac' | 'mac-nix' | 'other';
  /** `null`: not known (GitHub was not reached, or this install does not follow the preview). */
  readonly behind: boolean | null;
  readonly running: boolean;
  /** How the last update ended, and when (ISO 8601); the app knows its own press by a new `ended`. */
  readonly last: { readonly ok: boolean; readonly ended: string } | null;
  /** The version that runs, and the newest one there is. Absent where it is not known, and from a computer of an older build. */
  readonly runs?: PublicBuild;
  readonly newest?: PublicBuild;
}
