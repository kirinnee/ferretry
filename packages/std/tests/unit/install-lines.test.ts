import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BREW_CASK,
  BREW_INSTALL,
  COMPUTER_IDS,
  installPlan,
  PREVIEW_INSTALLER,
  releaseInstaller,
  releaseVersionOfTag,
  START_COMMAND,
  stampGetStarted,
  wgetInstaller,
} from '../../src/index.ts';

const RELEASE = 'v5.0.1';
const PREVIEW = [undefined, '', 'v5-preview', 'v5.0.0-rc.1', 'latest'] as const;

describe('the line for each computer on a RELEASE build', () => {
  it('gives a Mac the 5.x cask by its full name, then fy setup (Homebrew only installs)', () => {
    expect(installPlan('mac', false, RELEASE)).toEqual({ install: BREW_INSTALL, start: START_COMMAND });
    expect(BREW_INSTALL).toContain(`brew install --cask ${BREW_CASK}`);
    expect(BREW_INSTALL).toContain('brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry');
  });

  it('gives Ubuntu or Debian the wget line with VERSION, and no Start step (the script starts Ferretry and shows the code)', () => {
    expect(installPlan('debian', false, RELEASE)).toEqual({
      install:
        'wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 sh',
      start: undefined,
    });
  });

  it('gives Fedora and another Linux the curl line, and no Start step', () => {
    for (const computer of ['fedora', 'linux'] as const)
      expect(installPlan(computer, false, RELEASE)).toEqual({ install: releaseInstaller('5.0.1'), start: undefined });
  });

  it('gives a person who uses Nix the flake line then fy setup, whatever the computer', () => {
    for (const computer of COMPUTER_IDS)
      expect(installPlan(computer, true, RELEASE)).toEqual({
        install: 'nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry',
        start: START_COMMAND,
      });
  });
});

describe('the line for each computer on the PREVIEW (before v5.0.0 exists)', () => {
  for (const tag of PREVIEW) {
    it(`gives a Mac the script, never a cask that is not there, for ${JSON.stringify(tag)}`, () => {
      expect(installPlan('mac', false, tag)).toEqual({ install: PREVIEW_INSTALLER, start: undefined });
    });

    it(`gives Ubuntu the preview wget line, the others the preview curl line, and Nix the preview flake, for ${JSON.stringify(tag)}`, () => {
      expect(installPlan('debian', false, tag).install).toBe(
        'wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview sh',
      );
      expect(installPlan('fedora', false, tag).install).toBe(PREVIEW_INSTALLER);
      expect(installPlan('linux', false, tag).install).toBe(PREVIEW_INSTALLER);
      expect(installPlan('linux', true, tag)).toEqual({
        install:
          'nix --extra-experimental-features "nix-command flakes" profile install "github:kirinnee/ferretry/rebuild/preview#v5"',
        start: START_COMMAND,
      });
    });
  }

  it('never gives a line that installs version 4: no latest, no plain cask, no apt or dnf, no release address', () => {
    for (const tag of [...PREVIEW, RELEASE])
      for (const nix of [false, true])
        for (const computer of COMPUTER_IDS) {
          const text = installPlan(computer, nix, tag).install;
          expect(text).not.toContain('releases/latest');
          expect(text).not.toMatch(/--cask (\S+\/)?ferretry$/mu);
          expect(text).not.toMatch(/\bapt\b|\bdnf\b/u);
          if (releaseVersionOfTag(tag) === undefined) {
            expect(text).not.toContain('v5.0.0');
            expect(text).not.toContain('ferretry@5');
          }
        }
  });

  it('reads a release only from the exact tag', () => {
    expect(releaseVersionOfTag('v5.0.1')).toBe('5.0.1');
    expect(releaseVersionOfTag('5.0.1')).toBeUndefined();
    expect(releaseVersionOfTag('v5.0.1-rc.1')).toBeUndefined();
    expect(wgetInstaller('v5.0.1')).toContain('VERSION=v5.0.1 sh');
  });
});

describe('the get-started page stamp', () => {
  const SEPARATOR = '\u0001'; // a wget line holds a pipe
  const page = [
    '%FY_LINE_MAC%',
    '%FY_LINE_DEBIAN%',
    '%FY_LINE_FEDORA%',
    '%FY_LINE_LINUX%',
    '%FY_LINE_NIX%',
    '%FY_RELEASE_VERSION%',
  ].join(SEPARATOR);
  it('stamps a line per computer, with fy setup after Homebrew and Nix, and nothing left over', () => {
    const stamped = stampGetStarted(page, '5.0.1', RELEASE).split(SEPARATOR);
    expect(stamped[0]).toBe(`${BREW_INSTALL}\n${START_COMMAND}`);
    expect(stamped[1]).toBe(installPlan('debian', false, RELEASE).install);
    expect(stamped[4]).toBe(
      `nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry\n${START_COMMAND}`,
    );
    expect(stamped[5]).toBe('5.0.1');
    expect(stamped.join('')).not.toContain('%FY_');
  });

  it('escapes what HTML would read as a tag', () => {
    const stamped = stampGetStarted('%FY_LINE_DEBIAN%', '5.0.1', RELEASE);
    expect(stamped).not.toContain('<');
  });
});

/** A negative contract on the documents a person copies from: no install line points at latest or the plain cask. */
describe('the install lines in the documents', () => {
  const root = join(import.meta.dir, '../../../..');
  const lines = (file: string): string[] =>
    readFileSync(join(root, file), 'utf8')
      .split('\n')
      .filter(line => /(brew install|curl -fsSL|install\.sh)/u.test(line));

  it('INSTALLATION.md points no install command at releases/latest or the plain cask', () => {
    for (const line of lines('INSTALLATION.md')) {
      expect(line).not.toContain('releases/latest/download');
      expect(line).not.toMatch(/brew install --cask (\S+\/)?ferretry(\s|$)/u);
    }
  });

  // Homebrew 7 refuses a short name from a tap a person has not trusted, and installs nothing. The full name is trusted by itself.
  const SHORT_CASK = /brew (install|reinstall|upgrade) --cask ferretry(@\d+)?(\s|`|$)/u;
  it.each(['INSTALLATION.md', 'docs/migration/v4-to-v5-prompt.md', 'docs/release-notes/5.0.0.md', 'docs/updating.md'])(
    '%s gives every brew install, reinstall and upgrade the full cask name',
    file => {
      const casks = readFileSync(join(root, file), 'utf8')
        .split('\n')
        // The one line that tells what a person might type, not what to type.
        .filter(
          line =>
            /--cask (kirinnee|ferretry)/u.test(line) && !line.startsWith('**Package managers bypass this guard.**'),
        );
      expect(casks.length).toBeGreaterThan(0);
      expect(casks.filter(line => SHORT_CASK.test(line))).toEqual([]);
    },
  );

  it('RED: the short name is caught, with and without a major', () => {
    for (const line of [
      'brew install --cask ferretry@5',
      'brew upgrade --cask ferretry',
      'x && brew reinstall --cask ferretry@4 && y',
    ])
      expect(SHORT_CASK.test(line)).toBe(true);
    expect(SHORT_CASK.test('brew install --cask kirinnee/ferretry/ferretry@5')).toBe(false);
  });
});

describe('the release wget line in INSTALLATION.md', () => {
  it('stands beside the release curl line, spelled as installPlan spells it for that release', () => {
    const root = join(import.meta.dir, '../../../..');
    const doc = readFileSync(join(root, 'INSTALLATION.md'), 'utf8').split('\n');
    expect(doc).toContain(wgetInstaller('v5.0.0'));
    expect(doc).toContain(releaseInstaller('5.0.0'));
  });
});
