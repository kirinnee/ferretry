/** The actual production app under its shipped CSP: /get strips its fragment and can reach the compiled store. */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '@ferretry/plugin-connections/contract';

const app = resolve(import.meta.dir, '../../../../../app');
let server: ReturnType<typeof Bun.serve> | undefined;
beforeAll(async () => {
  const child = Bun.spawn([process.execPath, 'run', 'build'], {
    cwd: app,
    // Prove the DEFAULT production build even when the enclosing test runner disables directory discovery.
    env: { ...process.env, NODE_ENV: 'production', FY_RELAY_DIRECTORY_ORIGIN: '' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw Error(`Production app build failed (${code}): ${out.slice(-4000)}\n${err.slice(-4000)}`);
  const dist = join(app, 'dist');
  const manifest = JSON.parse(await readFile(join(dist, 'release-manifest.json'), 'utf8')) as {
    files: Record<string, string>;
  };
  const redirects = await readFile(join(dist, '_redirects'), 'utf8');
  expect(redirects).toContain('/get /app/ 200');
  expect(manifest.files['app/index.html']).toBeDefined();
  expect(manifest.files['arrival.js']).toBeDefined();
  const shippedHeaders = await readFile(join(dist, '_headers'), 'utf8');
  const csp = /^\s+Content-Security-Policy:\s*(.+)$/mu.exec(shippedHeaders)?.[1];
  if (csp === undefined) throw Error('built app has no shipped CSP');
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url);
      const path = url.pathname === '/get' || url.pathname === '/shared' ? 'app/index.html' : url.pathname.slice(1);
      if (manifest.files[path] === undefined && !['release-manifest.json', 'release-manifest.sig'].includes(path))
        return new Response('missing', { status: 404 });
      const file = Bun.file(join(dist, path));
      const headers = new Headers({ 'content-security-policy': csp, 'referrer-policy': 'no-referrer' });
      headers.set('content-type', file.type);
      return new Response(file, { headers });
    },
  });
}, 600_000);
afterAll(() => server?.stop(true));

test('the real built /get uses the signed app shell and reaches the default HTTPS store under its CSP without spending', async () => {
  const origin = server?.url.origin;
  if (origin === undefined) throw Error('no built app server');
  const browser = await sharedChromium();
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  let peeks = 0;
  let fetches = 0;
  const cspErrors: string[] = [];
  try {
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return await route.continue();
      if (route.request().method() === 'OPTIONS')
        return await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'POST, GET, OPTIONS',
            'access-control-allow-headers': 'content-type',
          },
        });
      if (url.pathname.endsWith('/peek')) {
        expect(url.origin).toBe(HOSTED_RELAY_DIRECTORY_ORIGIN);
        peeks++;
        return await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ version: 1, kind: 'one-time' }),
        });
      }
      if (url.pathname.endsWith('/fetch')) fetches++;
      return await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' });
    });
    const page = await context.newPage();
    page.on('console', message => {
      if (/content security policy|violates.*directive/iu.test(message.text())) cspErrors.push(message.text());
    });
    const fake = `#v1;b=${'A'.repeat(22)};k=${'A'.repeat(43)};fp=fy_daemon_${'D'.repeat(43)}`;
    const response = await page.goto(`${origin}/get${fake}`);
    expect(response?.headers()['content-security-policy']).toContain('connect-src');
    await page.getByRole('button', { name: 'Pair a machine', exact: true }).waitFor({ timeout: 60_000 });
    await page.getByText('Opening uses it up.', { exact: true }).waitFor({ timeout: 60_000 });
    expect(new URL(page.url()).hash).toBe('');
    expect(peeks).toBeGreaterThan(0);
    expect(fetches).toBe(0);
    expect(await page.title()).not.toContain('A'.repeat(43));
    expect(cspErrors).toEqual([]);
    // Leave the app for an inert document, then exercise the browser's real Back traversal.
    await page.goto('about:blank');
    await page.goBack();
    await page.waitForURL(`${origin}/get`);
    expect(new URL(page.url()).pathname).toBe('/get');
    expect(new URL(page.url()).hash).toBe('');
    expect(fetches).toBe(0);
  } finally {
    await context.close();
  }
}, 120_000);
