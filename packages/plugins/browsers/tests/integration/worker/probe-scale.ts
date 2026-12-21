import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
const root = await mkdtemp(join(tmpdir(), 'probe-'));
const context = await chromium.launchPersistentContext(join(root, 'p'), {
  executablePath,
  headless: true,
  viewport: null,
  args: ['--no-sandbox'],
});
const page = await context.newPage();
await page.setContent(
  '<body style="margin:0"><div style="height:1px;background:#000;margin-top:100px"></div><canvas id=c></canvas><script>setInterval(()=>{document.body.style.background=Math.random()>0.5?"#eee":"#ddd"},50)</script>',
);
const s = await context.newCDPSession(page);
const png = (b64: string) => {
  const b = Buffer.from(b64, 'base64');
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
};
const jpg = (b64: string) => {
  const b = Buffer.from(b64, 'base64');
  for (let i = 2; i < b.length; ) {
    if (b[i] === 0xff && (b[i + 1] === 0xc0 || b[i + 1] === 0xc2))
      return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`;
    i += 2 + b.readUInt16BE(i + 2);
  }
  return '?';
};
for (const dsf of [1, 2, 3]) {
  await s.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 700,
    deviceScaleFactor: dsf,
    mobile: false,
  });
  console.log('dsf', dsf, 'dpr', await page.evaluate(() => devicePixelRatio));
  const a = await s.send('Page.captureScreenshot', { format: 'png' });
  console.log(' captureScreenshot no clip', png(a.data));
  const b = await s.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: 390, height: 700, scale: 1 },
  });
  console.log(' captureScreenshot clip scale1', png(b.data));
  const c = await s.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: 390, height: 700, scale: 1 / dsf },
  });
  console.log(' captureScreenshot clip scale 1/dsf', png(c.data));
  for (const max of [390 * dsf, 4000]) {
    let meta: unknown;
    let size = '';
    const done = new Promise<void>(res =>
      s.once('Page.screencastFrame', async (e: { data: string; sessionId: number; metadata: unknown }) => {
        meta = e.metadata;
        size = jpg(e.data);
        await s.send('Page.screencastFrameAck', { sessionId: e.sessionId });
        res();
      }),
    );
    await s.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 50,
      maxWidth: max,
      maxHeight: max * 2,
      everyNthFrame: 1,
    });
    await done;
    await s.send('Page.stopScreencast');
    console.log(' screencast max', max, 'frame', size, JSON.stringify(meta));
  }
}
await context.close();
process.exit(0);
