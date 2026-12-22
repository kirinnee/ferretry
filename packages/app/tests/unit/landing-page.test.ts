import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const app = join(import.meta.dir, '..', '..');
const page = readFileSync(join(app, 'index.html'), 'utf8');
const css = readFileSync(join(app, 'public', 'landing', 'landing.css'), 'utf8');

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
});
