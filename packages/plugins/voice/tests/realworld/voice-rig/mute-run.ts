/**
 * The Mute-under-load rig (a manual rig like `reader-run.ts`, never in CI): Mute is pressed with a real mouse event while the page's main thread is
 * held, once with today's reader (`script`) and once with the AudioWorklet reader (`worklet`). Judged BY ORDER, as the stream sees it: the first uplink
 * unit with control `muted` is the press as the machine heard it; every unit after it, until an `unmuted`, must hold no real sound.
 *
 *   FY_VOICE_RIG_TRIES=10 bun packages/plugins/voice/tests/realworld/voice-rig/mute-run.ts
 *
 * The clip is a person talking for about three seconds, so the press lands in the middle of speech. A hold of 750 ms (every 1.5 s) and one of 2.2 s
 * (every 3.4 s) are run; the press is aimed at the middle of the first hold that begins after the first unit.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEAN } from '../../../../../../scripts/test/shaper/index.ts';
import { readPcm, wavOf } from './clip.ts';
import { buildScene, epoch, runPage, startBridge, startEngines, startLinks, writeMic } from './world.ts';

const CLIP = join(import.meta.dir, '../dev/speed-bench/clip-5s.wav');
const MIC_WORKLET = join(import.meta.dir, '../../../app/worker/mic-worklet.ts');
/** A unit at or under this RMS holds no real sound (silence packets are 0). */
const LOUD = 0.02;

interface Unit {
  readonly rms: number;
  readonly control?: string;
}

/** By order: how many loud units follow the first `muted` control (until an `unmuted`), and whether the press arrived at all. */
export function afterMute(units: readonly Unit[]): { reached: boolean; loudBefore: number; loudAfter: number } {
  const first = units.findIndex(unit => unit.control === 'muted');
  if (first < 0) return { reached: false, loudBefore: units.filter(unit => unit.rms > LOUD).length, loudAfter: 0 };
  let loudAfter = 0;
  for (const unit of units.slice(first + 1)) {
    if (unit.control === 'unmuted') break;
    if (unit.rms > LOUD) loudAfter += 1;
  }
  return { reached: true, loudBefore: units.slice(0, first).filter(unit => unit.rms > LOUD).length, loudAfter };
}

const ROWS = [
  { name: 'Mute pressed while held 750 ms every 1.5 s', hold: { ms: 750, everyMs: 1_500 }, pressAt: 1_125 },
  { name: 'Mute pressed while held 2.2 s every 3.4 s', hold: { ms: 2_200, everyMs: 3_400 }, pressAt: 2_300 },
] as const;

export function selfCheck(): void {
  const ok = (cond: boolean, what: string): void => {
    if (!cond) throw new Error(`self-check failed: ${what}`);
  };
  const quiet = { rms: 0 };
  const loud = { rms: 0.1 };
  ok(afterMute([loud, { rms: 0, control: 'muted' }, quiet, quiet]).loudAfter === 0, 'clean mute');
  ok(afterMute([loud, { rms: 0, control: 'muted' }, loud, quiet]).loudAfter === 1, 'a leak is counted');
  ok(
    afterMute([loud, { rms: 0, control: 'muted' }, quiet, { rms: 0, control: 'unmuted' }, loud]).loudAfter === 0,
    'after unmute',
  );
  ok(!afterMute([loud, loud]).reached, 'never reached');
  console.log('mute-run self-check: ok');
}

export async function main(): Promise<void> {
  if (process.argv.includes('--self-check')) return selfCheck();
  const tries = Number(process.env.FY_VOICE_RIG_TRIES ?? '10');
  const cpuSlowdown = process.env.FY_VOICE_RIG_CPU === undefined ? undefined : Number(process.env.FY_VOICE_RIG_CPU);
  const out =
    process.env.FY_VOICE_RIG_OUT ?? `${tmpdir()}/voice-rig-mute/${new Date().toISOString().replaceAll(':', '-')}`;
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), 'ferretry-mute-rig-'));
  const log = (message: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
  const wav = wavOf(10, [{ at: 1, pcm: await readPcm(CLIP) }]);
  const built = await Bun.build({ entrypoints: [MIC_WORKLET], target: 'browser', format: 'esm' });
  if (!built.success) throw new Error(`the worklet did not build: ${built.logs.join('\n')}`);
  (globalThis as unknown as { __rigWorklet: string }).__rigWorklet = await (built.outputs[0] as Blob).text();
  const sceneBuilt = await buildScene(work);
  const scene = { ...sceneBuilt, js: sceneBuilt.js.replaceAll('import.meta.env', '({ DEV: false })') };
  const engines = await startEngines();
  log(`engine: ${process.env.FY_STT_ENGINE === 'wasm' ? 'wasm' : 'native'}`);
  const table: string[] = [
    '| Page | Reader | tries | press reached the stream | loud units BEFORE the control (sound sent before the press was heard) | loud units AFTER the control (must be 0) |',
    '|---|---|---|---|---|---|',
  ];
  try {
    for (const row of ROWS) {
      for (const reader of ['script', 'worklet'] as const) {
        let reached = 0;
        let leaks = 0;
        const before: number[] = [];
        for (let n = 1; n <= tries; n += 1) {
          const bridge = startBridge(engines, scene);
          const links = startLinks(CLEAN, bridge.port);
          bridge.begin(`mute-${reader}-${String(n)}`);
          let units: Unit[] = [];
          try {
            const page = await runPage({
              bridgePort: bridge.port,
              links,
              wavPath: await writeMic(work, wav),
              seconds: 9,
              reader,
              hold: row.hold,
              pressMuteAfterFirstUnitMs: row.pressAt,
              ...(cpuSlowdown === undefined ? {} : { cpuSlowdown }),
              onMicOpen: () => undefined,
            });
            units = page.uplink;
          } finally {
            links.stop();
            bridge.stop();
          }
          const seen = afterMute(units);
          if (seen.reached) reached += 1;
          leaks += seen.loudAfter;
          before.push(seen.loudBefore);
          log(
            `${row.name} / ${reader} / try ${String(n)}: reached ${String(seen.reached)}, loud before ${String(seen.loudBefore)}, loud AFTER ${String(seen.loudAfter)} (units ${String(units.length)})`,
          );
        }
        table.push(
          `| ${row.name} | ${reader === 'script' ? "today's" : 'AudioWorklet'} | ${String(tries)} | ${String(reached)} | ${before.join(', ')} | ${String(leaks)} |`,
        );
        await writeFile(join(out, 'results.md'), `${table.join('\n')}\n`);
      }
    }
  } finally {
    await engines.stop();
  }
  console.log(table.join('\n'));
  log(`written to ${out} (${String(epoch())})`);
}

if (import.meta.main) await main();
