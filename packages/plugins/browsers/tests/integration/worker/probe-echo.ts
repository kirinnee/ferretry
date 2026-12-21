import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
const root = await mkdtemp(join(tmpdir(), 'probe-echo-'));
const site = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () =>
    new Response(
      '<body style="margin:0"><h1>still</h1><div style="height:1px;background:#000;margin:50px 20px"></div>',
      { headers: { 'content-type': 'text/html' } },
    ),
});
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
const context = await chromium.launchPersistentContext(join(root, 'profile'), {
  executablePath,
  headless: true,
  viewport: null,
  args: ['--no-sandbox', '--no-proxy-server'],
});
const page = await context.newPage();
await page.goto(`http://127.0.0.1:${String(site.port)}/`);
const s = await context.newCDPSession(page);
const t0 = performance.now();
const ev: string[] = [];
s.on('Page.screencastFrame', async (e: { sessionId: number; data: string }) => {
  ev.push(`${Math.round(performance.now() - t0)} frame ${e.data.length}`);
  await s.send('Page.screencastFrameAck', { sessionId: e.sessionId });
});
for (const dsf of [1, 2]) {
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 700,
    deviceScaleFactor: dsf,
    mobile: false,
  });
  await s.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 50,
    maxWidth: 390,
    maxHeight: 700,
    everyNthFrame: 1,
  });
  await Bun.sleep(800);
  for (const [name, params] of [
    ['surface', { format: 'jpeg', quality: 50, fromSurface: true }],
    ['surface2', { format: 'jpeg', quality: 50, fromSurface: true }],
    ['nosurface', { format: 'jpeg', quality: 50, fromSurface: false }],
    ['nosurface2', { format: 'jpeg', quality: 50, fromSurface: false }],
  ] as const) {
    ev.push(`${Math.round(performance.now() - t0)} --- dsf${dsf} shot ${name}`);
    const shot = (await s.send('Page.captureScreenshot', params as never)) as { data: string };
    const dims = await page.evaluate(async (b: string) => {
      const i = new Image();
      i.src = 'data:image/jpeg;base64,' + b;
      await i.decode();
      return [i.width, i.height];
    }, shot.data);
    ev.push('    shot dims ' + JSON.stringify(dims) + ' bytes ' + shot.data.length);
    ev.push(`${Math.round(performance.now() - t0)} --- shot done`);
    await Bun.sleep(700);
  }
  await s.send('Page.stopScreencast');
}
console.log(ev.join('\n'));
await context.close();
site.stop(true);
await rm(root, { recursive: true, force: true });
