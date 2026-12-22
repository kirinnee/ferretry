/** SCRATCH PROBE (never merged): what Chrome requests for a site's icon on first / second / reloaded / restarted visits, and what the worker's reader sees. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext } from 'playwright-core';
import { type IconSession, SeenIcons } from '../../../daemon/worker/adapters/favicon-seen.ts';

setDefaultTimeout(120_000);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAIUlEQVR4nGP8z8Dwn4ECwESJ5lEDRg0YNWDUgFEDBgcAAMn6AQ8mRdgvAAAAAElFTkSuQmCC',
  'base64',
);
const hits: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/i/')) {
      hits.push(pathname);
      return new Response(PNG, { headers: { 'content-type': 'image/png', 'cache-control': 'max-age=3600' } });
    }
    if (pathname === '/favicon.ico') return new Response('no', { status: 404 });
    return new Response(`<!doctype html><title>${pathname}</title><link rel="icon" href="/i/site.png">`, {
      headers: { 'content-type': 'text/html' },
    });
  },
});
const base = `http://127.0.0.1:${server.port}`;
const profile = mkdtempSync(join(tmpdir(), 'icon-probe-'));
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
const launch = async (): Promise<BrowserContext> =>
  await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--no-first-run', '--disable-features=Translate,MediaRouter,BackForwardCache'],
  });

async function visit(context: BrowserContext, label: string, path: string, reload = false): Promise<void> {
  const before = hits.length;
  const page = reload ? (context.pages().at(-1) ?? (await context.newPage())) : await context.newPage();
  const session = await context.newCDPSession(page);
  const seen = new SeenIcons(session as unknown as IconSession);
  await seen.attach();
  if (reload) await page.reload();
  else await page.goto(`${base}${path}`);
  await new Promise(resolve => setTimeout(resolve, 3_000));
  const loader = seen.loaderId() ?? '';
  const found = await seen.read(`${base}/i/site.png`, loader);
  console.log(
    `PROBE ${label}: server icon requests=${hits.length - before} workerSeesIcon=${found === undefined ? 'NO' : `yes tooLarge=${found.tooLarge}`}`,
  );
}

function dump(label: string): void {
  const file = join(profile, 'Default', 'Favicons');
  if (!existsSync(file)) return console.log(`PROBE ${label}: no Favicons file`);
  const copy = join(profile, `copy-${Date.now()}`);
  copyFileSync(file, copy);
  for (const suffix of ['-journal', '-wal'])
    if (existsSync(file + suffix)) copyFileSync(file + suffix, copy + suffix);
  const db = new Database(copy, { readonly: true });
  const mapping = db.query('select page_url, icon_id from icon_mapping').all();
  const icons = db.query('select id, url, icon_type from favicons').all();
  const bitmaps = db.query('select icon_id, width, height, length(image_data) as bytes, last_updated from favicon_bitmaps').all();
  console.log(`PROBE ${label}: Favicons mapping=${JSON.stringify(mapping)} icons=${JSON.stringify(icons)} bitmaps=${JSON.stringify(bitmaps)}`);
  db.close();
}

describe('icon profile probe', () => {
  it('runs', async () => {
    let context = await launch();
    console.log('PROBE chrome', context.browser()?.version());
    await visit(context, '1 first visit A', '/a');
    dump('after visit 1 (Chrome running)');
    await visit(context, '2 second visit A, same run', '/a');
    await visit(context, '3 reload of A', '/a', true);
    await visit(context, '4 other page B same origin', '/b');
    await context.close();
    dump('after close');
    context = await launch();
    await visit(context, '5 visit A after restart', '/a');
    await visit(context, '6 visit B after restart', '/b');
    await visit(context, '7 new page C after restart', '/c');
    dump('end');
    await context.close();
  });
});
