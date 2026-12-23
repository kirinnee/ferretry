/**
 * The microphone-reader rig (a manual rig like `run.ts`, never in CI): the SAME real call, run once with today's reader (`script`) and once with
 * the AudioWorklet reader (`worklet`), in a page that is quiet or held busy, and each try judged by its WORDS.
 *
 *   FY_VOICE_RIG_TRIES=10 bun packages/plugins/voice/tests/realworld/voice-rig/reader-run.ts
 *
 * Per try: a fresh Chrome plays `clip-5s.wav` (a made-up voice saying CLIP_WORDS) into the shipped voice mode; the page's main thread is held (or
 * not); the machine's real native engine hears the stream and the fake agent records the message it is sent. The words of that message are judged:
 * `right` (every word of the clip, in order), `damaged` (a message arrived, some word is wrong or missing), `missing` (no message arrived).
 * A try the machine closed with an `engine_behind` code is named and NOT counted (that belongs to the late-turn piece).
 * The reader is chosen with the shipped switch `localStorage['fy-voice-reader']`, so both readers run in the same build.
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEAN } from '../../../../../../scripts/test/shaper/index.ts';
import { readPcm, wavOf } from './clip.ts';
import { buildScene, epoch, runPage, startBridge, startEngines, startLinks, writeMic } from './world.ts';

const CLIP = join(import.meta.dir, '../dev/speed-bench/clip-5s.wav');
const MIC_WORKLET = join(import.meta.dir, '../../../app/worker/mic-worklet.ts');
export const CLIP_WORDS = 'please fix the login redirect and run the tests again';

export type Verdict = 'right' | 'damaged' | 'missing' | 'not counted';

/** The words of a message, lower case, without punctuation. */
export const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9' ]+/gu, ' ')
    .split(/\s+/u)
    .filter(word => word.length > 0);

/** Right: every word of the clip, in order, nothing else. */
export function judge(messages: readonly string[], behind: boolean): Verdict {
  if (messages.length === 0) return behind ? 'not counted' : 'missing';
  // The host's own markers (`(voice mode on)` when a call starts, `(voice)` before what was said) are not words of the clip.
  const heard = wordsOf(messages.join(' ').replaceAll(/\((?:voice mode on|voice)\)/gu, ' ')).join(' ');
  return heard === CLIP_WORDS ? 'right' : 'damaged';
}

interface Row {
  readonly name: string;
  readonly hold?: { readonly ms: number; readonly everyMs: number };
}
const ROWS: readonly Row[] = [
  { name: 'quiet' },
  { name: 'held 300 ms every 700 ms', hold: { ms: 300, everyMs: 700 } },
  { name: 'held 750 ms every 2,200 ms', hold: { ms: 750, everyMs: 2_200 } },
];

interface Try {
  readonly verdict: Verdict;
  readonly text: string;
  readonly readerLine: string;
}

export function selfCheck(): void {
  const ok = (cond: boolean, what: string): void => {
    if (!cond) throw new Error(`reader-run self-check: ${what}`);
  };
  ok(judge(['Please fix the login redirect, and run the tests again.'], false) === 'right', 'right');
  ok(judge(['Please fix the login and run the tests again'], false) === 'damaged', 'damaged');
  ok(judge([], false) === 'missing', 'missing');
  ok(
    judge(['(voice mode on) (voice) Please fix the login redirect, and run the tests again.'], false) === 'right',
    'markers',
  );
  ok(judge([], true) === 'not counted', 'not counted');
  ok(judge(['please fix the login redirect', 'and run the tests again'], false) === 'right', 'two messages');
  console.log('reader-run self-check: ok');
}

export async function main(): Promise<void> {
  if (process.argv.includes('--self-check')) return selfCheck();
  const tries = Number(process.env.FY_VOICE_RIG_TRIES ?? '10');
  /** `FY_VOICE_RIG_CPU=4`: the page's processor slowed 4 times, as a mid-range Android phone's is (the browser's own throttle). */
  const cpuSlowdown = process.env.FY_VOICE_RIG_CPU === undefined ? undefined : Number(process.env.FY_VOICE_RIG_CPU);
  const out =
    process.env.FY_VOICE_RIG_OUT ?? `${tmpdir()}/voice-rig-reader/${new Date().toISOString().replaceAll(':', '-')}`;
  await mkdir(out, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), 'ferretry-reader-rig-'));
  const log = (message: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
  const clip = await readPcm(CLIP);
  const wav = wavOf(10, [{ at: 1, pcm: clip }]);
  // The shipped worklet source, built as the browser gets it (it has no import, so nothing else is bundled).
  const built = await Bun.build({ entrypoints: [MIC_WORKLET], target: 'browser', format: 'esm' });
  if (!built.success) throw new Error(`the worklet did not build: ${built.logs.join('\n')}`);
  (globalThis as unknown as { __rigWorklet: string }).__rigWorklet = await (built.outputs[0] as Blob).text();
  log('scene: building');
  const sceneBuilt = await buildScene(work);
  // The rig's bundle is not Vite's: `import.meta.env` does not exist in it, and the policy's development allowance reads `import.meta.env.DEV`.
  const scene = { ...sceneBuilt, js: sceneBuilt.js.replaceAll('import.meta.env', '({ DEV: false })') };
  log('engines: install + load');
  const engines = await startEngines();
  const speech = JSON.stringify(await engines.speech.view());
  log(`engine: ${process.env.FY_STT_ENGINE === 'wasm' ? 'wasm' : 'native'} (view ${speech.slice(0, 160)})`);
  const results: Record<string, Record<string, Try[]>> = {};
  try {
    const onlyRow = process.env.FY_VOICE_RIG_ROW;
    /** `FY_VOICE_RIG_BROKEN=1`: the worklet's address is one the server does not have; only the worklet reader is run (it must fall back and the words stay right). */
    const broken = process.env.FY_VOICE_RIG_BROKEN === '1';
    for (const row of ROWS) {
      if (onlyRow !== undefined && !row.name.startsWith(onlyRow)) continue;
      results[row.name] = {};
      for (const reader of broken ? (['worklet'] as const) : (['script', 'worklet'] as const)) {
        const list: Try[] = [];
        results[row.name]![reader] = list;
        for (let n = 1; n <= tries; n += 1) {
          const behind: string[] = [];
          const lines: string[] = [];
          const everything: string[] = [];
          const bridge = startBridge(engines, scene, undefined, (message, fields) => {
            const text = `${message} ${JSON.stringify(fields ?? {})}`;
            if (/engine_behind/u.test(text)) behind.push(text);
          });
          const links = startLinks(CLEAN, bridge.port);
          let page: Awaited<ReturnType<typeof runPage>>;
          const stamps = bridge.begin(`reader-${reader}-${String(n)}`);
          try {
            page = await runPage({
              bridgePort: bridge.port,
              links,
              wavPath: await writeMic(work, wav),
              seconds: 13,
              reader,
              ...(broken ? { brokenWorklet: true } : {}),
              ...(cpuSlowdown === undefined ? {} : { cpuSlowdown }),
              ...(row.hold === undefined ? {} : { hold: row.hold }),
              onMicOpen: () => undefined,
              onConsole: text => {
                if (text.includes('voice microphone reader')) lines.push(text);
                if (
                  everything.length < 30 &&
                  !text.startsWith('rig: send') &&
                  !text.includes('React DevTools') &&
                  !text.includes('ScriptProcessorNode')
                )
                  everything.push(text.slice(0, 160));
              },
            });
          } finally {
            links.stop();
            bridge.stop();
          }
          const loud = page.uplink.filter(unit => unit.rms > 0.02).length;
          const messages = stamps.sent.map(sent => sent.message);
          const seen = `units ${String(page.uplink.length)} (loud ${String(loud)}), states ${[...new Set(page.frames.map(frame => frame.state))].join('>')}, closed ${JSON.stringify(page.closed)}`;
          const verdict = judge(messages, behind.length > 0);
          if (verdict === 'missing' && process.env.FY_VOICE_RIG_DEBUG === '1')
            console.log(`  page said: ${JSON.stringify(everything)}`);
          list.push({ verdict, text: messages.join(' | '), readerLine: lines[0] ?? '(no reader line)' });
          log(
            `${row.name} / ${reader} / try ${String(n)}: ${verdict} — "${messages.join(' | ')}" — ${lines[0] ?? '(no reader line)'} — ${seen}`,
          );
          await writeFile(join(out, 'raw.json'), JSON.stringify({ at: epoch(), results }, null, 2));
        }
      }
    }
  } finally {
    await engines.stop();
  }
  const count = (list: readonly Try[], verdict: Verdict): number =>
    list.filter(item => item.verdict === verdict).length;
  const lines = [
    '| Page | Reader | right | damaged | missing | not counted (engine_behind) |',
    '|---|---|---|---|---|---|',
  ];
  for (const [name, byReader] of Object.entries(results))
    for (const [reader, list] of Object.entries(byReader))
      lines.push(
        `| ${name} | ${reader === 'script' ? "today's" : 'AudioWorklet'} | ${count(list, 'right')} | ${count(list, 'damaged')} | ${count(list, 'missing')} | ${count(list, 'not counted')} |`,
      );
  await writeFile(join(out, 'results.md'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  log(`written to ${out}`);
}

if (import.meta.main) await main();
