/** SCRATCH PROBE (never merged): what Chrome requests for a site's icon on first / second / reloaded / restarted visits, and what the worker's reader sees. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext } from 'playwright-core';
import { chromeLaunchArguments } from '../../../daemon/worker/control/policy.ts';
import { type IconSession, SeenIcons } from '../../../daemon/worker/adapters/favicon-seen.ts';

setDefaultTimeout(120_000);
import { crc32, deflateSync } from 'node:zlib';
/** A real, decodable 32x32 RGBA PNG (a red disc on blue): a corrupt stand-in is never stored by Chrome. */
function makePng(size: number): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x += 1) {
      const inside = (x - size / 2) ** 2 + (y - size / 2) ** 2 < (size / 3) ** 2;
      const at = y * (size * 4 + 1) + 1 + x * 4;
      raw[at] = inside ? 200 : 30; raw[at + 1] = 40; raw[at + 2] = inside ? 40 : 200; raw[at + 3] = 255;
    }
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = makePng(32);
const hits: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/i/')) {
      hits.push(pathname);
      return new Response(PNG, { headers: { 'content-type': 'image/png', 'cache-control': pathname.includes('nostore') ? 'no-store' : 'max-age=3600' } });
    }
    if (pathname === '/favicon.ico') return new Response('no', { status: 404 });
    return new Response(`<!doctype html><title>${pathname}</title><link rel="icon" href="/i/${pathname.startsWith('/n') ? 'nostore' : 'cached'}.png">`, {
      headers: { 'content-type': 'text/html' },
    });
  },
});
const base = `http://site.test:${server.port}`;
const profile = mkdtempSync(join(tmpdir(), 'icon-probe-'));
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
let chrome: ReturnType<typeof Bun.spawn> | undefined;
let port = 9400;
const launch = async (): Promise<BrowserContext> => {
  port += 1;
  const argv = chromeLaunchArguments(executablePath ?? 'google-chrome', profile, { kind: 'port', port }, { width: 1280, height: 800 }, 'linux', { headless: true });
  chrome = Bun.spawn([...argv, '--host-resolver-rules=MAP site.test 127.0.0.1'], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  return browser.contexts()[0] as BrowserContext;
};
const stop = async (context: BrowserContext): Promise<void> => {
  await context.browser()?.close().catch(() => undefined);
  chrome?.kill('SIGTERM');
  await chrome?.exited;
};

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
  const found = await seen.read(`${base}/i/${path.startsWith('/n') ? 'nostore' : 'cached'}.png`, loader);
  console.log(
    `PROBE ${label}: server icon requests=${hits.length - before} workerSeesIcon=${found === undefined ? 'NO' : `yes tooLarge=${found.tooLarge}`}`,
  );
}

function dump(label: string): void {
  const dir = join(profile, 'Default');
  console.log(`PROBE ${label}: files ${require('node:fs').readdirSync(dir).filter((n: string) => /Favicon|History|Network/.test(n)).join(',')}`);
  const history = join(dir, 'History');
  if (existsSync(history)) {
    const hc = join(profile, `hist-${Date.now()}`);
    copyFileSync(history, hc);
    for (const suffix of ['-journal', '-wal']) if (existsSync(history + suffix)) copyFileSync(history + suffix, hc + suffix);
    const h = new Database(hc, { readonly: true });
    console.log(`PROBE ${label}: History urls=${JSON.stringify(h.query('select url from urls').all())}`);
    h.close();
  }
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
    const context = await launch();
    const file = join(profile, 'Default', 'Favicons');
    const t0 = Date.now();
    await visit(context, 'first visit /a', '/a');
    const rows = (copyTo?: string): string => {
      try {
        let path = file;
        if (copyTo !== undefined) { copyFileSync(file, copyTo); path = copyTo; }
        const db = new Database(path, { readonly: true });
        const n = db.query('select count(*) c from icon_mapping').get() as { c: number };
        db.close();
        return String(n.c);
      } catch (e) { return 'FAIL ' + String(e).slice(0, 60); }
    };
    let appeared = -1;
    for (let i = 0; i < 60; i += 1) {
      const direct = rows();
      const copy = rows(join(profile, 'c-' + i));
      console.log(`PROBE t=${Date.now() - t0}ms direct-open=${direct} copy-open=${copy}`);
      if (copy === '1' || Number(copy) > 0) { appeared = Date.now() - t0; break; }
      await new Promise(r => setTimeout(r, 500));
    }
    console.log('PROBE mapping row visible after ms:', appeared);
    await stop(context);
  });
});
