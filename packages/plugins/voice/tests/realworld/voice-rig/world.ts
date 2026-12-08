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
import { bunWorkers } from '../../../../../core/kernel/host/adapters/process.ts';
import { startShaper, type LinkProfile, type Shaper } from '../../../../../../scripts/test/shaper/index.ts';
import { DOWNLINK_UNIT_BYTES, decodeDownlinkUnit, decodeReplyDownlinkUnit } from '../../../contract/index.ts';
import { startReplyThread, startSpeechThread } from '../../../daemon/adapters/worker-speech-thread.ts';
import type { ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { replyNativeThreads, REPLY_FILES } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { nativeTargetFor, type NativeParts } from '../../../daemon/lib/native/catalog.ts';
import { VoiceStream } from '../../../daemon/lib/stream/session.ts';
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
    start: kind =>
      kind === 'native' ? (nativeHost('speech') as SpeechThread) : startSpeechThread(bunWorkers(), afterClock as never),
    availableMemory: () => undefined,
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
    start: kind =>
      kind === 'native' ? (nativeHost('reply') as ReplyThread) : startReplyThread(bunWorkers(), afterClock as never),
    availableMemory: () => undefined,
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
  return {
    speech,
    reply,
    stop: async () => {
      await speech.unload();
      await reply.unload();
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

/** Builds the scene bundle once. */
export async function buildScene(work: string): Promise<{ css: string; js: string }> {
  const built = Bun.spawn([process.execPath, sceneBuilder, '--out', join(work, 'scene'), '--entry', './scene.tsx'], {
    cwd: import.meta.dir,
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

/** Reads a downlink frame of either size. */
export const snapshotOf = (frame: Uint8Array) =>
  frame.byteLength === DOWNLINK_UNIT_BYTES
    ? { snapshot: decodeDownlinkUnit(frame), pcm: new Int16Array(0) }
    : decodeReplyDownlinkUnit(frame);

export function startBridge(engines: Engines, scene: { css: string; js: string }, onLoopEvent?: () => void): Bridge {
  let stamps = freshStamps();
  let streamId = 'rig';
  let rows: { n: number; id: string; text: string }[] = [];
  const claimed = new Set<string>();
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
            const { snapshot, pcm } = snapshotOf(bytes);
            const at = epoch();
            if (snapshot.state === 'working' && !wasWorking) stamps.workingOutAt.push(at);
            wasWorking = snapshot.state === 'working';
            if (speakPending && pcm.some(sample => sample !== 0)) {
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
          clock: realClock as never,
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
          entry: {
            enter: ferret => !claimed.has(ferret) && !!claimed.add(ferret),
            leave: ferret => void claimed.delete(ferret),
          },
          onEnd: () => undefined,
          log: { info: () => undefined },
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
      claimed.clear();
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
}): Promise<RigLog> {
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (executablePath === null) throw new Error('no Chrome on PATH');
  (globalThis as unknown as { __rigConfig: string }).__rigConfig = JSON.stringify({
    ws: `ws://127.0.0.1:${String(options.links.stream.port)}/stream`,
    transcript: `http://127.0.0.1:${String(options.links.http.port)}/transcript`,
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
    await tab.goto(`http://127.0.0.1:${String(options.bridgePort)}/`);
    await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
    await tab.locator('[data-voice-mode-start]').click();
    await tab.locator('[data-voice-mode="on"]').waitFor({ state: 'visible', timeout: 180_000 });
    options.onMicOpen();
    await Bun.sleep(options.seconds * 1000);
    await options.beforeEnd?.();
    const log = (await tab.evaluate(() => (globalThis as unknown as { __rig: unknown }).__rig)) as RigLog;
    await tab
      .locator('[data-voice-mode-end]')
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    return log;
  } finally {
    await browser.close();
  }
}
