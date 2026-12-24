import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PREVIEW_INSTALLER, stampGetStarted } from '@ferretry/std';
import '../support/dom.ts';

// Boots the page's own script in a DOM; `../support/dom.ts` is happy-dom.
const pluginDir = join(import.meta.dir, '../../..');
const source = readFileSync(join(pluginDir, 'app/get-started/index.html'), 'utf8');
// The page as a RELEASE build serves it (FY_RELEASE_TAG=v5.0.1), the one a person copies from.
const page = stampGetStarted(source, '5.0.1', 'v5.0.1');

// The page as a TEST BUILD serves it (no release tag).
const testBuild = stampGetStarted(source, '5.0.0', undefined);

describe('the page script', () => {
  const script = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)][0]?.[1] ?? '';
  const markupOf = (html: string): string =>
    html
      .slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('</body>'))
      .replace(/<script>[\s\S]*?<\/script>/, '');
  let copied: string[] = [];

  /** Boot the page's own script against its own markup, the way a browser does. */
  const boot = (userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', html = page): void => {
    document.documentElement.className = '';
    document.body.innerHTML = markupOf(html);
    copied = [];
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    });
    new Function(script)();
  };
  const visible = (): string[] =>
    [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
      .filter(panel => !panel.hidden)
      .map(panel => panel.getAttribute('data-method') ?? '');

  afterEach(() => {
    document.body.innerHTML = '';
    document.documentElement.className = '';
  });

  it('picks Homebrew on a Mac and the installer on Linux', () => {
    boot();
    expect(visible()).toEqual(['brew']);
    boot('Mozilla/5.0 (X11; Linux x86_64)');
    expect(visible()).toEqual(['installer']);
  });

  it('opens the installer on a Mac too when the page is a test build, which has no Homebrew tab', () => {
    boot(undefined, testBuild);
    expect(visible()).toEqual(['installer']);
    expect([...document.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-method'))).toEqual([
      'nix',
      'home-manager',
      'installer',
    ]);
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-method')).toBe('installer');
  });

  it('shows one method at a time, by click or arrow key', () => {
    boot();
    (document.querySelector('[role="tab"][data-method="home-manager"]') as HTMLElement).click();
    expect(visible()).toEqual(['home-manager']);
    const selected = document.querySelector('[role="tab"][aria-selected="true"]') as HTMLElement;
    selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(visible()).toEqual(['installer']);
    (document.querySelector('[role="tab"][aria-selected="true"]') as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    expect(visible()).toEqual(['brew']);
  });

  it('copies a command block line by line', async () => {
    boot();
    (document.querySelector('#panel-brew .copy') as HTMLElement).click();
    await Promise.resolve();
    expect(copied).toEqual([
      'brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry\nbrew install --cask kirinnee/ferretry/ferretry@5\nfy onboard',
    ]);
  });

  it('wires no copy button to anything but a command block', () => {
    boot();
    const buttons = [...document.querySelectorAll('.copy')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.closest('.command')?.querySelector('[data-command]')).not.toBeNull();
      expect(button.getAttribute('aria-label')).toMatch(/^Copy: /);
    }
  });
});

/** The install lines of the REAL page, stamped for a release and for the preview, and no line that installs version 4. */
describe('the stamped page', () => {
  const commands = (html: string): string[] =>
    [...html.matchAll(/<code[^>]*data-command[^>]*>([\s\S]*?)<\/code>/g)].map(match => match[1] ?? '');

  it('gives a release build the 5.x cask and the versioned installer', () => {
    const lines = commands(page);
    expect(lines).toContain('brew install --cask kirinnee/ferretry/ferretry@5');
    expect(lines.some(line => line.includes('releases/download/v5.0.1/install.sh | VERSION=v5.0.1 bash'))).toBe(true);
  });

  it('gives the preview build only the preview installer: no release address, no cask that is not there', () => {
    const preview = stampGetStarted(source, '5.0.0', undefined);
    const lines = commands(preview);
    expect(lines.some(line => line.includes('releases/download/v5-preview/install.sh | CHANNEL=preview bash'))).toBe(
      true,
    );
    expect(preview).not.toContain('ferretry@5');
    expect(preview).not.toContain('releases/download/v5.0.0');
    expect(preview).not.toContain('%FY_');
  });

  it('gives a preview build NO line that gives version 4 and none that points at what does not exist yet', () => {
    const preview = stampGetStarted(source, '5.0.0', undefined);
    const lines = commands(preview);
    for (const line of lines) {
      expect(line).not.toMatch(/github:kirinnee\/ferretry(?![\w/])/u); // the plain flake is main: version 4
      expect(line).not.toMatch(/brew (install|tap)/u); // Homebrew has no 5.0 cask yet
      expect(line).not.toContain('ferretry@4');
      expect(line).not.toContain('ferretry@5');
      expect(line).not.toContain('releases/latest');
      expect(line).not.toMatch(/apt|dnf/u);
      expect(line).not.toContain('v5.0.0');
      expect(line).not.toMatch(/\.default\b/u);
    }
    expect(lines).toContain('nix profile install github:kirinnee/ferretry/rebuild/preview#v5');
    expect(preview).toContain('inputs.ferretry.url = &quot;github:kirinnee/ferretry/rebuild/preview&quot;;');
    expect(preview).toContain('.v5 ]');
    // Homebrew is left out whole, tab and panel, as on the Connect page; a release build has both, and no marker is served.
    for (const id of ['tab-brew', 'panel-brew']) {
      expect(preview).not.toContain(id);
      expect(page).toContain(`id="${id}"`);
    }
    for (const html of [preview, page]) expect(html).not.toContain('release-only');
  });

  it('names a test build as one, and a release by its version', () => {
    expect(testBuild).toContain('<li>Test build of <strong>5.0</strong></li>');
    expect(testBuild).not.toContain('This release');
    expect(page).toContain('<li>This release <strong>v5.0.1</strong></li>');
    expect(page).not.toContain('Test build');
  });

  it('says what is needed before the lines: the programs above the tabs, Nix with flakes above the Nix line', () => {
    for (const html of [testBuild, page]) {
      const text = html.replace(/\s+/gu, ' ');
      const needs = text.indexOf('Needs git, tmux, curl, and Claude Code or Codex.');
      expect(needs).toBeGreaterThan(-1);
      expect(needs).toBeLessThan(text.indexOf('role="tablist"'));
      const nix = text.indexOf('Needs Nix on this machine, with its <code>nix-command</code> and <code>flakes</code>');
      expect(nix).toBeGreaterThan(text.indexOf('id="panel-nix"'));
      expect(nix).toBeLessThan(text.indexOf('nix profile install'));
    }
  });

  it('spells the test build line the same way in the page, the two documents and the installer itself', () => {
    const root = join(pluginDir, '../../..');
    for (const file of ['INSTALLATION.md', 'docs/updating.md', 'scripts/release/install.sh']) {
      const curls = readFileSync(join(root, file), 'utf8')
        .split('\n')
        .filter(line => /curl .*v5-preview\/install\.sh/u.test(line))
        .map(line => line.replace(/^#\s*/u, ''));
      expect(curls).toEqual([PREVIEW_INSTALLER]);
    }
  });

  /** Every command on the page that installs something, exactly as a person copies it. */
  const installing = (html: string): string[] =>
    commands(html).filter(line => /^(curl|brew|nix profile)|ferretry\.url|home\.packages/u.test(line));

  it('copies EXACTLY these install commands from a release build, each once and none doubled', () => {
    expect(installing(page)).toEqual([
      'brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry',
      'brew install --cask kirinnee/ferretry/ferretry@5',
      'nix profile install github:kirinnee/ferretry',
      'inputs.ferretry.url = &quot;github:kirinnee/ferretry&quot;;',
      'home.packages = [ inputs.ferretry.packages.${pkgs.stdenv.hostPlatform.system}.default ];',
      'curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5.0.1/install.sh | VERSION=v5.0.1 bash',
    ]);
  });

  it('copies EXACTLY these install commands from a preview build', () => {
    expect(installing(stampGetStarted(source, '5.0.0', undefined))).toEqual([
      'nix profile install github:kirinnee/ferretry/rebuild/preview#v5',
      'inputs.ferretry.url = &quot;github:kirinnee/ferretry/rebuild/preview&quot;;',
      'home.packages = [ inputs.ferretry.packages.${pkgs.stdenv.hostPlatform.system}.v5 ];',
      'curl -fsSL --connect-timeout 30 --max-time 600 https://github.com/kirinnee/ferretry/releases/download/v5-preview/install.sh | CHANNEL=preview bash',
    ]);
  });

  it('leads a preview page nowhere that is version 4: every link and the Nix note are checked, not only the commands', () => {
    const preview = stampGetStarted(source, '5.0.0', undefined);
    const hrefs = [...preview.matchAll(/href="([^"]*)"/gu)].map(match => match[1] ?? '');
    for (const href of hrefs.filter(link => link.startsWith('https://github.com/'))) {
      expect(href).not.toMatch(/\/blob\/main\b/u);
      expect(href).not.toMatch(/^https:\/\/github\.com\/kirinnee\/ferretry$/u);
      expect(href).not.toContain('releases/latest');
    }
    expect(hrefs).toContain(
      'https://github.com/kirinnee/ferretry/blob/rebuild/preview/INSTALLATION.md#test-builds-the-rolling-50-preview',
    );
    expect(hrefs).toContain('https://github.com/kirinnee/ferretry/tree/rebuild/preview');
    expect(preview).not.toContain('Updates with <code>fy update</code>');
    expect(preview).not.toContain('nix profile rollback');
    expect(preview).not.toContain('%FY_');
    // A release build keeps main and its own note.
    const release = [...page.matchAll(/href="([^"]*)"/gu)].map(match => match[1] ?? '');
    expect(release).toContain('https://github.com/kirinnee/ferretry/blob/main/INSTALLATION.md');
    expect(page).toContain('Updates with <code>fy update</code>, no config to edit.');
  });

  /** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
  const slug = (heading: string): string =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replaceAll(' ', '-');

  it('links a preview page to the preview part of INSTALLATION.md, a heading that stands there, with no version 4 line below it', () => {
    const preview = stampGetStarted(source, '5.0.0', undefined);
    const link = [...preview.matchAll(/href="([^"]*INSTALLATION\.md[^"]*)"/gu)].map(match => match[1] ?? '');
    expect(link).toHaveLength(1);
    const anchor = (link[0] ?? '').split('#')[1] ?? '';
    expect(anchor).not.toBe('');
    const doc = readFileSync(join(pluginDir, '../../../INSTALLATION.md'), 'utf8').split('\n');
    const start = doc.findIndex(line => /^#{2,3} /u.test(line) && slug(line.replace(/^#+ /u, '')) === anchor);
    expect(start).toBeGreaterThan(-1); // a renamed heading turns this red
    const end = doc.findIndex((line, index) => index > start && line === '## Daemon credential');
    expect(end).toBeGreaterThan(start);
    const section = doc.slice(start, end).join('\n');
    expect(section).not.toContain('releases/latest');
    expect(section).not.toContain('brew install');
    // No INSTALL line with the plain flake (a sentence that warns against it is not one).
    const installLines = section
      .split('\n')
      .filter(line => /nix (profile install|run|shell)|ferretry\.url/u.test(line));
    expect(installLines.length).toBeGreaterThan(0);
    for (const line of installLines) expect(line).not.toMatch(/github:kirinnee\/ferretry(?![\w/])/u);
    // A release build links the plain file, and says every option is there; a preview says what is true.
    expect(preview).toContain("The preview's options are in");
    expect(preview).not.toContain('Every option is in');
    expect(page).toContain('Every option is in');
    expect(page).toContain('blob/main/INSTALLATION.md"');
  });

  it('tells a preview Nix reader to copy the folder first, gives the update line, links the section, promises no rollback', () => {
    const preview = stampGetStarted(source, '5.0.0', undefined);
    const note = /<p class="note">(Before you take a newer build[\s\S]*?)<\/p>/u.exec(preview)?.[1] ?? '';
    expect(note).not.toBe('');
    expect(note).toContain('copy your Ferretry folder');
    expect(note).toContain('an older build can refuse a database that a newer one has changed');
    expect(note).not.toContain('cannot read files');
    expect(note.indexOf('stop the daemon (<code>fy daemon stop</code>)')).toBeGreaterThan(-1); // the stop is named, as a command
    expect(note.indexOf('stop the daemon')).toBeLessThan(note.indexOf('copy your Ferretry folder')); // before the copy
    expect(note).toContain('<code>nix profile upgrade --refresh v5</code>, then <code>fy daemon restart</code>');
    // Every command is set in <code>, none of them marked to copy.
    expect(note.match(/<code>/gu)?.length).toBe(3);
    expect(note).not.toContain('data-command');
    expect(note).not.toMatch(/rollback/iu);
    expect(note).not.toMatch(/go back, run/iu);
    expect(note).not.toContain('install line again');
    expect(note).not.toContain('fy update');
    expect(note.split('. ').length).toBeLessThanOrEqual(3);
    // The entry name in the note is the attribute of the install line.
    const entry = /nix profile install \S+#(\w+)/u.exec(commands(preview).join('\n'))?.[1] ?? '';
    expect(entry).not.toBe('');
    expect(note).toContain(`--refresh ${entry}</code>,`);
    // The link goes to the preview branch and its anchor stands as a heading in docs/updating.md.
    const link = /<a href="([^"]+)">Going back to an older build<\/a>/u.exec(note)?.[1] ?? '';
    expect(link).toStartWith('https://github.com/kirinnee/ferretry/blob/rebuild/preview/docs/updating.md#');
    const anchor = link.split('#')[1] ?? '';
    const headings = readFileSync(join(pluginDir, '../../../docs/updating.md'), 'utf8')
      .split('\n')
      .filter(line => /^#{2,4} /u.test(line))
      .map(line => slug(line.replace(/^#+ /u, '')));
    expect(headings).toContain(anchor); // a renamed heading turns this red
  });

  it('keeps the release note as it was', () => {
    expect(page).toContain('Updates with <code>fy update</code>, no config to edit.');
    expect(page).not.toContain('copy your Ferretry folder');
  });

  it('keeps the plain flake and the default package in a release build', () => {
    expect(commands(page)).toContain('nix profile install github:kirinnee/ferretry');
    expect(page).toContain('inputs.ferretry.url = &quot;github:kirinnee/ferretry&quot;;');
    expect(page).toContain('.default ]');
  });

  it('turns red when any install line points at releases/latest or installs the plain cask', () => {
    for (const html of [page, stampGetStarted(source, '5.0.0', undefined)]) {
      for (const line of commands(html)) {
        expect(line).not.toContain('releases/latest');
        expect(line).not.toMatch(/brew install --cask (\S+\/)?ferretry$/u);
      }
    }
  });
});
