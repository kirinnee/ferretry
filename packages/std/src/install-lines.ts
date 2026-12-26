/**
 * THE INSTALL LINES OF A 5.x BUILD, one owner for the app's Connect page and the static get-started page.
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
  `nix profile install ${nixFlake(tag)}${releaseVersionOfTag(tag) === undefined ? '#v5' : ''}`;

/**
 * Where the page sends a reader to read more. The repository's default branch is `main`, which is version 4 until the
 * merge, so a preview build links the branch it is built from (`rebuild/preview`); a release build keeps `main`.
 */
const repoUrl = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined
    ? 'https://github.com/kirinnee/ferretry/tree/rebuild/preview'
    : 'https://github.com/kirinnee/ferretry';
/**
 * The Quick start of `rebuild/preview` still gives version 4 lines, so a preview build links its own part of the file:
 * the heading "Test builds (the rolling 5.0 preview)" (the script build stands there, the Nix part follows below).
 */
const PREVIEW_INSTALLATION_ANCHOR = 'test-builds-the-rolling-50-preview';
const installationUrl = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined
    ? `https://github.com/kirinnee/ferretry/blob/rebuild/preview/INSTALLATION.md#${PREVIEW_INSTALLATION_ANCHOR}`
    : 'https://github.com/kirinnee/ferretry/blob/main/INSTALLATION.md';

/** What the page says before the INSTALLATION.md link: a preview build points at its own part, not at "every option". */
const optionsLead = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined ? "The preview's options are in" : 'Every option is in';

/** The section of docs/updating.md a preview reader is sent to; its heading is "Going back to an older build". */
const GOING_BACK_ANCHOR = 'going-back-to-an-older-build';

/**
 * The commit of `scripts/release/nix-update.sh` that both lines below run: 40 lower-case hex characters, so the line runs
 * exactly the script that was walked and never a later one.
 *
 * It is the one place that names the commit.
 */
export const NIX_UPDATE_SCRIPT_COMMIT = '22c29ee1b468abb489e6aebc65cff9f6ef3c4f37';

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

const htmlText = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * What the Nix tab says about updating: true for the line that is shown (docs/updating.md, "the rolling preview").
 * A newer build may change the files in the Ferretry folder, and an older build can refuse a database that a newer one has changed,
 * so the note promises no way back by rolling the programs back: it asks for a copy of the folder first, gives the one line and links the section.
 */
const nixNote = (tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined
    ? `Before you take a newer build, copy your Ferretry folder: an older build can refuse a database that a newer one has changed. This line stops the daemon, makes the copy, updates and restarts the daemon: <code class="line">${htmlText(nixUpdateWithCopy(nixPackage(tag)))}</code> <a href="https://github.com/kirinnee/ferretry/blob/rebuild/preview/docs/updating.md#${GOING_BACK_ANCHOR}">Going back to an older build</a>.`
    : 'Updates with <code>fy update</code>, no config to edit.';

/**
 * The parts of the page only a release has (the Homebrew tab: there is no 5.0 cask before the release), between
 * `<!-- release-only -->` and `<!-- /release-only -->`. A test build is served without them, as the Connect page leaves Homebrew out.
 */
const RELEASE_ONLY = /[ \t]*<!-- release-only -->\n([\s\S]*?)[ \t]*<!-- \/release-only -->\n/gu;

const BREW_BLOCK = `<div class="command">
                  <header><span>Homebrew · macOS</span><button class="copy" type="button" hidden>Copy</button></header>
                  <pre><code data-command>brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry</code><code data-command>brew install --cask ${BREW_CASK}</code><code data-command>fy onboard</code></pre>
                </div>`;
const BREW_NOTE = "The cask clears macOS's quarantine flag for you, so the first run just works.";

/** The build the page is part of: a release by its version, anything else as a test build (that version is not released yet). */
const buildName = (version: string, tag: string | undefined): string =>
  releaseVersionOfTag(tag) === undefined
    ? `Test build of <strong>${version.split('.').slice(0, 2).join('.')}</strong>`
    : `This release <strong>v${version}</strong>`;

/** The get-started page as served: the release version and the install lines of THIS build's tag. */
export const stampGetStarted = (page: string, version: string, tag: string | undefined): string => {
  const release = releaseVersionOfTag(tag);
  return page
    .replaceAll(RELEASE_ONLY, release === undefined ? '' : '$1')
    .replaceAll('%FY_BUILD_NAME%', buildName(version, tag))
    .replaceAll('%FY_BREW_BLOCK%', BREW_BLOCK)
    .replaceAll('%FY_NIX_INSTALL%', nixProfileInstall(tag))
    .replaceAll('%FY_NIX_INPUT%', nixFlake(tag))
    .replaceAll('%FY_NIX_PACKAGE%', nixPackage(tag))
    .replaceAll('%FY_NIX_NOTE%', nixNote(tag))
    .replaceAll('%FY_OPTIONS_LEAD%', optionsLead(tag))
    .replaceAll('%FY_INSTALLATION_URL%', installationUrl(tag))
    .replaceAll('%FY_REPO_URL%', repoUrl(tag))
    .replaceAll('%FY_BREW_NOTE%', BREW_NOTE)
    .replaceAll('%FY_SCRIPT_INSTALL%', release === undefined ? PREVIEW_INSTALLER : releaseInstaller(release))
    .replaceAll('%FY_RELEASE_VERSION%', version);
};
