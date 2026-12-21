import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';
import { cdpTap } from '../../support/cdp-tap.ts';
const rate = Number(process.env.DSC_CPU_THROTTLE ?? 1);
const guarded = process.env.PROBE_GUARDED !== '0';
const scale = Number(process.env.PROBE_SCALE ?? 1);
const root = await mkdtemp(join(tmpdir(), 'probe-lag-'));
const page = guarded
  ? '<body style="margin:0;background:#fff"><input id=s type=password style="position:absolute;left:30px;top:40px;width:240px;height:40px;border:0;padding:0" value="synthetic-secret-1"></body>'
  : '<body style="margin:0"><h1>still</h1></body>';
const site = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }),
});
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
const context = await chromium.launchPersistentContext(join(root, 'profile'), {
  executablePath,
  headless: true,
  viewport: null,
  args: ['--no-sandbox', '--no-proxy-server', '--remote-debugging-port=0'],
});
const cdp = Number((await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0]);
const wire = await cdpTap(cdp);
const client = await BrowserWorkerClient.connect({
  start: REAL_WORKER().start,
  clock: wallClock(),
  endpoint: wire.endpoint,
  stageDirectory: join(root, 'stage'),
  environment: { HOME: process.env.HOME, PATH: process.env.PATH },
  frameIntervalMs: 0,
});
const before = new Set(context.pages());
const pageId = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/` })).actedPageId;
const raw = context.pages().find(p => !before.has(p))!;
if (rate > 1) await (await context.newCDPSession(raw)).send('Emulation.setCPUThrottlingRate', { rate });
const sent: string[] = [];
const t0 = Date.now();
wire.state.trace = [];
await client.startScreencast(pageId, { width: 390, height: 700, scale }, f =>
  sent.push(`${Date.now() - t0}ms sent scale=${f.scale ?? 1}`),
);
await Bun.sleep(9000);
const out: string[] = [];
let end = 0;
for (const e of wire.state.trace) {
  if (e.kind === 'shot-start') out.push(`${e.at - t0} shot-start`);
  else if (e.kind === 'shot-end') {
    end = e.at;
    out.push(`${e.at - t0} shot-end`);
  } else
    out.push(
      `${e.at - t0} frame rendered=${e.rendered === undefined ? '-' : Math.round(e.rendered - t0)} lagAfterLastShotEnd=${end ? e.at - end : '-'} renderedMinusEnd=${e.rendered === undefined || !end ? '-' : Math.round(e.rendered - end)}`,
    );
}
console.log(`rate=${rate} guarded=${guarded} scale=${scale} shots=${wire.state.shots}`);
console.log(out.join('\n'));
console.log(sent.join('\n'));
await client.stopScreencast(pageId, () => undefined);
await client.close();
wire.close();
await context.close();
site.stop(true);
await rm(root, { recursive: true, force: true });
process.exit(0);
