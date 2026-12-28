import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PREVIEW_INSTALLER, stampGetStarted, wgetInstaller } from '@ferretry/std';

/**
 * `/get-started/` is an ADDRESS ONLY: a tiny static page that goes to the `/start` stepper at once (public/start-forward.js) and, with no
 * JavaScript, shows the install line of each computer as text. It draws no colour of its own, so light and dark follow the browser.
 * It carries no inline script and no stylesheet link, so the page's content policy needs no hash for it.
 */
const pluginDir = join(import.meta.dir, '../../..');
const root = join(pluginDir, '../../..');
const source = readFileSync(join(pluginDir, 'app/get-started/index.html'), 'utf8');
const release = stampGetStarted(source, '5.0.1', 'v5.0.1');
const preview = stampGetStarted(source, '5.0.0', undefined);

/** The text of every `<pre><code>` block, HTML entities undone, in page order. */
const blocks = (html: string): string[] =>
  [...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/gu)].map(match =>
    (match[1] ?? '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'),
  );

describe('the redirect page without JavaScript', () => {
  it('shows one block per computer: Mac, Ubuntu or Debian, Fedora, another Linux and Nix', () => {
    expect(blocks(release)).toHaveLength(5);
    expect(blocks(preview)).toHaveLength(5);
    for (const heading of ['Mac', 'Ubuntu or Debian', 'Fedora', 'Another Linux', 'I use Nix'])
      expect(release).toContain(heading);
  });

  it('gives a release build the cask for a Mac, wget for Ubuntu, curl for Fedora and Linux, then fy setup where only Homebrew or Nix installed', () => {
    const [mac, debian, fedora, linux, nix] = blocks(release);
    expect(mac).toBe(
      'brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry\nbrew install --cask kirinnee/ferretry/ferretry@5\nfy setup',
    );
    expect(debian).toBe(
      'wget -nv -O- https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 sh',
    );
    expect(fedora).toBe(
      'curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 bash',
    );
    expect(linux).toBe(fedora);
    expect(nix).toBe(
      'nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry\nfy setup',
    );
  });

  it('gives the preview only what exists: the script for a Mac, no cask, the preview flake, never a line that gives version 4', () => {
    const [mac, debian, fedora, linux, nix] = blocks(preview);
    expect(mac).toBe(PREVIEW_INSTALLER);
    expect(debian).toBe(wgetInstaller(undefined));
    expect(fedora).toBe(PREVIEW_INSTALLER);
    expect(linux).toBe(PREVIEW_INSTALLER);
    expect(nix).toBe(
      'nix --extra-experimental-features "nix-command flakes" profile install "github:kirinnee/ferretry/rebuild/preview#v5"\nfy setup',
    );
    for (const html of [preview]) {
      expect(html).not.toContain('ferretry@5');
      expect(html).not.toContain('releases/latest');
      expect(html).not.toContain('v5.0.0');
      expect(html).not.toMatch(/\bapt\b|\bdnf\b/u);
    }
    expect(preview).not.toContain('%FY_');
    expect(release).not.toContain('%FY_');
  });

  it('names NO version (a preview build has none that is released), says Windows is not there yet and that pairing needs JavaScript', () => {
    for (const html of [release, preview]) {
      expect(html).not.toMatch(/Ferretry v\d/u);
      expect(html).toContain('Windows: Ferretry does not run there yet.');
      expect(html).toContain('Pairing a browser needs JavaScript.');
      expect(html).not.toContain('guided steps');
    }
  });

  it('spells the Ubuntu line the same way here, in INSTALLATION.md and in the installer itself', () => {
    for (const file of ['INSTALLATION.md', 'scripts/release/install.sh']) {
      const wgets = readFileSync(join(root, file), 'utf8')
        .split('\n')
        .filter(line => /wget .*v5-preview\/install\.sh/u.test(line))
        .map(line => line.replace(/^#\s*/u, ''));
      expect(wgets).toEqual([wgetInstaller(undefined)]);
    }
  });

  it('forwards by a same-origin file after the early-arrival script, with no inline script and a colour of no kind of its own', () => {
    expect(source.indexOf('<script src="/arrival.js" data-drop></script>')).toBeGreaterThan(-1);
    expect(source.indexOf('<script src="/arrival.js" data-drop></script>')).toBeLessThan(
      source.indexOf('<script src="/start-forward.js"></script>'),
    );
    expect(source).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/u);
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/u);
    expect(source).toContain('color-scheme" content="light dark"');
  });

  it('links a preview page to the preview part of INSTALLATION.md, a heading that stands there', () => {
    const link = [...preview.matchAll(/href="([^"]*INSTALLATION\.md[^"]*)"/gu)].map(match => match[1] ?? '');
    expect(link).toHaveLength(1);
    const anchor = (link[0] ?? '').split('#')[1] ?? '';
    expect(anchor).not.toBe('');
    const slug = (heading: string): string =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, '')
        .replaceAll(' ', '-');
    const doc = readFileSync(join(root, 'INSTALLATION.md'), 'utf8').split('\n');
    expect(doc.some(line => /^#{2,3} /u.test(line) && slug(line.replace(/^#+ /u, '')) === anchor)).toBe(true);
    expect(release).toContain('blob/main/INSTALLATION.md"');
  });
});
