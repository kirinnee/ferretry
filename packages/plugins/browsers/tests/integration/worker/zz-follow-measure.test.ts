/**
 * THROWAWAY MEASUREMENT (never committed to a PR): the page cast against a REAL Chrome and the REAL worker, through the real worker client
 * and the real viewer stream. What a viewer receives a second at the viewer, the CPU of Chrome / the worker / this process (the daemon's
 * side), and the wait of a key press while a cast runs. Invented pages only. One line per case, "PM <case>: {...}".
 */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext } from 'playwright-core';
import { KernelFrameClock } from '../../../daemon/stream/frame-clock.ts';
import { BrowserViewerStream } from '../../../daemon/stream/viewer-stream.ts';
import type { BrowserViewerHost, ViewerDownstream } from '../../../daemon/stream/viewer-contracts.ts';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { assembleBrowserStream, EMPTY_BROWSER_STREAM_ASSEMBLY } from '../../../contract/wire/stream.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

setDefaultTimeout(240_000);

const MOVING = `<body style="margin:0;font:16px sans-serif"><div id=t style="width:100%"></div><script>
const lines=[];for(let i=0;i<120;i++)lines.push('Line '+i+' of an invented page that scrolls: the quick brown fox jumps over the lazy dog '+(i*7919%1000));
document.getElementById('t').innerHTML=lines.map(l=>'<p style="margin:6px 8px">'+l+'</p>').join('');
let y=0;const step=()=>{y=(y+9)%2400;scrollTo(0,y);requestAnimationFrame(step)};step();</script></body>`;

const SECONDS = 8;
let root = '';
let context: BrowserContext;
let client: BrowserWorkerClient;
let site: ReturnType<typeof Bun.serve>;
const clock = new KernelFrameClock(wallClock());

/** Clock ticks (1/100 s) of every process whose command line mentions the run folder (Chrome) and of this process's children (the worker). */
const ticksOf = (pid: number): number => {
  try {
    const parts = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ') ?? [];
    return Number(parts[11]) + Number(parts[12]);
  } catch {
    return 0;
  }
};
const pidsMatching = (test: (cmd: string, ppid: number) => boolean): number[] =>
  readdirSync('/proc')
    .filter(name => /^\d+$/.test(name))
    .map(Number)
    .filter(pid => {
      try {
        const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
        const ppid = Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ')[1]);
        return test(cmd, ppid);
      } catch {
        return false;
      }
    });
const sample = () => ({
  chrome: pidsMatching(cmd => cmd.includes(root)).reduce((sum, pid) => sum + ticksOf(pid), 0),
  worker: pidsMatching((_cmd, ppid) => ppid === process.pid).reduce((sum, pid) => sum + ticksOf(pid), 0),
  daemon: ticksOf(process.pid),
});
const cpu = (a: ReturnType<typeof sample>, b: ReturnType<typeof sample>, seconds: number) => ({
  chrome: +((b.chrome - a.chrome) / seconds).toFixed(1),
  worker: +((b.worker - a.worker) / seconds).toFixed(1),
  daemon: +((b.daemon - a.daemon) / seconds).toFixed(1),
});

/** One viewer as the daemon builds it: the real stream over the real client, with its own listener and its own pace. */
async function viewer(pageId: string, name: string, wish?: string) {
  let pictures = 0;
  const timeline: string[] = [];
  const born = Date.now();
  let lastBytes = 0;
  let lastAt = 0;
  let assembly = EMPTY_BROWSER_STREAM_ASSEMBLY;
  const downstream: ViewerDownstream = {
    send: frame => {
      if (typeof frame === 'string') return undefined;
      const step = assembleBrowserStream(assembly, frame);
      if (step.ok) {
        assembly = step.assembly;
        pictures += step.envelopes.length;
        if (step.envelopes.length > 0) {
          lastBytes = step.envelopes.at(-1)?.byteLength ?? 0;
          timeline.push(`${String(Date.now() - born)}:${String(lastBytes)}`);
          lastAt = Date.now();
        }
      }
      return undefined;
    },
    close: () => undefined,
  };
  let listener: ((frame: never) => void) | undefined;
  const host: BrowserViewerHost = {
    attachViewer: async (_session, onFrame, _terminal, onStopped) => {
      listener = onFrame as never;
      await client.startScreencast(pageId, { width: 1280, height: 800 }, onFrame, () => onStopped?.(pageId));
      return { viewerId: name, detach: () => void client.stopScreencast(pageId, onFrame) };
    },
    pictureMode: (_session, _viewer, castMs) => {
      if (listener !== undefined)
        (client as unknown as { setScreencastPace?: (...a: unknown[]) => void }).setScreencastPace?.(
          pageId,
          listener as never,
          castMs,
        );
    },
    dispatchHumanInput: async () => undefined,
  };
  const stream = await BrowserViewerStream.connect(host, 'session', downstream, clock);
  if (wish !== undefined) stream.fromClient(wish);
  return {
    pictures: () => pictures,
    last: () => ({ bytes: lastBytes, at: lastAt }),
    timeline: () => timeline,
    stop: () => stream.close(),
  };
}

async function keyWaits(pageId: string, count: number): Promise<{ medianMs: number; maxMs: number }> {
  const waits: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const begun = performance.now();
    await client.dispatchInput(pageId, { kind: 'key', type: 'keyDown', key: 'a' } as never);
    await client.dispatchInput(pageId, { kind: 'key', type: 'keyUp', key: 'a' } as never);
    waits.push(performance.now() - begun);
    await Bun.sleep(150);
  }
  waits.sort((a, b) => a - b);
  return { medianMs: +(waits[Math.floor(waits.length / 2)] ?? 0).toFixed(1), maxMs: +(waits.at(-1) ?? 0).toFixed(1) };
}

const WISHES = {
  'save-5': '{"picture":"save","fps":5}',
  'sharp-15': '{"picture":"sharp","fps":15}',
  'smooth-30': '{"picture":"smooth","fps":30}',
};

beforeAll(async () => {
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (!executablePath) throw new Error('needs a real Chromium on PATH');
  root = await mkdtemp(join(tmpdir(), 'follow-measure-'));
  site = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new Response(
        new URL(request.url).pathname === '/last'
          ? `${MOVING.replace('</script></body>', "setTimeout(()=>{window.stop2=true;document.body.innerHTML='';document.body.style.background='red';document.documentElement.style.background='red'},3000);</script></body>").replace('requestAnimationFrame(step)', 'if(!window.stop2)requestAnimationFrame(step)')}`
          : MOVING,
        { headers: { 'content-type': 'text/html' } },
      ),
  });
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    executablePath,
    headless: true,
    viewport: null,
    args: ['--no-sandbox', '--no-proxy-server', '--remote-debugging-port=0'],
  });
  const cdp = Number((await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0]);
  client = await BrowserWorkerClient.connect({
    start: REAL_WORKER().start,
    clock: wallClock(),
    endpoint: `http://127.0.0.1:${String(cdp)}`,
    stageDirectory: join(root, 'stage'),
    environment: {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      FY_PM_NOACK: process.env.FY_PM_NOACK,
      FY_PM_SLF: process.env.FY_PM_SLF,
      FY_PM_LOG: process.env.FY_PM_LOG,
      FY_PM_NOSTAMP: process.env.FY_PM_NOSTAMP,
    },
    profile: join(root, 'profile'),
    // NO frameIntervalMs: the cast keeps its own pace (the thing under measurement).
  });
}, 90_000);

afterAll(async () => {
  await client?.close();
  await context?.close();
  site?.stop(true);
  if (root) await rm(root, { recursive: true, force: true });
});

describe('follow measure', () => {
  const report = (name: string, data: unknown) =>
    process.stdout.write(`PM ${name} cores=${process.env.PM_CORES ?? 'all'}: ${JSON.stringify(data)}\n`);

  for (const [name, wishes] of [
    ['one viewer, asked nothing (the 15 of before)', [undefined]],
    ['one viewer, Save data 5', ['save-5']],
    ['one viewer, Sharp 15', ['sharp-15']],
    ['one viewer, Smooth 30', ['smooth-30']],
    ['two viewers, Smooth 30 + Save data 5', ['smooth-30', 'save-5']],
    ['two viewers, Smooth 30 + one that asked nothing', ['smooth-30', undefined]],
  ] as const)
    it(name, async () => {
      const page = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/` })).actedPageId;
      await Bun.sleep(1_000);
      const viewers = await Promise.all(
        wishes.map((wish, index) => viewer(page, `v${index}`, wish === undefined ? undefined : WISHES[wish])),
      );
      // The cast changes its pace at most once a second, and the first picture takes a moment: warm up two seconds.
      await Bun.sleep(2_500);
      const before = viewers.map(each => each.pictures());
      const a = sample();
      const keys = keyWaits(page, 30);
      await Bun.sleep(SECONDS * 1000);
      const b = sample();
      const waits = await keys;
      const rates = viewers.map((each, index) => +((each.pictures() - (before[index] ?? 0)) / SECONDS).toFixed(1));
      report(name, {
        picturesPerSecondAtEachViewer: rates,
        cpuTicksPerSecond100IsOneCore: cpu(a, b, SECONDS),
        keyPress: waits,
      });
      for (const each of viewers) each.stop();
      await client.closePage(page);
    });

  for (const [name, wish] of [
    ['asked nothing', undefined],
    ['Save data 5', 'save-5'],
  ] as const)
    it(`last change is not lost: ${name}`, async () => {
      // A page that scrolls for 3 s and then, once, turns plain red and stands still. The last picture must be the red one, soon.
      const page = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/last` })).actedPageId;
      const opened = Date.now();
      const watcher = await viewer(page, 'v0', wish === undefined ? undefined : WISHES[wish]);
      await Bun.sleep(15_000);
      const last = watcher.last();
      report(`last change ${name}`, {
        finalPictureBytes: last.bytes,
        finalIsThePlainPage: last.bytes < 20_000,
        tail: watcher.timeline().slice(-5).join(' '),
        lastPictureSecondsAfterTheChange: +((last.at - opened - 3_000) / 1000).toFixed(2),
      });
      watcher.stop();
      await client.closePage(page);
    });

  it('baseline: no viewer at all', async () => {
    const page = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/` })).actedPageId;
    await Bun.sleep(2_000);
    const a = sample();
    const keys = keyWaits(page, 30);
    await Bun.sleep(SECONDS * 1000);
    const b = sample();
    report('no viewer', { cpuTicksPerSecond100IsOneCore: cpu(a, b, SECONDS), keyPress: await keys });
    await client.closePage(page);
  });
});
