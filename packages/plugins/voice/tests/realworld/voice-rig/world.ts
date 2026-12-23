/**
 * The rig's world: the daemon's REAL speech engine and reply voice (Kokoro), the daemon's real `VoiceStream` behind a
 * WebSocket bridge, a fake agent (a recorder for what the machine sends, and a transcript the rig appends `<voice>` rows
 * to), two link shapers per profile (one for the stream, one for the phone's transcript poll), and a real Chrome playing a
 * recorded clip into the SHIPPED voice mode. Everything here is test-only; the product is not touched.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { startShaper, type LinkProfile, type Shaper } from '../../../../../../scripts/test/shaper/index.ts';
import { decodeDownlinkUnit, downlinkUnitBytesOf, type LinkClass } from '../../../contract/index.ts';
import { realCodecs } from '../../support/daemon/stream-codec.ts';
import type { KeywordThread, ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { KeywordEngine } from '../../../daemon/lib/engine/keyword-engine.ts';
import { KEYWORD_LINES, type KeywordPort } from '../../../daemon/lib/stream/keyword-spotter.ts';
import { replyNativeThreads, REPLY_FILES } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { nativeTargetFor, type NativeParts } from '../../../daemon/lib/native/catalog.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';
import type { RigLog } from './scene.tsx';

/**
 * The app's scene builder script. Resolved by path, NOT imported: the package's index also registers test-runner hooks, which
 * refuse to load outside `bun test`.
 */
const sceneBuilder = new URL('./build-scene.ts', import.meta.resolve('@ferretry/app/testing/browser')).pathname;

/** Epoch milliseconds on this box: the phone's stamps use the same formula, so the two subtract. */
export const epoch = (): number => performance.timeOrigin + performance.now();

export const realClock = {
  nowMs: () => performance.now(),
  every: (interval: number, fn: () => void) => {
    const timer = setInterval(fn, interval);
    return () => clearInterval(timer);
  },
  after: (delay: number, fn: () => void) => {
    const timer = setTimeout(fn, delay);
    return () => clearTimeout(timer);
  },
};

const afterClock = { after: (delay: unknown, fn: () => void) => realClock.after(delay as number, fn) };

export interface Engines {
  readonly speech: SpeechEngine;
  /** The keyword spotter, when the rig is asked for one (`FY_VOICE_KWS=1`): a stream's, as the daemon's own feature opens it. */
  readonly spotter?: () => Promise<KeywordPort | undefined>;
  readonly reply: ReplyVoiceEngine;
  stop(): Promise<void>;
}

/** Installs (verifies) and loads both engines from the folders the other realworld tests keep. */
export async function startEngines(): Promise<Engines> {
  const speech = new SpeechEngine({
    http: { request: async url => await fetch(url, { redirect: 'manual' }) },
    files: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? '/tmp/claude-1000/vc-native-bench/real/speech'),
    native: nativeFor(process.env.FY_STT_ENGINE),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => nativeHost('speech') as SpeechThread,
    log: { info: () => undefined, warn: () => undefined },
  });
  const native: NativeParts = {
    target: process.env.FY_REPLY_ENGINE === 'wasm' ? undefined : nativeTargetFor(process.platform, process.arch),
    threads: () => replyNativeThreads(availableParallelism()),
    platform: `${process.platform}-${process.arch}`,
  };
  const reply = new ReplyVoiceEngine({
    native,
    http: { request: async (url, init) => await fetch(url, init) },
    files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? '/tmp/claude-1000/vc-native-bench/real/reply'),
    clock: afterClock as never,
    machine: () => 'rig machine',
    start: () => nativeHost('reply') as ReplyThread,
    log: { info: () => undefined, warn: () => undefined },
    catalog: REPLY_FILES,
  });
  await speech.install();
  await speech.settled();
  const view = await speech.view();
  if (view.state !== 'ready') throw new Error(`the speech engine is not ready: ${JSON.stringify(view)}`);
  await reply.install();
  await reply.settled();
  const replyView = await reply.view();
  if (replyView.state !== 'ready') throw new Error(`the reply voice is not ready: ${JSON.stringify(replyView)}`);
  // Load both models now (the first stream of a real machine pays this once; the rig must not time it inside a phone session).
  await speech.transcribe(new Float32Array(16_000));
  await reply.warm();
  // The keyword spotter (`FY_VOICE_KWS=1`): the native library from `FY_VOICE_NATIVE_DIR` and the model files from `FY_VOICE_KWS_DIR`, one file
  // per role, in a speech thread of the same host (what the daemon's engine feature does).
  const keywords =
    process.env.FY_VOICE_KWS === '1'
      ? new KeywordEngine({
          http: { request: async url => await fetch(url, { redirect: 'manual' }) },
          clock: afterClock as never,
          engineFiles: new DiskFiles(process.env.FY_VOICE_NATIVE_DIR ?? '/tmp/claude-1000/c59-acc/speech'),
          files: new DiskFiles(process.env.FY_VOICE_KWS_DIR ?? '/tmp/claude-1000/kws-build-dl/model'),
          native: nativeFor(undefined),
          start: () => nativeHost('speech') as KeywordThread,
          keywords: KEYWORD_LINES,
          enabled: () => true,
          log: { info: () => undefined, warn: message => process.stderr.write(`kws: ${message}\n`) },
        })
      : undefined;
  return {
    speech,
    ...(keywords === undefined ? {} : { spotter: async () => await keywords.open() }),
    reply,
    stop: async () => {
      await speech.unload();
      await reply.unload();
      await keywords?.unload();
    },
  };
}

/** What the MACHINE saw during one run, stamped on the host clock. */
export interface HostStamps {
  firstUnitAt: number | undefined;
  readonly sent: { at: number; message: string; sendId: string }[];
  readonly speakFrameAt: number[];
  /** First downlink frame with a non-zero reply sample after each speak frame. */
  readonly replyAudioOutAt: number[];
  /** Each time a downlink snapshot said `working` after not saying it. */
  readonly workingOutAt: number[];
  agentWroteAt: number | undefined;
  closedAt: number | undefined;
  readonly start: unknown[];
}

const freshStamps = (): HostStamps => ({
  firstUnitAt: undefined,
  sent: [],
  speakFrameAt: [],
  replyAudioOutAt: [],
  workingOutAt: [],
  agentWroteAt: undefined,
  closedAt: undefined,
  start: [],
});

export interface Bridge {
  readonly port: number;
  /** A new run: fresh stamps, an empty transcript. */
  begin(streamId: string): HostStamps;
  /** The fake agent writes one assistant row into the transcript (the host stamps it first). */
  agentSays(text: string): void;
  stop(): void;
}

/** Builds the scene bundle once: `./scene.tsx` of `from` (this folder by default; another rig builds its own). */
export async function buildScene(work: string, from: string = import.meta.dir): Promise<{ css: string; js: string }> {
  const built = Bun.spawn([process.execPath, sceneBuilder, '--out', join(work, 'scene'), '--entry', './scene.tsx'], {
    cwd: from,
    // The scene cache is keyed by files a rig's own scene is not among: an edited scene must never be served its older bundle.
    env: { ...process.env, FY_FIXTURE_CACHE: 'off' },
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(built.stdout).text(),
    new Response(built.stderr).text(),
    built.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${String(code)}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
}

export const newNonce = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('');

/**
 * The class the rig's browser opens its stream in: a page with no round trip yet is on a cold link, which is class A (the rig has no
 * Connections to measure one; `voice-6`'s phones are told theirs).
 */
const RIG_CLASS: LinkClass = 'a';

/** Reads a downlink frame of the class: its snapshot and the Opus packets of its audio area. */
export const snapshotOf = (frame: Uint8Array, linkClass?: LinkClass) =>
  decodeDownlinkUnit(
    linkClass ?? (['clean', 'a'] as const).find(known => downlinkUnitBytesOf(known) === frame.byteLength) ?? RIG_CLASS,
    frame,
  );

/** What the stream logs (its own codes and counts, never a word), for a rig that keeps a log. */
export type StreamLog = (message: string, fields?: Record<string, string | number | boolean>) => void;

export function startBridge(
  engines: Engines,
  scene: { css: string; js: string },
  onLoopEvent?: () => void,
  streamLog?: StreamLog,
  /** Parts of the stream a rig adds or replaces (the speaker lock's embedder): none for the rigs that do not measure it. */
  extraParts?: Partial<StreamParts>,
): Bridge {
  let stamps = freshStamps();
  let streamId = 'rig';
  let rows: { n: number; id: string; text: string }[] = [];
  const streams = new Map<unknown, VoiceStream>();
  const arms = new Map<unknown, () => void>();
  const cors = { 'access-control-allow-origin': '*' };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, bun) => {
      const url = new URL(request.url);
      if (url.pathname === '/stream') return bun.upgrade(request) ? undefined : new Response('no', { status: 400 });
      if (url.pathname === '/transcript') {
        const after = Number(url.searchParams.get('after') ?? '0');
        return Response.json({ rows: rows.filter(row => row.n > after) }, { headers: cors });
      }
      if (url.pathname === '/app.js') return new Response(scene.js, { headers: { 'content-type': 'text/javascript' } });
      // The microphone's worklet, built from the shipped source by the rig's runner, under the name the page's Trusted Types allowance accepts.
      if (url.pathname === '/assets/mic-worklet-rig.js')
        return new Response((globalThis as unknown as { __rigWorklet?: string }).__rigWorklet ?? '', {
          headers: { 'content-type': 'text/javascript' },
        });
      const config = (globalThis as unknown as { __rigConfig?: string }).__rigConfig ?? '{}';
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><style>${scene.css}</style></head><body><div id="root"></div><script>window.__cfg=${config}</script><script type="module" src="/app.js"></script></body></html>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
    websocket: {
      open: async ws => {
        let wasWorking = false;
        let speakPending = false;
        const downstream: SocketDownstream = {
          send: frame => {
            const bytes = frame as Uint8Array;
            const { snapshot, packets } = snapshotOf(bytes);
            const at = epoch();
            if (snapshot.state === 'working' && !wasWorking) stamps.workingOutAt.push(at);
            wasWorking = snapshot.state === 'working';
            if (speakPending && packets.length > 0) {
              speakPending = false;
              stamps.replyAudioOutAt.push(at);
            }
            ws.send(bytes);
            onLoopEvent?.();
            return bytes.byteLength;
          },
          close: () => undefined,
          // Behind the shaper this stays near 0 (it reads the stream's upstream eagerly), so the daemon's 64 KB overload close cannot fire here: declared in the README.
          bufferedBytes: () => ws.getBufferedAmount(),
        };
        const stream = new VoiceStream({
          engine: engines.speech,
          reply: engines.reply,
          spotter: engines.spotter,
          clock: realClock as never,
          codecs: realCodecs(),
          downstream,
          streamId,
          nonce: newNonce,
          send: async (_ferret, message, sendId) => {
            stamps.sent.push({ at: epoch(), message, sendId });
            return { ok: true };
          },
          mayChat: () => true,
          resolveFerret: async reference => reference,
          recordSent: () => undefined,
          claimFerret: () => () => undefined,
          onEnd: () => undefined,
          log: { info: (message, fields) => streamLog?.(message, fields) },
          ...extraParts,
        });
        streams.set(ws, stream);
        // A speak frame arms the next reply sound to be stamped as the first one out.
        arms.set(ws, () => {
          speakPending = true;
        });
        await stream.open();
      },
      message: (ws, message) => {
        const stream = streams.get(ws);
        if (typeof message === 'string') {
          const at = epoch();
          try {
            const frame = JSON.parse(message) as { t?: string };
            if (frame.t === 'start') stamps.start.push(frame);
            if (frame.t === 'speak') {
              stamps.speakFrameAt.push(at);
              arms.get(ws)?.();
            }
          } catch {
            // The stream reports a frame it cannot read.
          }
          stream?.fromClient(message);
        } else {
          stamps.firstUnitAt ??= epoch();
          stream?.fromClient(new Uint8Array(message));
        }
      },
      close: ws => {
        stamps.closedAt ??= epoch();
        streams.get(ws)?.close();
        streams.delete(ws);
        arms.delete(ws);
      },
    },
  });
  return {
    port: server.port ?? 0,
    begin: id => {
      streamId = id;
      rows = [];
      stamps = freshStamps();
      return stamps;
    },
    agentSays: text => {
      stamps.agentWroteAt = epoch();
      rows.push({ n: rows.length + 1, id: `row-${String(rows.length + 1)}`, text });
    },
    stop: () => server.stop(true),
  };
}

export interface Links {
  readonly stream: Shaper;
  readonly http: Shaper;
  stop(): void;
}

/** Two shapers of the same profile in front of the bridge: the stream's, and the phone's transcript poll's. */
export const startLinks = (profile: LinkProfile, bridgePort: number): Links => {
  const upstream = { hostname: '127.0.0.1', port: bridgePort };
  const stream = startShaper({ label: 'stream', upstream, profile });
  const http = startShaper({ label: 'http', upstream, profile });
  return {
    stream,
    http,
    stop: () => {
      stream.stop();
      http.stop();
    },
  };
};

/** The fake microphone's wav on disk. */
export async function writeMic(work: string, wav: Uint8Array): Promise<string> {
  const path = join(work, 'mic.wav');
  await writeFile(path, wav);
  return path;
}

/**
 * One phone session: a fresh Chrome whose fake microphone plays `wav` once, voice mode on over the shaped links, left to
 * run for `seconds`, then ended. Returns what the page recorded.
 */
export async function runPage(options: {
  readonly bridgePort: number;
  readonly links: Links;
  readonly wavPath: string;
  readonly seconds: number;
  readonly beforeEnd?: () => Promise<void>;
  readonly onMicOpen: () => void;
  /** Which microphone reader the page uses (the shipped switch `localStorage['fy-voice-reader']`); unset = the shipped choice. */
  readonly reader?: 'script' | 'worklet';
  /** Hold the page's main thread `ms` long, every `everyMs`, from the first unit it sends (a busy page). */
  readonly hold?: { readonly ms: number; readonly everyMs: number };
  /** The page's processor slowed this many times (a phone's, by the browser's own throttle); unset = not slowed. */
  readonly cpuSlowdown?: number;
  /** Press the microphone's Mute button this long after the first unit left the page (a real mouse press, queued while a hold lasts). */
  readonly pressMuteAfterFirstUnitMs?: number;
  /** The worklet's address is one the server does not have. */
  readonly brokenWorklet?: boolean;
  /** Told every console line the page writes. */
  readonly onConsole?: (text: string) => void;
}): Promise<RigLog> {
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (executablePath === null) throw new Error('no Chrome on PATH');
  (globalThis as unknown as { __rigConfig: string }).__rigConfig = JSON.stringify({
    ws: `ws://127.0.0.1:${String(options.links.stream.port)}/stream`,
    transcript: `http://127.0.0.1:${String(options.links.http.port)}/transcript`,
    ...(options.reader === undefined ? {} : { reader: options.reader }),
    ...(options.hold === undefined ? {} : { hold: options.hold }),
    ...(options.brokenWorklet === true ? { brokenWorklet: true } : {}),
  });
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${options.wavPath}%noloop`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  try {
    const tab = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    if (options.cpuSlowdown !== undefined) {
      const session = await tab.context().newCDPSession(tab);
      await session.send('Emulation.setCPUThrottlingRate', { rate: options.cpuSlowdown });
    }
    tab.on('console', message => options.onConsole?.(message.text()));
    tab.on('pageerror', error => options.onConsole?.(`pageerror: ${error.message}`));
    tab.on('websocket', socket => {
      options.onConsole?.(`websocket opened ${socket.url()}`);
      socket.on('close', () => options.onConsole?.('websocket closed'));
      socket.on('socketerror', message => options.onConsole?.(`websocket error ${message}`));
    });
    await tab.goto(`http://127.0.0.1:${String(options.bridgePort)}/`);
    await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
    await tab.locator('[data-voice-mode-start]').click();
    await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible', timeout: 180_000 });
    options.onMicOpen();
    const opened = Date.now();
    if (options.pressMuteAfterFirstUnitMs !== undefined) {
      // The first unit is read before any hold starts; the button is measured then, and pressed with a real mouse event at its time.
      let firstAt: number | undefined;
      while (firstAt === undefined && Date.now() - opened < 8_000) {
        firstAt = (await tab.evaluate(
          () => (globalThis as unknown as { __rig: { uplink: { at: number }[] } }).__rig.uplink[0]?.at,
        )) as number | undefined;
        if (firstAt === undefined) await Bun.sleep(10);
      }
      const box = await tab.locator('[data-voice-mode-mic-mute]').boundingBox();
      if (firstAt !== undefined && box !== null) {
        await Bun.sleep(Math.max(0, firstAt + options.pressMuteAfterFirstUnitMs - Date.now()));
        await tab.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
    }
    await Bun.sleep(Math.max(0, options.seconds * 1000 - (Date.now() - opened)));
    await options.beforeEnd?.();
    options.onConsole?.(
      `panel: ${(
        await tab
          .locator('[data-voice-mode-controls]')
          .innerText()
          .catch(() => '(none)')
      )
        .replaceAll('\n', ' / ')
        .slice(0, 200)}`,
    );
    const log = (await tab.evaluate(() => (globalThis as unknown as { __rig: unknown }).__rig)) as RigLog;
    await tab
      .locator('[data-voice-mode-start]')
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    return log;
  } finally {
    await browser.close();
  }
}
