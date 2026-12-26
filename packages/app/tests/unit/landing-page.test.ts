import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const app = join(import.meta.dir, '..', '..');
const page = readFileSync(join(app, 'index.html'), 'utf8');
const css = ['landing.css', 'chapters.css', 'alive.css']
  .map(name => readFileSync(join(app, 'public', 'landing', name), 'utf8'))
  .join('\n');

describe('the landing page', () => {
  it('links to the real places and keeps the hooks the build and the floating button rely on', () => {
    expect(page).toContain('<a class="brand" href="/?stay"');
    expect(page.match(/href="\/get-started\/"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(page.match(/href="\/app"/g)?.length).toBeGreaterThanOrEqual(2);
    for (const hook of ['href="#main"', 'persistent-start', 'data-hides-start', 'v%FY_RELEASE_VERSION%', '<noscript']) {
      expect(page).toContain(hook);
    }
    expect(page).toContain('<meta name="color-scheme" content="light dark" />');
    expect(page.indexOf('<script src="/arrival.js" data-drop></script>')).toBeLessThan(page.indexOf('<script>'));
  });

  it('has one h1 and asks nothing of another origin', () => {
    expect(page.match(/<h1[ >]/g)).toHaveLength(1);
    expect(`${page}${css}`).not.toMatch(/https?:\/\//);
  });

  it('only names files that exist', () => {
    const named = [...`${page}${css}`.matchAll(/(?:\/landing\/|url\()([\w/.-]+\.(?:svg|webp|woff2|css))/g)];
    expect(named.length).toBeGreaterThan(40);
    const missing = named
      .map(([, file = '']) => join(app, 'public', 'landing', file))
      .filter(file => !existsSync(file));
    expect(missing).toEqual([]);
  });

  it('has the owner’s eight points in his order, each with the pain in a person’s own words before its headline', () => {
    const chapters = [...page.matchAll(/<section class="ch[^"]*"[\s\S]*?<\/section>/g)].map(match => match[0]);
    expect(chapters.map(chapter => /id="([a-z]+)"/.exec(chapter)?.[1])).toEqual([
      'agents',
      'pack',
      'remote',
      'safe',
      'observe',
      'change',
      'share',
      'long',
    ]);
    for (const chapter of chapters) expect(chapter.indexOf('class="pain"')).toBeGreaterThan(-1);
    for (const chapter of chapters) expect(chapter.indexOf('class="pain"')).toBeLessThan(chapter.indexOf('<h2'));
  });

  it('shows the fan-out as an example, and every scene that is only an example says so', () => {
    expect(page).toContain('class="sc fan"');
    for (const scene of ['fan', 'pairing', 'flame', 'game', 'link', 'flow'])
      expect(page, scene).toMatch(new RegExp(`class="sc ${scene}"[^>]*>\\s*<p class="eg">An example</p>`));
  });

  it('names the programs that work today, and the early ones as early', () => {
    // whitespace between tags is the formatter's business, not the page's
    const tight = page.replace(/\s+>/g, '>').replace(/>\s+</g, '><');
    expect(tight).toMatch(
      /<p class="w1"><b>Works with<\/b><span class="chip">Claude Code<\/span><span class="chip">Codex<\/span><span class="chip">Ferretry’s own agent<\/span>/,
    );
    expect(tight).toMatch(/<p class="w2"><b>Early<\/b>/);
    for (const early of ['OpenCode', 'GitHub Copilot', 'Kiro', 'Google Antigravity', 'DeepSeek dsh'])
      expect(tight).toContain(`<span class="chip">${early}</span>`);
  });

  it('says only what 5.0 does today: no big promise, nothing it does not do', () => {
    const words = page.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    for (const never of [
      'low latency',
      'fully automatic',
      'IDE',
      'uses mosh',
      'mosh protocol',
      'Safari-proof',
      'in minutes',
      'as many',
      'separate folders',
      'face or your finger',
      'One passkey opens',
      'lasting changes',
      'powerful',
      'seamless',
      'supercharge',
    ])
      expect(words).not.toMatch(new RegExp(`\\b${never}\\b`, 'i'));
    // what is not built yet wears a small "coming" mark; the mosh idea is said the approved way
    expect(words).toContain('iPhone: coming');
    expect(words).toContain('They start switched off');
    expect(words).toContain(
      'It works the way mosh does: you see what you typed at once, and after a drop you get the newest state, not everything you missed.',
    );
    expect(words).toContain('Adding a device always asks for your passkey');
  });

  it('keeps every ferret from spinning: the stylesheets turn nothing a full turn or tip it over', () => {
    expect(`${css}`).not.toMatch(/rotate\(\s*-?(?:[4-9]\d|\d{3,})deg/);
    expect(css).not.toMatch(/rotate:\s*'?-?(?:[4-9]\d|\d{3,})deg/);
  });
});
