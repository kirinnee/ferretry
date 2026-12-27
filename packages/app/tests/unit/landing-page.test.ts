import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const app = join(import.meta.dir, '..', '..');
const page = readFileSync(join(app, 'index.html'), 'utf8');
const css = ['landing.css', 'chapters.css', 'alive.css', 'ui.css']
  .map(name => readFileSync(join(app, 'public', 'landing', name), 'utf8'))
  .join('\n');

describe('the landing page', () => {
  it('links to the real places and keeps the hooks the build and the floating button rely on', () => {
    expect(page).toContain('<a class="brand" href="/?stay"');
    expect(page.match(/href="\/start"/g)?.length).toBeGreaterThanOrEqual(3);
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
    const named = [...`${page}${css}`.matchAll(/(?:\/landing\/|url\()([\w/.-]+\.(?:svg|webp|png|woff2|css))/g)];
    expect(named.length).toBeGreaterThan(40);
    const missing = named
      .map(([, file = '']) => join(app, 'public', 'landing', file))
      .filter(file => !existsSync(file));
    expect(missing).toEqual([]);
  });

  it('has the owner’s eight points in his order, each as one part with one large window and its feature names', () => {
    const parts = [...page.matchAll(/<section class="part" id="([a-z]+)"[\s\S]*?<\/section>/g)];
    expect(parts.map(part => part[1])).toEqual([
      'agents',
      'pack',
      'remote',
      'safe',
      'observe',
      'change',
      'share',
      'long',
    ]);
    for (const part of parts) {
      expect(part[0], part[1]).toContain('<h2');
      expect(part[0], part[1]).toMatch(/role="tablist"/);
      // at least one scene shows (the phone may hide one that has no phone picture)
      expect([...part[0].matchAll(/role="tabpanel"/g)].length, part[1]).toBeGreaterThanOrEqual(3);
    }
  });

  it('never says "an example": the pictures are the real app, and the drawn scenes say nothing of the kind', () => {
    expect(page).not.toMatch(/an example/i);
    expect(page).not.toContain('class="eg"');
  });

  it('shows the real app in pictures, light and dark, each with a description and its size', () => {
    const images = [...page.matchAll(/<img[^>]*src="\/landing\/ui\/[^"]+"[^>]*>/g)].map(match =>
      match[0].replace(/\s+/g, ' '),
    );
    expect(images.length).toBeGreaterThanOrEqual(30);
    for (const image of images) {
      expect(image).toMatch(/alt="[^"]{20,}"/);
      expect(image).toMatch(/width="\d+" height="\d+"/);
      expect(image).toContain('loading="lazy"');
    }
    for (const dark of page.matchAll(
      /<source media="(?:\(max-width: 760px\) and )?\(prefers-color-scheme: dark\)" srcset="\/landing\/ui\/([\w-]+)-(lap|ph)-dark\.webp"/g,
    ))
      expect(page, dark[1]).toContain(`/landing/ui/${dark[1]}-${dark[2]}-light.webp`);
  });

  it('names what it works with as text only, the early ones as early, and says whose names they are', () => {
    // whitespace between tags is the formatter's business, not the page's
    const tight = page.replace(/\s+>/g, '>').replace(/>\s+</g, '><');
    const row = (title: string): string => tight.split(`<b>${title}</b>`)[1]?.split('</ul>')[0] ?? '';
    const named = (html: string, name: string): boolean => new RegExp(`<span class="nm tx">${name}</span>`).test(html);
    for (const name of ['Claude Code', 'Codex', 'Ferretry’s own agent'])
      expect(named(row('Works with'), name), name).toBe(true);
    for (const early of ['OpenCode', 'GitHub Copilot', 'Kiro', 'Google Antigravity', 'DeepSeek dsh'])
      expect(named(row('Early'), early), early).toBe(true);
    for (const more of ['GLM', 'MiniMax', 'OpenRouter', 'Vertex AI', 'Ollama'])
      expect(named(row('Your provider, and more'), more), more).toBe(true);
    // owner decision (Sat 10:05 AM, A1564): names only for now, so no page loads a logo file
    expect(tight).not.toContain('/landing/logos/');
    expect(tight).toContain('Names belong to their owners.');
    expect(tight).not.toMatch(/class="chip"/);
  });

  it('lets a phone show one program at a time in the first segment, with a press and no timer', () => {
    expect(page).toContain('class="pairsw"');
    expect(page).toContain('data-k="codex"');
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
    // what the page promises about the phone and the passkey is the checked wording (WEBSITE-CLAIMS rows 17 and 18)
    expect(words).toContain('A new device needs a code from your computer. It works once, for two minutes.');
    expect(words).toContain('Adding a device asks for your passkey, and that confirmation covers this one change.');
    expect(words).toContain('The relay carries your data and cannot read it.');
    // nothing the program does not do as delivered: no Jev (it is off), no model that is not on offer today
    expect(words).not.toMatch(/\bJev\b/);
    expect(words).not.toMatch(/gpt-6\.1|Opus 5\.5|claude-opus-5-5/);
  });

  it('keeps every ferret from spinning: the stylesheets turn nothing a full turn or tip it over', () => {
    expect(`${css}`).not.toMatch(/rotate\(\s*-?(?:[4-9]\d|\d{3,})deg/);
    expect(css).not.toMatch(/rotate:\s*'?-?(?:[4-9]\d|\d{3,})deg/);
  });
});
