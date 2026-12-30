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
import { DiskFiles, liveHosts, nativeFor, nativeHost } from '../disk-files.ts';
import { readFile } from 'node:fs/promises';
import { readSet } from './read.ts';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { buildScene, epoch, newNonce, realClock, runPage, snapshotOf, startBridge, startLinks, type Engines } from '../voice-rig/world.ts';
import { CLEAN } from '../../../../../../scripts/test/shaper/index.ts';

const [callDir, engineDir, outFile, which, how, ways, together = '4'] = process.argv.slice(2) as string[];
if (callDir === undefined || engineDir === undefined || outFile === undefined || ways === undefined) throw new Error('usage: see the head of this file');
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
interface Seen { readonly noticed: number[]; readonly spotted: { at: number; what: string }[]; readonly heard: { at: number; text: string; seconds: number }[]; readonly sent: { at: number; text: string }[]; readonly log: Record<string, number>; failed?: string }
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
  log: { info: (message: string, fields?: Record<string, unknown>) => { const key = [message, fields?.outcome, fields?.code, fields?.did].filter(one => typeof one === 'string').join(' '); seen.log[key] = (seen.log[key] ?? 0) + 1; } },
});
interface Take { readonly id: string; readonly kind: string; readonly parts: readonly string[] }
/** One take: its sound in real time, then Stop (the device mutes, and sends silence until the machine has ended the stream). */
async function dictate(way: string, take: Take): Promise<{ seen: Seen; ended: string; afterStopMs: number }> {
  const pcm = long.get(take.id) ?? (await readPcm(join(callDir as string, `${way}-${take.id}.wav`))), seen = fresh(), name = `${which}-${way}-${take.id}`;
  let units = 0, echo: string | undefined, ended = '', last = '';
  const now = (): number => (units * UNIT_SAMPLES) / 16_000;
  const downstream: SocketDownstream = {
    send: frame => { const { snapshot } = snapshotOf(frame as Uint8Array, 'clean'); echo = snapshot.nonce; if (snapshot.last !== undefined) last = JSON.stringify(snapshot.last); return (frame as Uint8Array).byteLength; },
    close: (code, reason) => { ended = `${String(code)} ${String(reason)}`; }, bufferedBytes: () => 0,
  };
  const stream = new VoiceStream({
    codecs: realCodecs(), clock: realClock as never, downstream, streamId: name, nonce: newNonce, mayChat: () => true, resolveFerret: async (one: string) => one, recordSent: () => undefined,
    claimFerret: () => () => undefined, onEnd: () => { if (ended === '') ended = 'over'; }, ...partsOf(seen, now, name),
  } as never);
  await stream.open();
  stream.fromClient(JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'dictate' }));
  const encoder = openRealCodec('clean'), began = performance.now();
  let stoppedAt = 0;
  for (let muted = false; ended === '' && now() < pcm.length / 16_000 + 25; ) {
    const unit = new Int16Array(UNIT_SAMPLES), over = units * UNIT_SAMPLES >= pcm.length;
    if (!over) unit.set(pcm.subarray(units * UNIT_SAMPLES, (units + 1) * UNIT_SAMPLES));
    stream.fromClient(encodeUplinkUnit('clean', { packet: encoder.encode(unit), control: over && !muted ? 'muted' : 'none', echo }));
    if (over && !muted) { muted = true; stoppedAt = performance.now(); }
    units += 1;
    await Bun.sleep(Math.max(0, began + units * 40 - performance.now()));
  }
  const afterStopMs = performance.now() - stoppedAt;
  stream.close(); encoder.close();
  return { seen, ended: `${ended === '' ? 'NEVER ENDED' : ended} ${last}`.slice(0, 200), afterStopMs };
}
const every = JSON.parse(await Bun.file(join(callDir, 'takes.json')).text()) as Take[], long = new Map<string, Int16Array>();
const takes: Take[] = ['a', 'b', 'd', 'e'].flatMap(kind => every.filter(take => take.kind === kind).slice(0, 12));
// A long dictation: sentences with 2 s of quiet between them, up to 110 s.
const setDir = process.env.SET as string, clean = (await readSet(setDir)).filter(clip => clip.set === 'clean' && clip.seconds < 6);
for (let n = 0; n < 4; n += 1) {
  const out = new Int16Array(110 * 16_000), said: string[] = []; let at = 8_000;
  for (const clip of clean.slice(n * 18)) { const pcm = await readPcm(join(setDir, `${clip.id}.wav`)); if (at + pcm.length + 40_000 > out.length) break; out.set(pcm, at); at += pcm.length + 32_000; said.push(clip.text); }
  long.set(`z-${String(n)}`, out.slice(0, at - 24_000)); takes.push({ id: `z-${String(n)}`, kind: 'z', parts: [said.join(' ')] });
}
const top = async (): Promise<number> => { let sum = 0; for (const pid of liveHosts()) sum += Number(/VmHWM:\s+(\d+) kB/u.exec(await readFile(`/proc/${String(pid)}/status`, 'utf8'))?.[1] ?? 0) / 1024; return Math.round(sum); };
console.log(`voice hosts before ${String(await top())} MiB, this program ${String(Math.round(process.memoryUsage().rss / 1048576))} MiB`);
const all: unknown[] = [], work = takes.flatMap(take => (ways ?? '').split(',').map(way => ({ way, take })));
await Promise.all(Array.from({ length: Number(together) }, async (_, lane) => {
  await Bun.sleep(lane * 700);
  for (let one = work.shift(); one !== undefined; one = work.shift()) {
    const { seen, ended, afterStopMs } = await dictate(one.way, one.take);
    all.push({ way: one.way, ...one.take, heard: seen.heard.map(h => h.text), given: seen.heard.map(h => h.seconds), noticed: seen.noticed.length, ended, afterStopMs, failed: seen.failed });
    if (all.length % 30 === 0) console.log(`${String(all.length)} of ${String(all.length + work.length)}`);
    if (all.length % 10 === 0 || work.length === 0) await writeFile(outFile, JSON.stringify({ which, how, runs: all }, null, 1));
  }
}));
await writeFile(outFile, JSON.stringify({ which, how, runs: all }, null, 1));
const { errorsOf } = await import('./count.ts');
for (const kind of ['a', 'b', 'd', 'e', 'z']) {
  const of = (all as { kind: string; parts: string[]; heard: string[]; given: number[]; afterStopMs: number; ended: string }[]).filter(run => run.kind === kind); if (of.length === 0) continue;
  const ms = of.map(run => run.afterStopMs).sort((x, y) => x - y), score = of.map(run => errorsOf(run.parts.join(' '), run.heard.join(' '), true)), ref = score.reduce((n, one) => n + one.ref, 0);
  console.log(`ROAD ${which as string} ${kind}: ${String(of.length)} takes, text after Stop: middle ${String(Math.round(ms[Math.floor(ms.length / 2)] as number))} ms, longest ${String(Math.round(ms.at(-1) as number))}; engine turns ${(of.reduce((n, run) => n + run.given.length, 0) / of.length).toFixed(1)}; wrong words ${((100 * score.reduce((n, one) => n + one.sub + one.del + one.ins, 0)) / ref).toFixed(1)} %; not ended ${String(of.filter(run => !run.ended.includes('1000')).length)}`);
}
console.log(`ROAD voice hosts at most ${String(await top())} MiB, this program now ${String(Math.round(process.memoryUsage().rss / 1048576))} MiB`);
process.exit(0);
