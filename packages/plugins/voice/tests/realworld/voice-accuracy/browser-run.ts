/**
 * FULL PATH: a real Chrome whose fake microphone plays every clip (4 s of silence between them) into the SHIPPED voice mode
 * (`VoiceModeSlot`, real getUserMedia with the app's capture constraints, real Opus encode), over a WebSocket to the daemon's
 * REAL `VoiceStream` (Opus decode, Silero endpointing, Parakeet final pass) — the voice rig's world (`../voice-rig/world.ts`).
 * What the stream SENDS to the (fake) ferret is scored against the typed reference: pooled WER over everything sent, the number
 * of messages per clip (a clip split into two messages is a split turn), and each clip's own WER.
 *
 *   bun browser-run.ts <clipDir> [label]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CLEAN } from '../../../../../../scripts/test/shaper/index.ts';
import { readPcm, wavOf } from '../voice-rig/clip.ts';
import { buildScene, runPage, startBridge, startEngines, startLinks, writeMic } from '../voice-rig/world.ts';
import { allocatePrivateEngineDirs } from './private-engines.ts';
import { pct } from './wer.ts';
import { scoreSends, splitsByTime, spoken } from './score-sends.ts';

const GAP_S = 4;

const dir = process.argv[2];
if (dir === undefined) throw new Error('usage: bun browser-run.ts <clipDir> [label]');
const label = process.argv[3] ?? 'as-is';
const refs = JSON.parse(await readFile(join(dir, 'refs.json'), 'utf8')) as Record<string, string>;
const placed: { name: string; at: number; end: number; pcm: Int16Array }[] = [];
let at = 1;
for (const name of Object.keys(refs)) {
  const pcm = await readPcm(join(dir, `${name}.wav`));
  placed.push({ name, at, end: at + pcm.length / 16_000, pcm });
  at += pcm.length / 16_000 + GAP_S;
}
const seconds = at + 2;
const work = join(dir, `work-${label}`);
await mkdir(work, { recursive: true });
const wavPath = await writeMic(work, wavOf(seconds, placed));
console.log(`mic: ${seconds.toFixed(1)} s, ${String(placed.length)} clips`);
const scene = await buildScene(work);
allocatePrivateEngineDirs(); // the rig's own fallback is the shared cache; never let it get there
const engines = await startEngines();
const bridge = startBridge(engines, scene);
const links = startLinks(CLEAN, bridge.port);
const stamps = bridge.begin(`acc-${label}`);
let micOpenAt = 0;
try {
  const log = await runPage({
    bridgePort: bridge.port,
    links,
    wavPath,
    seconds: seconds + 6,
    onMicOpen: () => {
      micOpenAt = performance.timeOrigin + performance.now();
    },
  });
  const loud = log.uplink.filter(unit => unit.rms > 0.02).length;
  console.log(
    `uplink units: ${String(log.uplink.length)} (${String(loud)} loud); messages sent: ${String(stamps.sent.length)}`,
  );
  const t0 = stamps.firstUnitAt ?? micOpenAt;
  const out = scoreSends(
    placed.map(p => p.name),
    refs,
    spoken(stamps.sent),
  );
  const byTime = splitsByTime(placed, stamps.sent, t0);
  const summary = `pooled WER ${pct(out.pooledWer)}; ${String(out.messages)} messages for ${String(placed.length)} clips (${String(out.splits)} extra = split turns by text, ${String(byTime.splits)} by time)`;
  const lines = [`## ${label}`, '', ...out.lines, '', summary];
  console.log(lines.join('\n'));
  await writeFile(join(dir, `browser-${label}.md`), `${lines.join('\n')}\n`);
  await writeFile(
    join(dir, `browser-${label}.json`),
    JSON.stringify(
      { sent: stamps.sent, t0, placed: placed.map(p => ({ name: p.name, at: p.at, end: p.end })) },
      null,
      2,
    ),
  );
} finally {
  links.stop();
  bridge.stop();
  await engines.stop();
}
process.exit(0);
