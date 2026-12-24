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

/** The Homebrew cask of the 5.x line. */
export const BREW_CASK = 'ferretry@5';

/** The release a tag names (`v5.0.1` -> `5.0.1`), or `undefined` for the preview, an rc, an unset tag or a spelling without the v. */
export const releaseVersionOfTag = (tag: string | undefined): string | undefined =>
  /^v(\d+\.\d+\.\d+)$/u.exec(tag ?? '')?.[1];

/** The rolling preview's installer: unsigned, run again to take the next build, and it exists before any release. */
export const PREVIEW_INSTALLER =
  'curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview bash';

/** The one-line installer of ONE release; the installer's own default (`latest`) would install version 4. */
export const releaseInstaller = (version: string): string =>
  `curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v${version}/install.sh | VERSION=v${version} bash`;

/** The lines the static get-started page stamps in. */
const getStartedInstallLines = (
  tag: string | undefined,
): { readonly brewInstall: string; readonly brewNote: string; readonly script: string } => {
  const version = releaseVersionOfTag(tag);
  return version === undefined
    ? {
        brewInstall: '',
        brewNote: 'There is no Homebrew cask for 5.0 before its release: use the Installer tab for the preview.',
        script: PREVIEW_INSTALLER,
      }
    : {
        brewInstall: `<code data-command>brew install --cask ${BREW_CASK}</code>`,
        brewNote: "The cask clears macOS's quarantine flag for you, so the first run just works.",
        script: releaseInstaller(version),
      };
};

/** The get-started page as served: the release version and the install lines of THIS build's tag. */
export const stampGetStarted = (page: string, version: string, tag: string | undefined): string => {
  const lines = getStartedInstallLines(tag);
  return page
    .replaceAll('%FY_BREW_INSTALL%', lines.brewInstall)
    .replaceAll('%FY_BREW_NOTE%', lines.brewNote)
    .replaceAll('%FY_SCRIPT_INSTALL%', lines.script)
    .replaceAll('%FY_RELEASE_VERSION%', version);
};
