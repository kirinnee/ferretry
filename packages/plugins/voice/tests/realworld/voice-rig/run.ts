/**
 * THE VOICE RIG — manual, NEVER in CI (it is not a `*.test.ts` and no bunfig, workflow or glob names it). Measures today's voice lane on the real
 * engines and a real Chrome, per link profile (clean, A, B), and writes `results.json` + `results.md`. Read README.md.
 *
 *   cd <repo> && nice -n 19 bun packages/plugins/voice/tests/realworld/voice-rig/run.ts
 *   bun packages/plugins/voice/tests/realworld/voice-rig/run.ts --self-check     # the pure arithmetic only
 */
import { strict as assert } from 'node:assert';
import { cpus, loadavg } from 'node:os';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEAN, PROFILE_A, PROFILE_B, type LinkProfile } from '../../../../../../scripts/test/shaper/index.ts';
import { readPcm, speechSpan, wavOf } from './clip.ts';
import { blockedOf, startLoopMeter, type LoopReading } from './loop-meter.ts';
import { ENCODER_LABEL, loadRows, memoryNow, dictationBench, type MemoryRow } from './loads.ts';
import { deriveRows, utterancesOf, type Capture, type Counters, type RunRows, type Value } from './rows.ts';
import { describe, mbPerHour, percentile, summarize, table, type Cell } from './stats.ts';
import { buildScene, epoch, runPage, startBridge, startEngines, startLinks, writeMic } from './world.ts';

const CLIP = join(import.meta.dir, '../dev/speed-bench/clip-5s.wav');
const PROFILES: Record<string, LinkProfile> = { clean: CLEAN, A: PROFILE_A, B: PROFILE_B };
/// The fake agent's reply: about 14 s of speech, so it is still playing when the person talks over it.
const REPLY_LINE =
  'I looked at the failing login redirect test. The bug was a missing await in the callback, so the page moved on before the session was saved. I added the await, ran the tests again, and all of them pass now.';
/** "quiet" or "loaded": `FY_VOICE_RIG_BOX` says it; otherwise one-minute load per core at the START (half a core busy or more = loaded). */
const boxOf = (): 'quiet' | 'loaded' => {
  const said = process.env.FY_VOICE_RIG_BOX;
  if (said === 'quiet' || said === 'loaded') return said;
  return (loadavg()[0] ?? 0) / Math.max(1, cpus().length) >= 0.5 ? 'loaded' : 'quiet';
};
const LABEL = (runs: number, box: string, startLoad: number | undefined, endLoad: number | undefined): string =>
  `M (${String(runs)} run${runs === 1 ? '' : 's'}, ${box} box, load ${startLoad?.toFixed(1) ?? '?'} at start, ${endLoad?.toFixed(1) ?? '?'} at end)`;

const pacific = (at: Date): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'long' }).format(
    at,
  );

export function selfCheck(): void {
  assert.equal(percentile([], 0.5), undefined);
  assert.equal(percentile([5], 0.95), 5);
  assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(percentile([10, 20], 0.5), 15);
  const s = summarize({ unit: 'ms', runs: [100, { why: 'no sound' }, 300] });
  assert.deepEqual([s.n, s.failed, s.p50, s.min, s.max, s.why], [3, 1, 200, 100, 300, ['no sound']]);
  assert.equal(describe({ unit: 'ms', runs: [{ why: 'x' }] }), 'none (x)');
  assert.equal(mbPerHour(1_000_000, 1), 3600);
  // A 1 s gap ends an utterance; the last loud unit of each is its last word.
  const loud = (at: number): { at: number; rms: number } => ({ at, rms: 0.1 });
  const quiet = (at: number): { at: number; rms: number } => ({ at, rms: 0.001 });
  const talk = utterancesOf([quiet(0), loud(100), loud(140), quiet(180), loud(600), loud(3_000), loud(3_040)]);
  assert.deepEqual(talk, [
    { startAt: 100, endAt: 600 },
    { startAt: 3_000, endAt: 3_040 },
  ]);
  const pcm = new Int16Array(16_000);
  pcm.fill(3_000, 8_000, 12_000);
  assert.deepEqual(speechSpan(pcm), { start: 0.5, end: 0.76 });
  // A whole made-up session: speech until t=600, sent 2,100 ms later, working shown 1,700 ms after, agent at 10,000.
  const rows: RunRows = deriveRows(
    {
      page: {
        uplink: [quiet(0), loud(100), loud(600), loud(20_000), loud(20_040)],
        frames: [
          { at: 700, state: 'listening', turn: 0, bytes: 8_000, firstNonZero: -1 },
          { at: 2_300, state: 'working', turn: 1, bytes: 8_000, firstNonZero: -1 },
          { at: 10_900, state: 'working', turn: 1, bytes: 8_000, firstNonZero: 12 },
        ],
        audio: [
          { kind: 'start', at: 10_900, heardAt: 11_050, seconds: 14 },
          { kind: 'stop', at: 20_340 },
        ],
        polls: [{ at: 10_300, doneAt: 10_450, rows: 1, lines: 1 }],
        store: [],
        lines: [],
        closed: [],
        link: [],
        phone: [],
      },
      host: {
        firstUnitAt: 50,
        sent: [{ at: 2_700, message: 'words', sendId: 'rig:1' }],
        speakFrameAt: [10_520],
        replyAudioOutAt: [10_800],
        workingOutAt: [2_250],
        agentWroteAt: 10_000,
        closedAt: undefined,
        start: [],
      },
      window: [
        { at: 0, up: 0, down: 0, upWritten: 0, downWritten: 0 },
        { at: 10_000, up: 400_000, down: 450_000, upWritten: 400_000, downWritten: 450_000 },
      ] as readonly [Counters, Counters],
      loop: { p50Ms: 0, p99Ms: 1, maxMs: 2, blockedMs: 0, blockedPct: 0, longestTickMs: 2, cpuPct: 3, seconds: 10 },
    },
    30,
  );
  assert.equal(rows['voice-1'], 2_100);
  assert.equal(rows['voice-2'], 1_700);
  assert.equal(rows['voice-3'], 900);
  assert.equal(rows['voice-4'], 340);
  assert.equal((rows['voice-5'].up as number) / 1_000_000, 144);
  assert.equal(rows.steps['voice-3 uplink: row written → speak frame at the machine'], 520);
  // A percentile cannot see one long block; the blocked time (delays over 50 ms) and the longest tick can.
  assert.deepEqual(blockedOf([0, 1, 49, 50, 809, 60]), { blockedMs: 869, longestMs: 809 });
  assert.deepEqual(blockedOf([]), { blockedMs: 0, longestMs: 0 });
  console.log('voice-rig self-check: ok');
}

/** One phone session on one profile: the page, the bridge, the agent and the counters, then the derived rows. */
async function oneSession(
  profile: LinkProfile,
  tag: string,
  shared: {
    engines: Awaited<ReturnType<typeof startEngines>>;
    scene: { css: string; js: string };
    work: string;
    wav: Uint8Array;
    wavSeconds: number;
  },
): Promise<{
  rows: RunRows;
  memory: MemoryRow | undefined;
  loop: ReturnType<ReturnType<typeof startLoopMeter>['stop']>;
  raw: Capture;
}> {
  const bridge = startBridge(shared.engines, shared.scene);
  const links = startLinks(profile, bridge.port);
  const stamps = bridge.begin(`rig-${tag}`);
  const wavPath = await writeMic(shared.work, shared.wav);
  const window: Counters[] = [];
  const snap = (): void => {
    const c = links.stream.counters();
    window.push({ at: epoch(), up: c.up, down: c.down, upWritten: c.upWritten, downWritten: c.downWritten });
  };
  let memory: MemoryRow | undefined;
  let over = false;
  const meter = startLoopMeter();
  try {
    const log = await runPage({
      bridgePort: bridge.port,
      links,
      wavPath,
      seconds: shared.wavSeconds + extraS(profile),
      onMicOpen: () => {
        // Everything below is timed from the first unit the MACHINE receives, which is the same wall clock the phone stamps.
        void (async () => {
          // Bounded by the session's end: a link that never carries a unit must not leave this waiting forever.
          while (stamps.firstUnitAt === undefined && !over) await Bun.sleep(50);
          const t0 = stamps.firstUnitAt;
          if (t0 === undefined) return;
          const at = (seconds: number, run: () => void): void =>
            void setTimeout(run, Math.max(0, t0 + seconds * 1000 - epoch()));
          at(2, snap);
          at(10, () => bridge.agentSays(`<voice>${REPLY_LINE}</voice>`));
          at(14, () => void memoryNow().then(m => (memory = m)));
          at(24, snap);
        })();
      },
    });
    const loop = meter.stop();
    if (window.length < 2)
      throw new Error(
        `no unit reached the machine in ${String(shared.wavSeconds + extraS(profile))} s (the stream never carried audio on this link)`,
      );
    const raw: Capture = { page: log, host: stamps, window: [window[0] as Counters, window[1] as Counters], loop };
    return { rows: deriveRows(raw, shared.wavSeconds), memory, loop, raw };
  } finally {
    over = true;
    meter.stop();
    links.stop();
    bridge.stop();
  }
}

/** A slow link needs longer for the first unit to arrive and for the last answers to come back; what still has not come is a result. */
const extraS = (profile: LinkProfile): number =>
  Number(process.env.FY_VOICE_RIG_EXTRA_S ?? (profile.rttMs === 0 ? 3 : profile.kbps >= 256 ? 40 : 90));

const cellOf = (unit: string, values: readonly Value[]): Cell => ({ unit, runs: values });

export async function main(): Promise<void> {
  if (process.argv.includes('--self-check')) return selfCheck();
  const names = (process.env.FY_VOICE_RIG_PROFILES ?? 'clean,A,B').split(',').filter(name => name in PROFILES);
  const runs = Number(process.env.FY_VOICE_RIG_RUNS ?? '1');
  const only = new Set((process.env.FY_VOICE_RIG_ONLY ?? 'session,load,bench').split(','));
  const out = process.env.FY_VOICE_RIG_OUT ?? `${tmpdir()}/voice-rig/${new Date().toISOString().replaceAll(':', '-')}`;
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), 'ferretry-voice-rig-'));
  const started = new Date();
  const box = boxOf();
  const loadAtStart = loadavg();
  const log = (message: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
  const clip = await readPcm(CLIP);
  const span = speechSpan(clip);
  if (span === undefined) throw new Error('the clip holds no speech');
  const clip2At = Number(process.env.FY_VOICE_RIG_CLIP2_AT ?? '17');
  const wavSeconds = clip2At + clip.length / 16_000 + 4;
  const wav = wavOf(wavSeconds, [
    { at: 1, pcm: clip },
    { at: clip2At, pcm: clip },
  ]);
  log(`engines: install + load (a cold hash of ~${ENCODER_LABEL}, slow on a loaded box)`);
  const engines = await startEngines();
  const result: Record<string, unknown> = {};
  const meta = () => ({
    label: LABEL(runs, box, loadAtStart[0], loadavg()[0]),
    startedPacific: pacific(started),
    loadAverageAtStart: loadAtStart,
    loadAverageAtEnd: loadavg(),
    runs,
    profiles: names,
    clipSpeechSeconds: span,
    micTimeline: `clip at 1 s and again at ${String(clip2At)} s, ${wavSeconds.toFixed(1)} s in all`,
  });
  // Written after every finished part and again in `finally`: a throw later never drops a row that was already measured.
  const save = async (): Promise<void> => {
    const now = meta();
    await writeFile(join(out, 'results.json'), JSON.stringify({ meta: now, ...result }, null, 2));
    await writeFile(join(out, 'results.md'), markdown(now, result));
  };
  const sessions: Record<string, Record<string, unknown>> = {};
  result.sessions = sessions;
  try {
    const scene = await buildScene(work);
    const shared = { engines, scene, work, wav, wavSeconds };
    if (only.has('session')) {
      for (const name of names) {
        const profile = PROFILES[name] as LinkProfile;
        const per: { rows: RunRows | { why: string }; memory: MemoryRow | undefined; loop: unknown; raw?: Capture }[] =
          [];
        for (let run = 0; run < runs; run += 1) {
          log(`profile ${name}: run ${String(run + 1)}/${String(runs)}`);
          try {
            const done = await oneSession(profile, `${name}-${String(run)}`, shared);
            per.push(done);
            // The raw stamps of every run are kept beside the table, so a number can be traced to what the page and machine saw.
            await mkdir(join(out, 'raw'), { recursive: true });
            await writeFile(join(out, 'raw', `${name}-${String(run + 1)}.json`), JSON.stringify(done.raw));
          } catch (failure) {
            per.push({
              rows: { why: failure instanceof Error ? failure.message : String(failure) },
              memory: undefined,
              loop: undefined,
            });
          }
        }
        const pick = (row: 'voice-1' | 'voice-2' | 'voice-3' | 'voice-4'): Value[] =>
          per.map(item => ('why' in item.rows ? { why: item.rows.why } : item.rows[row]));
        const wire = (field: 'up' | 'down' | 'offeredUp' | 'offeredDown'): Value[] =>
          per.map(item => {
            if ('why' in item.rows) return { why: item.rows.why };
            const value = item.rows['voice-5'][field];
            return typeof value === 'number' ? value / 1_000_000 : value;
          });
        const stepNames = [...new Set(per.flatMap(item => ('why' in item.rows ? [] : Object.keys(item.rows.steps))))];
        sessions[name] = {
          profile,
          'voice-1': cellOf('ms', pick('voice-1')),
          'voice-2': cellOf('ms', pick('voice-2')),
          'voice-3': cellOf('ms', pick('voice-3')),
          'voice-4': cellOf('ms', pick('voice-4')),
          'voice-5 up delivered': cellOf('MB/h', wire('up')),
          'voice-5 down delivered': cellOf('MB/h', wire('down')),
          'voice-5 up offered': cellOf('MB/h', wire('offeredUp')),
          'voice-5 down offered': cellOf('MB/h', wire('offeredDown')),
          steps: Object.fromEntries(
            stepNames.map(step => [
              step,
              cellOf(
                'ms',
                per.map(item =>
                  'why' in item.rows ? { why: item.rows.why } : (item.rows.steps[step] ?? { why: 'none' }),
                ),
              ),
            ]),
          ),
          handoffAtS: per.map(item => ('why' in item.rows ? undefined : item.rows.handoffAtS)),
          loop: per.map(item => item.loop),
          'voice-7 memory': per.map(item => item.memory),
        };
        await save();
      }
    }
    if (only.has('load')) {
      log(`voice-6: two streams, then + verify of the ${ENCODER_LABEL}, then + a 20 MB tool result`);
      try {
        result.load = await loadRows({
          engines,
          clip,
          work,
          windowS: Number(process.env.FY_VOICE_RIG_WINDOW_S ?? '20'),
        });
        result.loadMemory = await memoryNow();
      } catch (failure) {
        result.loadError = failure instanceof Error ? failure.message : String(failure);
      }
      await save();
    }
    if (only.has('bench')) {
      try {
        result.bench = await dictationBench(process.env.FY_APP_DIST);
      } catch (failure) {
        result.bench = {
          ran: false,
          detail: `the bench threw: ${failure instanceof Error ? failure.message : String(failure)}`,
        };
      }
    }
  } catch (failure) {
    result.error = failure instanceof Error ? failure.message : String(failure);
    throw failure;
  } finally {
    // Whatever happened above, the rows measured so far are written, and a failing stop cannot stop that.
    await engines.stop().catch((failure: unknown) => {
      result.stopError = failure instanceof Error ? failure.message : String(failure);
    });
    await rm(work, { recursive: true, force: true });
    await save();
    log(`wrote ${join(out, 'results.md')}`);
  }
}

function markdown(
  meta: { label: string; startedPacific: string; loadAverageAtStart: number[]; loadAverageAtEnd: number[] },
  result: Record<string, unknown>,
): string {
  const lines = [
    `# Voice rig results`,
    '',
    `${meta.label}. Started ${meta.startedPacific} (Pacific). Load average at the start: ${meta.loadAverageAtStart.map(n => n.toFixed(1)).join(' ')}; at the end: ${meta.loadAverageAtEnd.map(n => n.toFixed(1)).join(' ')}.`,
    '',
  ];
  for (const key of ['error', 'stopError', 'loadError'])
    if (typeof result[key] === 'string')
      lines.push(`**${key}: ${result[key]}** (rows measured before it are below)`, '');
  const sessions = (result.sessions ?? {}) as Record<string, Record<string, Cell | Record<string, Cell>>>;
  const names = Object.keys(sessions);
  if (names.length > 0) {
    const rowKeys = [
      'voice-1',
      'voice-2',
      'voice-3',
      'voice-4',
      'voice-5 up delivered',
      'voice-5 down delivered',
      'voice-5 up offered',
      'voice-5 down offered',
    ];
    lines.push(
      '## Phone session rows (p50 / p95)',
      '',
      table(
        ['row', ...names],
        rowKeys.map(key => [
          key,
          ...names.map(name => describe(sessions[name]?.[key] as Cell, key.startsWith('voice-5') ? 1 : 0)),
        ]),
      ),
      '',
    );
    for (const name of names) {
      const steps = (sessions[name]?.steps ?? {}) as Record<string, Cell>;
      if (Object.keys(steps).length > 0)
        lines.push(
          `### Steps inside voice-2 and voice-3 — ${name}`,
          '',
          table(
            ['step', 'p50 / p95'],
            Object.entries(steps).map(([step, cell]) => [step, describe(cell)]),
          ),
          '',
        );
    }
  }
  const load = result.load as
    | {
        windows: Record<string, LoopReading | { why: string }>;
        jobMs: Record<string, number>;
        stalls: Record<string, number>;
        frames: Record<string, string>;
      }
    | undefined;
  if (load !== undefined)
    lines.push(
      '## voice-6: loop delay with 2 streams open',
      '',
      table(
        [
          'window',
          'loop delay p50 / p99 / max (ms) — p99 CANNOT see one long block, gate on max and blocked time',
          'time blocked: delays over 50 ms, summed (ms, % of window)',
          'longest tick of the rig timer (ms)',
          'process CPU (% of one core)',
          "worst gap between one stream's 200 ms ticks (ms)",
          'frames per stream (liveness)',
          'the job took (ms)',
        ],
        Object.entries(load.windows).map(([name, reading]) => [
          name,
          'why' in reading
            ? reading.why
            : `${reading.p50Ms.toFixed(1)} / ${reading.p99Ms.toFixed(1)} / ${reading.maxMs.toFixed(1)}`,
          'why' in reading ? '—' : `${reading.blockedMs.toFixed(0)} (${reading.blockedPct.toFixed(1)} %)`,
          'why' in reading ? '—' : reading.longestTickMs.toFixed(0),
          'why' in reading ? '—' : `${reading.cpuPct.toFixed(0)} %`,
          String(load.stalls[name] ?? '—'),
          load.frames[name] ?? '—',
          load.jobMs[name] === undefined ? '—' : load.jobMs[name].toFixed(0),
        ]),
      ),
      '',
    );
  const memory = result.loadMemory as MemoryRow | undefined;
  if (memory !== undefined)
    lines.push(
      '## voice-7: memory while loaded',
      '',
      table(
        ['process', 'RSS (MB)'],
        [
          ['the rig (stands in for fyd; also runs the bridge and recorder)', memory.rigMb.toFixed(0)],
          ...memory.hosts.map(host => [`native host pid ${String(host.pid)}: ${host.cmd}`, host.mb?.toFixed(0) ?? '?']),
        ],
      ),
      '',
      memory.hosts.length === 0
        ? 'No native child host was running: the engines ran as WebAssembly threads inside the rig process.'
        : '',
      '',
    );
  const bench = result.bench as { ran: boolean; detail: string } | undefined;
  if (bench !== undefined)
    lines.push(
      '## voice-8: dictation Stop → text',
      '',
      bench.ran ? '```\n' + bench.detail + '\n```' : bench.detail,
      '',
    );
  return `${lines.join('\n')}\n`;
}

if (import.meta.main) await main();
