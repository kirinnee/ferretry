import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PREVIEW_INSTALLER, releaseVersionOfTag, stampGetStarted } from '@ferretry/std';
import { detectInstallChannel, installChannel, installChannels } from '../../../app/lib/install-facts.ts';

const all = (tag: string | undefined): string =>
  installChannels(tag)
    .map(channel => channel.command)
    .join('\n');

describe('the install lines of a release build (FY_RELEASE_TAG=vX.Y.Z)', () => {
  it('give that release: the 5.x cask and the versioned installer, never latest or the plain cask', () => {
    const text = all('v5.0.1');
    expect(text).toContain('brew install --cask kirinnee/ferretry/ferretry@5');
    expect(text).toContain('releases/download/v5.0.1/install.sh | VERSION=v5.0.1 bash');
    expect(text).not.toContain('releases/latest');
    expect(text).not.toMatch(/--cask (\S+\/)?ferretry$/mu);
    expect(text).not.toContain('apt');
    expect(text).not.toContain('dnf');
  });

  it('pick brew on a Mac and the script elsewhere', () => {
    expect(detectInstallChannel('Mozilla/5.0 (Macintosh)', 'v5.0.0')).toBe('brew');
    expect(detectInstallChannel('Mozilla/5.0 (X11; Linux)', 'v5.0.0')).toBe('curl');
  });
});

describe('the install lines before v5.0.0 exists (unset tag or v5-preview)', () => {
  it('name the preview branch and its v5 output for Nix, since main is version 4 until the merge', () => {
    expect(installChannel('nix', undefined)?.command).toBe(
      'nix profile install github:kirinnee/ferretry/rebuild/preview#v5',
    );
    expect(installChannel('nix', 'v5.0.1')?.command).toBe('nix profile install github:kirinnee/ferretry');
  });

  for (const tag of [undefined, '', 'v5-preview', 'v5.0.0-rc.1', 'latest'] as const) {
    it(`give only what exists for ${JSON.stringify(tag)}: the preview installer, no release address, no cask`, () => {
      const text = all(tag);
      expect(text).toContain(PREVIEW_INSTALLER);
      expect(text).toContain('releases/download/v5-preview/install.sh | CHANNEL=preview');
      expect(text).not.toContain('v5.0.0');
      expect(text).not.toContain('ferretry@5');
      expect(installChannel('brew', tag)).toBeUndefined();
      expect(detectInstallChannel('Mozilla/5.0 (Macintosh)', tag)).toBe('curl');
    });
  }

  it('read a release only from the exact tag', () => {
    expect(releaseVersionOfTag('v5.0.1')).toBe('5.0.1');
    expect(releaseVersionOfTag('5.0.1')).toBeUndefined();
    expect(releaseVersionOfTag('v5.0.1-rc.1')).toBeUndefined();
    expect(releaseVersionOfTag('v5-preview')).toBeUndefined();
  });
});

describe('the get-started page lines come from the same facts', () => {
  // Homebrew stands between the page's release-only markers: a test build is served without it, and never with a marker.
  const page =
    '<!-- release-only -->\n%FY_BREW_BLOCK%\n<!-- /release-only -->\n|%FY_SCRIPT_INSTALL%|%FY_NIX_INSTALL%|%FY_RELEASE_VERSION%';
  it('stamp the release lines for a release tag and the preview line otherwise', () => {
    const release = stampGetStarted(page, '5.0.1', 'v5.0.1');
    expect(release).toContain('brew install --cask kirinnee/ferretry/ferretry@5');
    expect(release).toContain('VERSION=v5.0.1');
    expect(release).not.toContain('release-only');
    expect(release).toContain('|nix profile install github:kirinnee/ferretry|');
    expect(stampGetStarted(page, '5.0.1', undefined)).toBe(
      `|${PREVIEW_INSTALLER}|nix profile install github:kirinnee/ferretry/rebuild/preview#v5|5.0.1`,
    );
  });
});

/** A negative contract on the documents a person copies from: no install line points at latest or the plain cask. */
describe('the install lines in the documents', () => {
  const root = join(import.meta.dir, '../../../../../..');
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
