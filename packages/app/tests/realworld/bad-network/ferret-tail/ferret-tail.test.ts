/**
 * THE FERRET-TAIL RIG (CORE-47, FT-1): rows H1–H20 of the build plan on the real 5.0 app and a sandbox daemon, over the
 * bad-network shaper, with test-only fakes and no model call. It writes `RESULTS-ferret-tail-before.md`; FT-26 runs it again
 * after the tail lands. It reuses the bad-network world (`../world.ts`), its chat steps and its cells; `rows.ts` says which row reads which.
 *
 *   FY_FERRET_TAIL=1            turns it on (it takes hours: `task test:realworld` skips it)
 *   FY_FERRET_TAIL_PROFILES     comma list of `clean,A,B` (default all three). A profile not run is written `not run (time)`
 *   FY_FERRET_TAIL_RUNS         runs per cell (default 5)
 *   FY_FERRET_TAIL_ONLY         comma list of openCurrent, send, reply, resume (the bad-network steps) and proven, stream,
 *                               freeze, reconnect, cpu, sends, held (this folder's); default all
 *   FY_FERRET_TAIL_OUT          where `results.json`, `RESULTS-ferret-tail-before.md` and `run.log` go. An existing `results.json` there is
 *                               MERGED, so clean and B can be run first and A later
 *
 * Run it ALONE, on a quiet box (5-minute load under 60), against its own sandbox daemon: nothing here names port 7457, the
 * owner's home or tmux.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { loadavg as load, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEAN, PROFILE_A, PROFILE_B } from '../../../../../../scripts/test/shaper/index.ts';
import { loadCapMs } from '../cap.ts';
import { type Out, sendRuns } from '../chat.ts';
import { measureProfile } from '../measure.ts';
import { pairPhone } from '../phone.ts';
import { type ProfileResults, emptyCell } from '../results.ts';
import { type World, startWorld } from '../world.ts';
import { exerciseAcp, exerciseCodex } from './fakes/self-check.ts';
import { cpuRuns, faultSendRuns, freezeRuns, heldRuns, provenRuns, reconnectRuns, streamRuns } from './probes.ts';
import { type Report, renderReport } from './table.ts';

setDefaultTimeout(8 * 60 * 60_000);

const env = (name: string, fallback: string): string => process.env[`FY_FERRET_TAIL_${name}`] ?? fallback;
const PROFILES = { clean: CLEAN, A: PROFILE_A, B: PROFILE_B } as const;
const enabled = process.env.FY_FERRET_TAIL === '1';

let world: World;
let out = '';
const log = (line: string): void => {
  const text = `${new Date().toISOString()} ${line}\n`;
  process.stderr.write(text);
  if (out !== '') appendFileSync(join(out, 'run.log'), text);
};

/** What `results.json` holds: every profile's cells, the fakes' lines and the base the numbers came from. */
interface Saved {
  baseSha: string;
  runs: number;
  profiles: Record<string, ProfileResults>;
  fakes: Record<string, string>;
}

describe.skipIf(!enabled)('the ferret-tail rig', () => {
  beforeAll(async () => {
    out = env('OUT', await mkdtemp(join(tmpdir(), 'fy-ferret-tail-out-')));
    await mkdir(out, { recursive: true });
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    try {
      world = await startWorld({ seed: 20261217, talk: true });
    } catch (error) {
      if (process.env.FY_FERRET_TAIL_OUT === undefined) await rm(out, { recursive: true, force: true });
      throw error;
    }
    log(`world up; results go to ${out}`);
  }, 600_000);

  afterAll(async () => {
    await world?.stop();
  });

  test('the rows', async () => {
    const names = env('PROFILES', 'clean,A,B').split(',') as (keyof typeof PROFILES)[];
    const only = new Set(env('ONLY', '').split(',').filter(Boolean));
    const wants = (step: string): boolean => only.size === 0 || only.has(step);
    const runs = Number(env('RUNS', '5'));
    const file = join(out, 'results.json');
    const sha = (await Bun.$`git rev-parse HEAD`.text()).trim();
    const saved: Saved = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as Saved)
      : { baseSha: sha, runs, profiles: {}, fakes: {} };
    if (saved.baseSha !== sha) log(`WARNING: results.json was measured on ${saved.baseSha}, this tree is ${sha}`);
    saved.fakes = {
      'Codex app-server (unix socket)': await exerciseCodex(out),
      'ACP agent (stdio)': await exerciseAcp(),
    };
    const save = async (): Promise<void> => {
      const report: Report = {
        baseSha: saved.baseSha,
        runs: saved.runs,
        when: new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'short' }),
        profiles: saved.profiles,
        fakes: saved.fakes,
      };
      await writeFile(file, `${JSON.stringify(saved, null, 2)}\n`);
      await writeFile(join(out, 'RESULTS-ferret-tail-before.md'), renderReport(report));
    };
    for (const name of names) {
      const profile = PROFILES[name];
      for (let wait = 0; (load()[1] ?? 0) > 60 && wait < 60; wait += 1) await Bun.sleep(30_000);
      log(
        `== profile ${name}: ${profile.rttMs} ms RTT, ${profile.kbps} kbps, ${profile.loss * 100}% loss (5-min load ${(load()[1] ?? 0).toFixed(1)})`,
      );
      world.setProfile(CLEAN);
      const { context, page } = await pairPhone(world);
      await page.close();
      world.setProfile(profile);
      const options = {
        runs,
        loadCapMs: loadCapMs(profile),
        blackoutMs: 30_000,
        quietMs: 0,
        log: (line: string) => log(`[${name}] ${line}`),
      };
      const chat = { world, context, options };
      const cells: Out = {};
      const theirs = ['openCurrent', 'reply', 'resume'].filter(wants);
      const mapped = new Set(theirs.map(step => ({ reply: 'chatReply', resume: 'chatResume' })[step] ?? step));
      const steps: readonly (readonly [string, () => Promise<void>])[] = [
        ['send', () => sendRuns(chat, cells)],
        ['proven', () => provenRuns(chat, cells)],
        ['stream', () => streamRuns(chat, cells)],
        ['freeze', () => freezeRuns(chat, cells)],
        ['reconnect', () => reconnectRuns(chat, cells)],
        ['cpu', () => cpuRuns(chat, cells)],
        ['sends', () => faultSendRuns(chat, cells)],
        ['held', () => heldRuns(chat, cells)],
      ];
      if (mapped.size > 0) Object.assign(cells, await measureProfile(world, context, options, mapped));
      for (const [step, run] of steps) {
        if (!wants(step)) continue;
        const started = performance.now();
        try {
          await run();
        } catch (error) {
          log(`${step} stopped: ${String(error)}`);
          const key = `${step}Error`;
          cells[key] ??= emptyCell('text');
          cells[key].failures.push(String(error instanceof Error ? error.message : error).slice(0, 200));
        }
        log(`${step} took ${Math.round((performance.now() - started) / 1000)} s`);
      }
      await context.close();
      // A partial re-run (ONLY) adds to what an earlier run of this profile measured; it never wipes it.
      saved.profiles[name] = { ...saved.profiles[name], ...cells };
      saved.runs = runs;
      await save();
    }
    await save();
    log('done');
  });
});
