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

  it('has one chapter for each pain, with the pain said in a person’s own words first', () => {
    const chapters = [...page.matchAll(/<section class="ch[^"]*"[\s\S]*?<\/section>/g)].map(match => match[0]);
    const painful = chapters.filter(chapter => chapter.includes('class="pain"'));
    expect(painful.length).toBe(7);
    for (const chapter of painful) expect(chapter.indexOf('class="pain"')).toBeLessThan(chapter.indexOf('<h2'));
  });

  it('says only what 5.0 does today: no big promise, nothing it does not do', () => {
    const words = page.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    for (const never of ['low latency', 'fully automatic', 'IDE', 'uses mosh', 'mosh protocol', 'Safari-proof'])
      expect(words).not.toContain(never);
    // what is not built yet wears a small "coming" mark, and Durian Markdown stands by its name
    expect(words).toContain('iPhone: coming');
    expect(words).toContain('Durian Markdown');
    expect(words).toContain('Loops are off until you switch them on');
  });

  it('keeps every ferret from spinning: the stylesheets turn nothing a full turn or tip it over', () => {
    expect(`${css}`).not.toMatch(/rotate\(\s*-?(?:[4-9]\d|\d{3,})deg/);
    expect(css).not.toMatch(/rotate:\s*'?-?(?:[4-9]\d|\d{3,})deg/);
  });
});
