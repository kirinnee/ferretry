/**
 * THE INSTALL LINES OF A 5.x BUILD, one owner for the app's `/start` stepper and the static get-started page.
 *
 * The page is stamped at build time and cannot import app code, and the app shell may not import a plugin, so the facts
 * both read live here, in the shared package, as pure strings.
 *
 * THE INSTALL TAG is what the build was cut from (`FY_RELEASE_TAG`, read ONCE by `packages/app/vite.config.ts`).
 * `vX.Y.Z` is a release, whose install lines exist. Anything else (unset, `v5-preview`) is the rolling preview: the app is
 * live BEFORE v5.0.0 exists, and a line that points at v5.0.0 or at the `ferretry@5` cask would 404, so the preview's own
 * installer is the only line given. While 5.x is held, GitHub's `releases/latest`, the plain cask, `ferretry@4`, apt and dnf
 * all give version 4: no line here may use them.
 */

import { nixLine } from './package-managers.ts';

/**
 * The Homebrew cask of the 5.x line, by its FULL name (tap and cask). Homebrew 7 refuses the short name (`ferretry@5`) from a tap
 * a person has not trusted ("Refusing to load cask ... from untrusted tap") and installs nothing; the full name trusts this one
 * cask by itself and asks nothing. Seen on a fresh Mac, 2026-12-24.
 */
export const BREW_CASK = 'kirinnee/ferretry/ferretry@5';

/** The release a tag names (`v5.0.1` -> `5.0.1`), or `undefined` for the preview, an rc, an unset tag or a spelling without the v. */
export const releaseVersionOfTag = (tag: string | undefined): string | undefined =>
  /^v(\d+\.\d+\.\d+)$/u.exec(tag ?? '')?.[1];

/** The rolling preview's installer: unsigned, run again to take the next build, and it exists before any release. */
export const PREVIEW_INSTALLER =
  'curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview bash';

/** The one-line installer of ONE release; the installer's own default (`latest`) would install version 4. */
export const releaseInstaller = (version: string): string =>
  `curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v${version}/install.sh | VERSION=v${version} bash`;

/**
 * The Nix lines. A release build keeps the plain flake (`main`, which IS the release once it is merged). Before
 * v5.0.0 exists `main` is version 4, so a preview build names the preview branch and its `v5` output instead
 * (`nix/ferretry.nix`; INSTALLATION.md "Nix"): the flake address and the package attribute are both different.
 */
export const nixFlake = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined ? 'github:kirinnee/ferretry/rebuild/preview' : 'github:kirinnee/ferretry';
export const nixPackage = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined ? 'v5' : 'default';
export const nixProfileInstall = (tag: string | undefined): string =>
  nixLine(`profile install ${releaseVersionOfTag(tag) === undefined ? `"${nixFlake(tag)}#v5"` : nixFlake(tag)}`);

/**
 * The Quick start of `rebuild/preview` still gives version 4 lines, so a preview build links its own part of the file:
 * the heading "Test builds (the rolling 5.0 preview)" (the script build stands there, the Nix part follows below).
 */
const PREVIEW_INSTALLATION_ANCHOR = 'test-builds-the-rolling-50-preview';
const installationUrl = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined
    ? `https://github.com/kirinnee/ferretry/blob/rebuild/preview/INSTALLATION.md#${PREVIEW_INSTALLATION_ANCHOR}`
    : 'https://github.com/kirinnee/ferretry/blob/main/INSTALLATION.md';

/**
 * The commit of `scripts/release/nix-update.sh` that both lines below run: 40 lower-case hex characters, so the line runs
 * exactly the script that was walked and never a later one.
 *
 * It is the one place that names the commit.
 */
export const NIX_UPDATE_SCRIPT_COMMIT = '84b102e956ca7ebbfbec77c04a76c667efde254e';

/** The script's address at that commit, on the repository the other lines of this file already name. */
const nixUpdateScript = (): string =>
  `https://raw.githubusercontent.com/kirinnee/ferretry/${NIX_UPDATE_SCRIPT_COMMIT}/scripts/release/nix-update.sh`;

/** `entry` is the name of the profile entry on the machine (`v5`, or whatever it has). It lands in a line people paste into a shell. */
const checkedEntry = (entry: string): string => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(entry))
    throw new Error(
      'a profile entry name begins with a letter or digit and holds only letters, digits, dot, underscore and hyphen',
    );
  return entry;
};

const nixScriptLine = (verb: 'update' | 'back', entry: string): string =>
  `bash <(curl -fsSL --connect-timeout 30 --max-time 60 ${nixUpdateScript()}) ${verb} ${checkedEntry(entry)}`;

/**
 * THE ONE LINE that updates a Nix profile entry with a copy of the Ferretry folder first. The page note and
 * docs/updating.md both show exactly this string, and a test holds the two equal, so a later change is this string and
 * the doc line. The entry name must begin with a letter or digit (a leading dash would be an option) and hold only
 * letters, digits, dot, underscore and hyphen; anything else throws.
 */
export const nixUpdateWithCopy = (entry: string): string => nixScriptLine('update', entry);

/** The line that goes back to the copy the update made: the same script, the same entry check. docs/updating.md shows it. */
export const nixBackToCopy = (entry: string): string => nixScriptLine('back', entry);

/** The commit of `scripts/release/update.sh` that {@link UPDATE_LINE} runs, as {@link NIX_UPDATE_SCRIPT_COMMIT} is for the Nix script. */
export const UPDATE_SCRIPT_COMMIT = '48e2ffd6778a4b290e43c84d7f134f9205486be8';

/**
 * THE ONE LINE that updates a Ferretry 5 on Linux, whichever way it was installed: the script finds the way itself, keeps a copy of the
 * data first and ends with Ferretry running. For a computer whose own `fy update` is too old to do it. It takes `wget` where there is no
 * `curl`, by a look and not by trying: a download that breaks off half way must never be followed by a second one in the same script.
 */
export const UPDATE_LINE = `bash <(u=https://raw.githubusercontent.com/kirinnee/ferretry/${UPDATE_SCRIPT_COMMIT}/scripts/release/update.sh; if command -v curl >/dev/null; then curl -fsSL --connect-timeout 30 --max-time 60 $u; else wget -nv -T 30 -O- $u; fi)`;

/** The one-line installer for a computer that has `wget` and no `curl` (an Ubuntu desktop); `sh`, as INSTALLATION.md gives it. */
export const wgetInstaller = (tag: string | undefined): string => {
  const release = releaseVersionOfTag(tag);
  return release === undefined
    ? 'wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview sh'
    : `wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v${release}/install.sh | VERSION=v${release} sh`;
};

/** The two Homebrew lines of a release build (there is no cask before the release). */
export const BREW_INSTALL = [
  'brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry',
  `brew install --cask ${BREW_CASK}`,
].join('\n');

/**
 * THE COMPUTERS A PERSON CHOOSES BETWEEN, and the line each one runs. Mac with an Apple chip; Ubuntu or Debian (a desktop has `wget` and no
 * `curl`); Fedora and any other Linux (`curl`). Linux on x64 and arm64 only; no Intel Mac, no Windows. apt and dnf give version 4, so they are never a line.
 */
export const COMPUTER_IDS = ['mac', 'debian', 'fedora', 'linux'] as const;
export type ComputerId = (typeof COMPUTER_IDS)[number];

/** What is typed once the install line has run, for Homebrew and Nix, which only install: it starts Ferretry and shows the code. */
export const START_COMMAND = 'fy setup';

export interface InstallPlan {
  /** The one command to copy in the install step (two lines for the Homebrew cask, one copy). */
  readonly install: string;
  /** The command of the Start step, or `undefined` when the install line already starts Ferretry and shows the code (the script). */
  readonly start: string | undefined;
}

/**
 * The line for one computer on this build. A Mac gets the cask on a release and the script on the preview (the preview has no cask).
 * `nix` is "I use Nix" under the cards: the flake line, then `fy setup`. The script starts Ferretry and prints the code by itself
 * (`scripts/release/install.sh`), so only Homebrew and Nix have a Start step.
 */
export const installPlan = (computer: ComputerId, nix: boolean, tag: string | undefined): InstallPlan => {
  const release = releaseVersionOfTag(tag);
  if (nix) return { install: nixProfileInstall(tag), start: START_COMMAND };
  const script = release === undefined ? PREVIEW_INSTALLER : releaseInstaller(release);
  if (computer === 'mac')
    return release === undefined
      ? { install: script, start: undefined }
      : { install: BREW_INSTALL, start: START_COMMAND };
  return { install: computer === 'debian' ? wgetInstaller(tag) : script, start: undefined };
};

const htmlText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const planText = (plan: InstallPlan): string =>
  htmlText(plan.start === undefined ? plan.install : `${plan.install}\n${plan.start}`);

/**
 * The get-started page as served: the redirect page to `/start`, which shows each computer's line as plain text for a browser with no
 * JavaScript. The release version and the lines of THIS build's tag are stamped in.
 */
export const stampGetStarted = (page: string, version: string, tag: string | undefined): string =>
  page
    .replaceAll('%FY_LINE_MAC%', planText(installPlan('mac', false, tag)))
    .replaceAll('%FY_LINE_DEBIAN%', planText(installPlan('debian', false, tag)))
    .replaceAll('%FY_LINE_FEDORA%', planText(installPlan('fedora', false, tag)))
    .replaceAll('%FY_LINE_LINUX%', planText(installPlan('linux', false, tag)))
    .replaceAll('%FY_LINE_NIX%', planText(installPlan('linux', true, tag)))
    .replaceAll('%FY_INSTALLATION_URL%', installationUrl(tag))
    .replaceAll('%FY_RELEASE_VERSION%', version);
