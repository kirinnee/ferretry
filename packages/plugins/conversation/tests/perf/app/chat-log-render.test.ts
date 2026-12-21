import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

for (const initialRows of [500, 20_000])
  test(`records long tasks at 50 rows per second with ${initialRows} loaded rows`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'chat-log-render-'));
    let server: ReturnType<typeof Bun.serve> | undefined;
    const child = Bun.spawn(
      [
        process.execPath,
        sceneBuilder,
        '--out',
        directory,
        '--entry',
        resolve(import.meta.dir, '../fixtures/chat-log-render.tsx'),
      ],
      { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`chat scene build failed (${code}): ${stderr}\n${stdout}`);
    const manifest = JSON.parse(stdout.trim().split('\n').at(-1)!) as { css: string; js: string };
    const [css, js] = await Promise.all([readFile(manifest.css, 'utf8'), readFile(manifest.js, 'utf8')]);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>
    html,body,#root{height:100%;margin:0}.scene-chat{position:fixed;inset:0;display:flex;flex-direction:column}
    .fy-transcript-shell{min-height:0;flex:1 1 auto;width:100%;max-width:760px;margin:auto;padding:0 16px;box-sizing:border-box}
    </style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: request =>
        new URL(request.url).pathname === '/app.js'
          ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
          : new Response(html, { headers: { 'content-type': 'text/html' } }),
    });
    const page = await (await sharedChromium()).newPage({ viewport: { width: 1280, height: 900 } });
    const session = await page.context().newCDPSession(page);
    try {
      await page.goto(`${server.url.href}?rows=${initialRows}`);
      await page.waitForFunction(
        () => (window as unknown as { chatStress: { ready: boolean } }).chatStress?.ready,
        {},
        { timeout: 180_000 },
      );
      await session.send('HeapProfiler.collectGarbage');
      const heapLoaded = (await session.send('Runtime.getHeapUsage')).usedSize;
      const domLoaded = await session.send('Memory.getDOMCounters');
      const measured = await page.evaluate(
        async () =>
          await (
            window as unknown as {
              chatStress: {
                stream: () => Promise<{
                  rows: number;
                  bottom: boolean;
                  longTasks: number;
                  scroll: { top: number; height: number; client: number };
                }>;
              };
            }
          ).chatStress.stream(),
      );
      await session.send('HeapProfiler.collectGarbage');
      const heapAfter = (await session.send('Runtime.getHeapUsage')).usedSize;
      console.log('CHAT-SWITCH DOM', JSON.stringify({ initialRows, ...measured, heapLoaded, heapAfter, domLoaded }));
      expect(measured.rows).toBe(initialRows + 150);
      expect(measured.bottom).toBe(true);
      expect(measured.scroll.top + measured.scroll.client).toBe(measured.scroll.height);
    } finally {
      await session.detach();
      await page.close();
      server.stop(true);
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);
