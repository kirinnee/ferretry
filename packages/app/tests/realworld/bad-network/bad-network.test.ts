/**
 * THE BAD-NETWORK RIG (F7974, PR 1): the real 5.0 app on a simulated bad phone link, measured. See `RESULTS.md` for what it
 * found and how to read it, and `world.ts` for the sandbox rules.
 *
 *   FY_BAD_NETWORK=1          turns it on: the rig takes about two hours, so `task test:realworld` skips it unless asked
 *   FY_BAD_NETWORK_PROFILES   comma list of `clean,A,B,R` (default clean,A,B; R is the relay-like control, 150 ms RTT, 20 Mbps, no loss)
 *   FY_BAD_NETWORK_RUNS       runs per measurement (default 5)
 *   FY_BAD_NETWORK_ONLY       comma list of open (1a + 1b), openCurrent (1a alone), offline, answerBefore, answerAfter, reconnect, voice,
 *                             chatSend (6a–6d), chatDark (the dark-tap send of 6c alone), chatReply (7a–7b), chatResume (7c), chatReopen (7d), warmReturn (the warm return: the chat reopened after new messages) (default all but openCurrent)
 *   FY_BAD_NETWORK_QUIET_MS   the quiet run that counts false 4408 drops (default 300000)
 *   FY_BAD_NETWORK_OUT        where `results.json` and `run.log` go (default a temp folder, printed)
 *   FY_BAD_NETWORK_DIST       a built app folder to sign and serve instead of building one
 *
 * Run this file ALONE: the browser is shared by every file in a process, and the loopback-only launch (the no-outbound proof)
 * applies only if this file starts it.
 *
 * It needs the box quiet (the 5-minute load under 60) and Chromium; it is a realworld test because its numbers are the
 * machine's, never a pass/fail claim about the code.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { loadavg as load } from 'node:os';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEAN, PROFILE_A, PROFILE_B } from '../../../../../scripts/test/shaper/index.ts';
import { loadCapMs } from './cap.ts';
import { renderComparison } from './compare.ts';
import { measureProfile } from './measure.ts';
import { outboundProof } from './proof.ts';
import { pairPhone } from './phone.ts';
import { type ProfileResults, renderTables } from './results.ts';
import { type World, startWorld } from './world.ts';

setDefaultTimeout(6 * 60 * 60_000);

const env = (name: string, fallback: string): string => process.env[`FY_BAD_NETWORK_${name}`] ?? fallback;
// R is a relay-like control (not one of the owner's phone profiles): the window arithmetic of a relay path.
const RELAY_LIKE = { name: 'R', rttMs: 150, kbps: 20_000, loss: 0 } as const;
const PROFILES = { clean: CLEAN, A: PROFILE_A, B: PROFILE_B, R: RELAY_LIKE } as const;

const enabled = process.env.FY_BAD_NETWORK === '1';
let world: World;
let outDirectory = '';
let memoryTimer: ReturnType<typeof setInterval> | undefined;
let peakRssMb = 0;
const log = (line: string): void => {
  const text = `${new Date().toISOString()} ${line}\n`;
  process.stderr.write(text);
  if (outDirectory !== '') appendFileSync(join(outDirectory, 'run.log'), text);
};

describe.skipIf(!enabled)('the bad-network rig', () => {
  beforeAll(async () => {
    outDirectory = env('OUT', await mkdtemp(join(tmpdir(), 'fy-bad-network-out-')));
    await mkdir(outDirectory, { recursive: true });
    // Before the shared Chromium is launched: the browser itself reaches nothing outside this machine (see `chromium.ts`).
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    try {
      // The talking ferret (a stand-in `claude` in the daemon's own tmux) is started only for the chat steps.
      const asked = env('ONLY', '').split(',').filter(Boolean);
      const chat = asked.length === 0 || asked.some(name => name.startsWith('chat') || name === 'warmReturn');
      world = await startWorld({ seed: 20261203, talk: chat });
    } catch (error) {
      // Nothing was measured: a temp folder this run made (no `FY_BAD_NETWORK_OUT`) holds nothing worth keeping.
      if (process.env.FY_BAD_NETWORK_OUT === undefined) await rm(outDirectory, { recursive: true, force: true });
      throw error;
    }
    // The sandbox daemon runs IN this process, so this process's RSS is the daemon's (plus the rig's own): two rigs at once are judged by it.
    memoryTimer = setInterval(() => {
      const rss = Math.round(process.memoryUsage.rss() / 1024 / 1024);
      peakRssMb = Math.max(peakRssMb, rss);
      appendFileSync(join(outDirectory, 'rss.log'), `${new Date().toISOString()} ${rss} MB\n`);
    }, 30_000);
    log(`world up: ${world.boardItems} big board items; results go to ${outDirectory}`);
  }, 600_000);

  afterAll(async () => {
    clearInterval(memoryTimer);
    if (outDirectory !== '') log(`peak RSS of the rig process (the sandbox daemon is in it): ${peakRssMb} MB`);
    await world?.stop();
  });

  test('the bad-network measurements', async () => {
    const names = env('PROFILES', 'clean,A,B').split(',') as (keyof typeof PROFILES)[];
    const only = new Set(env('ONLY', '').split(',').filter(Boolean));
    const runs = Number(env('RUNS', '5'));
    const results: Record<string, ProfileResults> = {};
    for (const name of names) {
      const profile = PROFILES[name];
      // One Chromium at a time, and only while the box is quiet.
      for (let wait = 0; (load()[1] ?? 0) > 60 && wait < 60; wait += 1) await Bun.sleep(30_000);
      log(
        `== profile ${name}: ${profile.rttMs} ms RTT, ${profile.kbps} kbps, ${profile.loss * 100}% loss, cold-open cap ${Math.round(loadCapMs(profile) / 1000)} s (5-min load ${(load()[1] ?? 0).toFixed(1)})`,
      );
      // Each profile pairs ITS OWN phone: a context reused across profiles carried the last profile's storage, worker and
      // held state into the next (B's offline row was unexplained for that reason). Pairing is over the clean link, as the
      // plan says: it is not the owner's ask, and it always goes direct.
      world.setProfile(CLEAN);
      const { context, page } = await pairPhone(world);
      await page.close();
      world.setProfile(profile);
      results[name] = await measureProfile(
        world,
        context,
        {
          runs,
          // Derived from the link and the largest response, never picked by hand (`cap.ts`).
          loadCapMs: loadCapMs(profile),
          blackoutMs: 30_000,
          quietMs: Number(env('QUIET_MS', '300000')),
          log: line => log(`[${name}] ${line}`),
        },
        only,
      );
      await context.close();
      const proof = outboundProof();
      log(
        `TCP snapshot, ss -tnp (this process and Chromium, at this moment): ${proof.owned} TCP sockets owned, ${proof.outbound.length} with a non-loopback peer${proof.outbound.length === 0 ? '' : `: ${proof.outbound.join(' | ')}`}`,
      );
      await writeFile(join(outDirectory, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
      await writeFile(join(outDirectory, 'tables.md'), renderTables(results));
      await writeFile(join(outDirectory, 'compare.md'), renderComparison(results));
    }
    log('done');
  });
});
