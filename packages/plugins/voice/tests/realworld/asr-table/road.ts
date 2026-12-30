/**
 * THE CALL'S OWN ROAD, for single short words: `bun road.ts <soundsDir>/call <engineDir> <outFile> <fast|google-small|google> <feed|chrome> <way,way,...> [streams]`.
 * The shipped VoiceStream with the shipped engine, pause detector and stop words. `feed`: the units go in as a phone sends them, in real time. `chrome`: the shipped
 * page in a real Chrome listens to the same file as its microphone, with the noise filter it asks for (`noiseSuppression`, `autoGainControl`, `echoCancellation`).
 * For each word: did the pause detector notice it, what was the engine given and what did it write, and what went on to the chat.
 * Not here: the speaker lock (it judges voices, not words) and a playing reply.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import { UNIT_SAMPLES, encodeUplinkUnit, type VoiceTurn } from '../../../contract/index.ts';
import { DetectorEngine } from '../../../daemon/lib/engine/detector-engine.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { KeywordEngine } from '../../../daemon/lib/engine/keyword-engine.ts';
import type { KeywordThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from '../../../daemon/lib/google/catalog.ts';
import type { GoogleThread } from '../../../daemon/lib/google/turns.ts';
import { KEYWORD_LINES } from '../../../daemon/lib/stream/keyword-spotter.ts';
import type { StreamParts } from '../../../daemon/lib/stream/parts.ts';
import { VoiceStream } from '../../../daemon/lib/stream/session.ts';
import { openRealCodec, realCodecs } from '../../support/daemon/stream-codec.ts';
import { DiskFiles, nativeFor, nativeHost } from '../disk-files.ts';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { buildScene, epoch, newNonce, realClock, runPage, snapshotOf, startBridge, startLinks, type Engines } from '../voice-rig/world.ts';
import { CLEAN } from '../../../../../../scripts/test/shaper/index.ts';

const [callDir, engineDir, outFile, which, how, ways, together = '4'] = process.argv.slice(2) as string[];
if (callDir === undefined || engineDir === undefined || outFile === undefined || ways === undefined) throw new Error('usage: see the head of this file');
interface Word { readonly id: string; readonly text: string; readonly at: number; readonly seconds: number }
const files = JSON.parse(await Bun.file(join(callDir, 'words.json')).text()) as { file: number; words: Word[] }[];
const EVERY = 5;
const http = { request: async (url: string, init?: RequestInit) => await fetch(url, { redirect: 'manual', ...init }) };
const clock = { after: (delay: unknown, fn: () => void) => realClock.after(Number(delay), fn) } as never;
const said = (message: string, fields?: unknown): void => console.log(message, JSON.stringify(fields ?? ''));
const files1 = new DiskFiles(engineDir), google = which !== 'fast';
const keywords = new KeywordEngine({
  http, clock, engineFiles: files1, files: new DiskFiles(join(engineDir, 'kws')), native: nativeFor(undefined), start: () => nativeHost('speech') as KeywordThread,
  keywords: KEYWORD_LINES, enabled: () => true, log: { info: () => undefined, warn: said },
});
const detector = new DetectorEngine({ clock, start: () => nativeHost('speech') as SpeechThread, log: { info: () => undefined, warn: said } });
const engine = new SpeechEngine({
  http, clock, files: files1, keywords, detector, machine: () => 'measuring', native: nativeFor(undefined), start: () => nativeHost('speech') as SpeechThread,
  ...(google ? { google: { target: googleTargetFor(process.platform, process.arch), model: GOOGLE_MODEL, small: { model: GOOGLE_SMALL_MODEL }, platform: `${process.platform}-${process.arch}` }, choice: () => which, startGoogle: () => nativeHost('google') as GoogleThread } : {}),
  log: { info: () => undefined, warn: said },
} as never);
await engine.install(); await engine.settled();
keywords.prefetch(); await keywords.settled();
const view = await engine.view();
if (view.state !== 'ready' || view.runtime?.kind !== (google ? 'google' : 'native')) throw new Error(`not what runs: ${JSON.stringify(view).slice(0, 500)}`);
await engine.transcribe(new Float32Array(16_000));
const spot = await keywords.open(); spot?.close();
console.log(`engine ${String(view.runtime?.kind)}; stop words ${spot === undefined ? 'NOT here' : 'here'}`);

/** What one file's call saw, each with the second of the file it came at (a word's window: from its start to the next word's). */
interface Seen { readonly noticed: number[]; readonly spotted: { at: number; what: string }[]; readonly heard: { at: number; text: string; seconds: number }[]; readonly sent: { at: number; text: string }[]; readonly log: Record<string, number>; raw?: unknown[]; failed?: string }
const dirOf = dirname(outFile); await mkdir(join(dirOf, 'given'), { recursive: true });
/** The engine with an ear on it: what it was given and what it answered, untouched. */
function listened(seen: Seen, now: () => number, name: string): StreamParts['engine'] {
  let count = 0;
  return {
    detectSpeech: async samples => {
      const at = now(), spans = await engine.detectSpeech(samples);
      if (spans.length > 0) seen.noticed.push(at);
      return spans;
    },
    openTurn: async () => {
      const turn = await engine.openTurn(), given: Float32Array[] = [];
      const one: VoiceTurn = {
        get decoded() { return turn.decoded; },
        push: async samples => { given.push(samples.slice()); return await turn.push(samples); },
        finish: async () => {
          const at = now(), heard = await turn.finish(), all = Float32Array.from(given.flatMap(part => [...part]));
          seen.heard.push({ at, text: heard.text, seconds: all.length / 16_000 });
          count += 1;
          await writeFile(join(dirOf, 'given', `${name}-${String(count)}-${at.toFixed(1)}.wav`), wavOf(all.length / 16_000, [{ at: 0, pcm: Int16Array.from(all, x => Math.max(-32768, Math.min(32767, Math.round(x * 32768)))) }]));
          return heard;
        },
        cancel: () => turn.cancel(),
      };
      return one;
    },
  };
}
const fresh = (): Seen => ({ noticed: [], spotted: [], heard: [], sent: [], log: {} });
const partsOf = (seen: Seen, now: () => number, name: string) => ({
  engine: listened(seen, now, name),
  spotter: async () => {
    const port = await keywords.open();
    if (port === undefined) return undefined;
    return { feed: async (samples: Float32Array) => { const hit = await port.feed(samples); if (hit !== undefined) seen.spotted.push({ at: now(), what: JSON.stringify(hit).slice(0, 80) }); return hit; }, reset: async () => await port.reset(), close: () => port.close() };
  },
  // As shipped: "Send short words too" is off, and the ferret waits for an answer.
  shortWords: { sendAll: () => false, ferret: async () => 'waits' } as never,
  send: async (_ferret: string, message: string) => { seen.sent.push({ at: now(), text: message }); return { ok: true }; },
  log: { info: (message: string, fields?: Record<string, unknown>) => { const key = [message, fields?.outcome, fields?.code, fields?.did].filter(one => typeof one === 'string').join(' '); seen.log[key] = (seen.log[key] ?? 0) + 1; if ((seen.raw ??= []).length < 30) seen.raw.push([message, fields]); } },
});
async function feed(way: string, file: number): Promise<Seen> {
  const pcm = await readPcm(join(callDir as string, `${way}-${String(file)}.wav`)), seen = fresh(), name = `${which}-${way}-${String(file)}`;
  let units = 0, echo: string | undefined;
  const now = (): number => (units * UNIT_SAMPLES) / 16_000;
  const downstream: SocketDownstream = { send: frame => { echo = snapshotOf(frame as Uint8Array, 'clean').snapshot.nonce; return (frame as Uint8Array).byteLength; }, close: (code, reason) => { seen.failed = `closed ${String(code)} ${String(reason)}`; }, bufferedBytes: () => 0 };
  const stream = new VoiceStream({
    codecs: realCodecs(), clock: realClock as never, downstream, streamId: name, nonce: newNonce, mayChat: () => true, resolveFerret: async one => one, recordSent: () => undefined,
    claimFerret: () => () => undefined, onEnd: () => undefined, ...partsOf(seen, now, name),
  } as never);
  await stream.open();
  stream.fromClient(JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: `ferret-${name}`, session: `hiss-${name}-session` }));
  const encoder = openRealCodec('clean'), began = performance.now();
  while (units * UNIT_SAMPLES < pcm.length) {
    const unit = new Int16Array(UNIT_SAMPLES); unit.set(pcm.subarray(units * UNIT_SAMPLES, (units + 1) * UNIT_SAMPLES));
    stream.fromClient(encodeUplinkUnit('clean', { packet: encoder.encode(unit), control: 'none', echo }));
    units += 1;
    await Bun.sleep(Math.max(0, began + units * 40 - performance.now()));
  }
  await Bun.sleep(1500);
  stream.close(); encoder.close();
  return seen;
}
const scene = how === 'chrome' ? await buildScene(await mkdtemp(join(tmpdir(), 'hiss-scene-')), join(import.meta.dir, '../voice-rig')) : undefined;
async function chrome(way: string, file: number, opened: () => void): Promise<Seen & { floor?: number }> {
  const seen: Seen & { floor?: number } = fresh(), name = `chrome-${which}-${way}-${String(file)}`, path = join(callDir as string, `${way}-${String(file)}.wav`);
  const seconds = (await readPcm(path)).length / 16_000;
  let stamps: { firstUnitAt: number | undefined } = { firstUnitAt: undefined };
  const now = (): number => (stamps.firstUnitAt === undefined ? 0 : (epoch() - stamps.firstUnitAt) / 1000);
  const bridge = startBridge({ speech: engine, reply: undefined } as unknown as Engines, scene as { css: string; js: string }, undefined, undefined, partsOf(seen, now, name) as never);
  const links = startLinks(CLEAN, bridge.port);
  stamps = bridge.begin(name);
  const looks = setInterval(() => { if (stamps.firstUnitAt !== undefined) opened(); }, 100);
  try {
    const page = await runPage({ bridgePort: bridge.port, links, wavPath: path, seconds: seconds + 2, onMicOpen: () => undefined });
    const loud = page.uplink.map(unit => unit.rms).filter(one => one > 0).sort((a, b) => a - b);
    seen.floor = loud[Math.floor(loud.length * 0.3)] ?? 0; // the quieter third is the pause between words: what the page's filter left of the noise
    if (page.closed.length > 0) seen.failed = JSON.stringify(page.closed);
    if (seen.heard.length === 0) { console.log(`NO TURN: units ${String(page.uplink.length)}, frames ${String(page.frames.length)}, store ${JSON.stringify(page.store).slice(0, 400)}, log ${JSON.stringify(seen.raw).slice(0, 900)}`); process.exit(1); }
  } catch (error) { seen.failed = String(error).slice(0, 300); } finally { opened(); clearInterval(looks); links.stop(); bridge.stop(); }
  return seen;
}
const all: { way: string; file: number; seen: Seen }[] = [];
const work = (ways ?? '').split(',').flatMap(way => files.map(({ file }) => ({ way, file })));
/** One page at a time asks for its scene: `runPage` hands its addresses over in one shared place. The next may once this one's sound arrives. */
let door: Promise<unknown> = Promise.resolve();
await Promise.all(Array.from({ length: Number(together) }, async (_, lane) => {
  await Bun.sleep(lane * 1200);
  for (let one = work.shift(); one !== undefined; one = work.shift()) {
    const { way, file } = one;
    const mine = door, open = Promise.withResolvers<void>();
    if (how === 'chrome') { door = mine.then(async () => await open.promise); await mine; }
    const seen = how === 'chrome' ? await chrome(way, file, open.resolve) : await feed(way, file);
    all.push({ way, file, seen });
    console.log(`${way}-${String(file)}: turns ${String(seen.heard.length)}, empty ${String(seen.heard.filter(h => h.text.trim() === '').length)}, sent ${String(seen.sent.length)}${seen.failed === undefined ? '' : ` FAILED ${seen.failed}`}`);
    await writeFile(outFile, JSON.stringify({ which, how, every: EVERY, files, runs: all }, null, 1));
  }
}));
process.exit(0);
