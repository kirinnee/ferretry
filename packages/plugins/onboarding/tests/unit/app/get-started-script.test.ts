import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NIX_UPDATE_SCRIPT_COMMIT,
  nixBackToCopy,
  nixUpdateWithCopy,
  PREVIEW_INSTALLER,
  stampGetStarted,
} from '@ferretry/std';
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
      const needs = text.indexOf('Needs tmux, curl, and Claude Code or Codex.');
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

  const decode = (text: string): string =>
    text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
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

  it('tells a preview Nix reader to copy the folder first, gives THE update line, links the section, promises no rollback', () => {
    const preview = stampGetStarted(source, '5.0.0', undefined);
    const note = /<p class="note">(Before you take a newer build[\s\S]*?)<\/p>/u.exec(preview)?.[1] ?? '';
    expect(note).not.toBe('');
    expect(note).toContain('copy your Ferretry folder');
    expect(note).toContain('an older build can refuse a database that a newer one has changed');
    expect(note).not.toContain('cannot read files');
    // The entry name is the attribute of the install line.
    const entry = /nix profile install \S+#(\w+)/u.exec(commands(preview).join('\n'))?.[1] ?? '';
    expect(entry).not.toBe('');
    const line = decode(/<code[^>]*>([\s\S]*?)<\/code>/u.exec(note)?.[1] ?? '');
    expect(line).toBe(nixUpdateWithCopy(entry));
    expect(line.endsWith(` update ${entry}`)).toBe(true);
    // The long line wraps: it carries the class the page styles to wrap (a nowrap code of this length is cut off at the page edge).
    expect(note).toContain('<code class="line">');
    expect(source).toMatch(/\.note code\.line\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/u);
    const prose = note.replace(/<code[^>]*>[\s\S]*?<\/code>/u, '');
    expect(prose).not.toMatch(/rollback/iu);
    expect(prose).not.toMatch(/go back, run/iu);
    expect(prose).not.toContain('install line again');
    expect(prose).not.toContain('fy update');
    expect(note.split('. ').length).toBeLessThanOrEqual(3);
    // The link goes to the preview branch and its anchor stands as a heading in docs/updating.md.
    const link = /<a href="([^"]+)">Going back to an older build<\/a>/u.exec(note)?.[1] ?? '';
    expect(link).toStartWith('https://github.com/kirinnee/ferretry/blob/rebuild/preview/docs/updating.md#');
    const anchor = link.split('#')[1] ?? '';
    const docLines = readFileSync(join(pluginDir, '../../../docs/updating.md'), 'utf8').split('\n');
    const headings = docLines.filter(l => /^#{2,4} /u.test(l)).map(l => slug(l.replace(/^#+ /u, '')));
    expect(headings).toContain(anchor); // a renamed heading turns this red
    // The doc shows the SAME line.
    expect(docLines).toContain(nixUpdateWithCopy(entry));
    expect(docLines).toContain(nixBackToCopy(entry));
    for (const sentence of [
      'It asks nothing. Ferrets go on running. It first gets the new version, then stops Ferretry, copies and starts it again. Nothing new = nothing stopped.',
      'Ferretry is away while the copy is made: some seconds with a small folder, 1 to 2 minutes with 30 GB, longer on a slow disk. Each copy, also the one on the way back, is as big as the folder. The line starts it only when twice that is free, and it never deletes an older copy.',
      'It says what will happen and waits for Enter. It ends the running ferrets. What you did since the copy is kept in a folder beside it, called …-newer-…. Nothing is deleted: the copies take disk space until you delete them.',
      'The app in your browser stays new. If it then asks for an update, it cannot use the older version: only `fy` in the terminal works until you update again.',
      'A browser or phone you removed since the copy can get in again, and one you paired since then must be paired again. When you are back, look with `fy device ls` and remove what should not be there with `fy device revoke <id>`.',
      'The last line begins with a green tick when it worked and with a red cross when it did not, and says what is true now. If you see neither, it was cut off: run `fy daemon status`, and if Ferretry is off, `fy daemon restart`. Then run the line again.',
      '- `nix-collect-garbage -d` removes the older versions, and with them the way back; the line then says so.',
      '- If the computer loses power in the second in which the folders are renamed, Ferretry starts empty. Your data is safe: run the back line again.',
      '- GitHub answers a computer only so often in an hour. If it does not answer, the line says so and changes nothing: try again in an hour.',
      '- A shell of su, sudo or cron cannot reach the service Ferretry runs in; the line refuses there. Log in as yourself, for example over SSH.',
      '- **Update to a newer commit of the branch:** one line that makes a copy first, see [Going back to an older build](#going-back-to-an-older-build).',
      'Your folder is somewhere else: run `export FY_HOME=<that folder>` first.',
      'Linux only. On a Mac the script refuses.',
    ])
      expect(docLines).toContain(sentence);
    // No marker, no stand-in sentence left in the public document.
    const doc = docLines.join('\n');
    expect(doc).not.toContain('going-back-lines');
    expect(doc).not.toContain('Tested commands for this do not stand here yet');
    expect(doc).not.toContain('"NOT done"');
  });

  it('accepts only a safe profile entry name in the update line', () => {
    for (const ok of ['v5', 'ferretry-1', 'a.b_c']) {
      expect(nixUpdateWithCopy(ok)).toEndWith(` update ${ok}`);
      expect(nixBackToCopy(ok)).toEndWith(` back ${ok}`);
    }
    for (const bad of [
      '',
      'v5; rm -rf ~',
      'a b',
      '$(x)',
      'v5\n',
      "v5'",
      'a&b',
      'a|b',
      '`x`',
      '-v5',
      '--impure',
      '.v5',
      '.',
      '-',
    ]) {
      expect(() => nixUpdateWithCopy(bad)).toThrow();
      expect(() => nixBackToCopy(bad)).toThrow();
    }
  });

  it('names the script by one commit of exactly 40 hex characters, on the repository the file already uses', () => {
    expect(NIX_UPDATE_SCRIPT_COMMIT).toMatch(/^[0-9a-f]{40}$/u);
    for (const line of [nixUpdateWithCopy('v5'), nixBackToCopy('v5')]) {
      expect(line).toContain(
        `https://raw.githubusercontent.com/kirinnee/ferretry/${NIX_UPDATE_SCRIPT_COMMIT}/scripts/release/nix-update.sh`,
      );
      expect(line).toStartWith('bash <(curl -fsSL --connect-timeout 30 --max-time 60 ');
    }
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
