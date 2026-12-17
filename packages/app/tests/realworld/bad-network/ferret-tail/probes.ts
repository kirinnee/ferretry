/**
 * THE FERRET-TAIL PROBES: the measurements the bad-network rig did not already have. The rows it did have (H1, H2, H5, H7, H9,
 * H10's open half) are read from `../measure.ts` cells (`rows.ts` says which). Each probe takes the same `Chat` the existing
 * chat rows take (a world on one shaped profile and one paired phone), runs `options.runs` times, and writes cells:
 * a run that cannot be measured says why. No model call: the ferret is the rig's stand-in `claude` and a transcript the rig writes.
 *
 *   H3  ftProven            tap → the harness's own transcript holds the typed line (the host clock, same as the page's)
 *   H6  ftStreamDown/Text   a 60 s reply at 40 tok/s, modelled as one 160 B record a second: bytes daemon → phone, and the text
 *   H8  ftFreezeShown/...   page frozen 30 s while 10 records are written: caught up; bytes sent vs bytes missed
 *   H10 ftReconnectSessions sessions dialled after a 10 s blackout, until a new record shows
 *   H12 ftSends             200 Sends with aborted requests and link resets at random points, judged against the transcript
 *   H13 ftCpuMain/Phone     ms of CPU per second while one ferret streams, idle taken off
 *   H19 ftHeldIdle/Busy     p95 of a daemon request, idle vs while the daemon's thread is held 2 s
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import {
  type Chat,
  type Out,
  cell,
  failAll,
  openCapMs,
  openChat,
  padTail,
  quiet,
  shortId,
  sleep,
  talkOf,
  waitSeen,
  watch,
} from '../chat.ts';
import { watchPage } from '../chat-probe.ts';
import { prepareKeeper } from '../phone.ts';
import { wordsOf } from '../talk.ts';
import { freezePage } from './freeze.ts';
import { type Outcome, accountSends, cpuRate, describeAccount, percentile } from './stats.ts';

type Keys = readonly (readonly [string, 'ms' | 'bytes' | 'count' | 'text'])[];

const why = (error: unknown): string =>
  `run stopped: ${String(error instanceof Error ? error.message : error)
    .split('\n')[0]
    ?.slice(0, 120)}`;

/** One fresh page over a padded tail, per run; a run that cannot open, or stops, is written down with its reason. */
const eachRun = async (
  chat: Chat,
  out: Out,
  tag: string,
  typeReady: boolean,
  keys: Keys,
  body: (page: Page, run: number) => Promise<void>,
): Promise<void> => {
  const { world, options } = chat;
  const profile = world.siteShaper.profile().name;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, chat.context, 'current');
    const { marker } = await padTail(world, `${tag}-${profile}-${run}`);
    const { page, opened } = await openChat(world, chat.context, marker, openCapMs(world), typeReady);
    try {
      if (!opened.ok) failAll(out, keys, opened.reason);
      else {
        await watchPage(page, null, openCapMs(world));
        await body(page, run);
      }
    } catch (error) {
      failAll(out, keys, why(error));
    } finally {
      world.endBlackout();
      await page.close().catch(() => undefined);
    }
    options.log(`${tag} run ${run} done`);
  }
};

const PROVEN: Keys = [['ftProven', 'ms']];
/** H3: tap → the harness wrote the line (its transcript holds it). */
export const provenRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { transcript } = talkOf(chat.world);
  const cap = openCapMs(chat.world);
  await eachRun(chat, out, 'proven', true, PROVEN, async (page, run) => {
    const token = `PROVEN-${run}-${shortId()}`;
    await page.locator('[data-live-editor]').first().fill(`Please ship ${token} when ready`);
    await sleep(150);
    await page.locator('[data-composer-send]').click();
    const tapped = Date.now();
    for (;;) {
      if (readFileSync(transcript.file(), 'utf8').includes(token))
        return void cell(out, 'ftProven', 'ms').values.push(Date.now() - tapped);
      if (Date.now() - tapped > cap)
        return void cell(out, 'ftProven', 'ms').failures.push(
          `the harness's transcript never held the line in ${Math.round(cap / 1000)} s`,
        );
      await sleep(50);
    }
  });
};

const STREAM: Keys = [
  ['ftStreamDown', 'bytes'],
  ['ftStreamText', 'bytes'],
];
const STREAM_RECORDS = 60;
const STREAM_BYTES = 160;
/** H6: a 60 s reply at 40 tok/s. Today a reply reaches the daemon as whole records, so the stream is modelled as one record a second. */
export const streamRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world } = chat;
  const { transcript } = talkOf(world);
  const cap = openCapMs(world);
  await eachRun(chat, out, 'stream', false, STREAM, async (page, run) => {
    await quiet(world, 3000, cap);
    const tokens = Array.from({ length: STREAM_RECORDS }, (_, index) => `STREAM-${run}-${index + 1}-${shortId()}`);
    for (const token of tokens) await watch(page, token);
    world.resetCounters();
    for (const token of tokens) {
      const started = performance.now();
      transcript.append([wordsOf(STREAM_BYTES, token, `END-${token}`)]);
      await sleep(Math.max(0, 1000 - (performance.now() - started)));
    }
    const last = await waitSeen(page, tokens[STREAM_RECORDS - 1] as string, cap);
    if (last === undefined) return failAll(out, STREAM, `the last record was not shown in ${Math.round(cap / 1000)} s`);
    cell(out, 'ftStreamDown', 'bytes').values.push(world.counters().daemon.downWritten);
    cell(out, 'ftStreamText', 'bytes').values.push(STREAM_RECORDS * STREAM_BYTES);
  });
};

const FREEZE: Keys = [
  ['ftFreezeShown', 'ms'],
  ['ftFreezeDown', 'bytes'],
  ['ftFreezeMissed', 'bytes'],
];
const FREEZE_MS = 30_000;
/** H8: the page frozen 30 s (as iOS suspends it) while 10 records are written; thawed, how long until it has them all and what that cost. */
export const freezeRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world } = chat;
  const { transcript } = talkOf(world);
  const cap = Math.max(120_000, openCapMs(world));
  await eachRun(chat, out, 'freeze', false, FREEZE, async (page, run) => {
    await quiet(world, 3000, openCapMs(world));
    const tokens = Array.from({ length: 10 }, (_, index) => `FROZEN-${run}-${index + 1}-${shortId()}`);
    for (const token of tokens) await watch(page, token);
    const cdp = await page.context().newCDPSession(page);
    let missed = 0;
    const writing = (async () => {
      for (const token of tokens) {
        await sleep(2000);
        missed += transcript.append([wordsOf(2048, token, `END-${token}`)]);
      }
    })();
    // A suspended iOS page loses its sockets: the link is gone for the window, and the reset on return is what the OS does.
    world.resetCounters();
    world.blackout();
    await freezePage(cdp, FREEZE_MS, sleep);
    await writing;
    world.endBlackout();
    const thawed = Date.now();
    let last = 0;
    for (const token of tokens) {
      const seen = await waitSeen(page, token, Math.max(1000, cap - (Date.now() - thawed)));
      if (seen === undefined)
        return failAll(
          out,
          FREEZE,
          `a record written while frozen was not shown ${Math.round(cap / 1000)} s after the thaw`,
        );
      last = Math.max(last, seen);
    }
    cell(out, 'ftFreezeShown', 'ms').values.push(Math.max(0, last - thawed));
    cell(out, 'ftFreezeDown', 'bytes').values.push(world.counters().daemon.downWritten);
    cell(out, 'ftFreezeMissed', 'bytes').values.push(missed);
  });
};

const RECONNECT: Keys = [['ftReconnectSessions', 'count']];
/** H10 (per reconnect): sessions dialled after a 10 s blackout until a record written afterwards shows. */
export const reconnectRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world } = chat;
  const { transcript } = talkOf(world);
  const cap = Math.max(120_000, openCapMs(world));
  await eachRun(chat, out, 'reconnect', false, RECONNECT, async (page, run) => {
    await quiet(world, 3000, openCapMs(world));
    const token = `AFTERDARK-${run}-${shortId()}`;
    await watch(page, token);
    world.blackout();
    await sleep(10_000);
    world.endBlackout();
    world.resetCounters();
    transcript.append([wordsOf(200, token, `END-${token}`)]);
    if ((await waitSeen(page, token, cap)) === undefined)
      return failAll(out, RECONNECT, `the record was not shown ${Math.round(cap / 1000)} s after the signal came back`);
    await sleep(3000);
    cell(out, 'ftReconnectSessions', 'count').values.push(world.daemonShaper.counters().connections);
  });
};

const CPU: Keys = [
  ['ftCpuMain', 'count'],
  ['ftCpuPhone', 'count'],
];
const cpuMs = (): number => {
  const used = process.cpuUsage();
  return (used.user + used.system) / 1000;
};
/** H13: CPU per second while one ferret streams a 1 KB record a second for 20 s, after the same box's idle rate is taken off. */
export const cpuRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world } = chat;
  const { transcript } = talkOf(world);
  await eachRun(chat, out, 'cpu', false, CPU, async (page, run) => {
    await quiet(world, 3000, openCapMs(world));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const phoneMs = async (): Promise<number> => {
      const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] };
      return (metrics.find(metric => metric.name === 'TaskDuration')?.value ?? 0) * 1000;
    };
    const idleFrom = cpuMs();
    const idlePhone = await phoneMs();
    await sleep(8000);
    const idleRate = cpuRate(cpuMs() - idleFrom, 8000);
    const idlePhoneRate = cpuRate((await phoneMs()) - idlePhone, 8000);
    const from = cpuMs();
    const phoneFrom = await phoneMs();
    for (let index = 0; index < 20; index += 1) {
      const started = performance.now();
      transcript.append([wordsOf(1024, `CPU-${run}-${index}`, `END-${index}`)]);
      await sleep(Math.max(0, 1000 - (performance.now() - started)));
    }
    cell(out, 'ftCpuMain', 'count').values.push(cpuRate(cpuMs() - from, 20_000, idleRate));
    cell(out, 'ftCpuPhone', 'count').values.push(cpuRate((await phoneMs()) - phoneFrom, 20_000, idlePhoneRate));
  });
};

const pool = async <T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> => {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
};

const SENDS = 200;
const ATTEMPTS = 6;
/** H12: 200 Sends over the shaped link; some requests are aborted at a random moment and retried under the SAME request id, and the link is reset at random. */
export const faultSendRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const { transcript, ferret } = talkOf(world);
  const profile = world.siteShaper.profile();
  const token = await world.daemon.adminToken();
  for (let run = 1; run <= options.runs; run += 1) {
    try {
      const tag = shortId();
      const ids = new Map<string, string>();
      const outcomes = new Map<string, Outcome>(
        Array.from({ length: SENDS }, (_, index) => [
          `FT12-${tag}-${String(index + 1).padStart(3, '0')}`,
          'unconfirmed',
        ]),
      );
      let running = true;
      const chaos = (async () => {
        while (running) {
          await sleep(3000 + Math.random() * 4000);
          if (!running) return;
          world.blackout();
          await sleep(800);
          world.endBlackout();
        }
      })();
      await pool([...outcomes.keys()], 8, async name => {
        const id = crypto.randomUUID();
        ids.set(name, id);
        for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
          const abort = new AbortController();
          // A third of the attempts are cut at a random moment within about two round trips.
          const cut =
            Math.random() < 0.34 ? setTimeout(() => abort.abort(), 5 + Math.random() * profile.rttMs * 2) : undefined;
          const answer = await fetch(`${world.daemonOrigin}/v1/ferrets/${ferret}/send`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${token}`,
              'content-type': 'application/json',
              'x-ferretry-client': 'cli',
              'x-fy-request-id': id,
            },
            body: JSON.stringify({ message: `${name} please ship`, now: true }),
            signal: abort.signal,
          }).catch(() => undefined);
          clearTimeout(cut);
          await answer?.arrayBuffer().catch(() => undefined);
          if (answer?.ok === true) return void outcomes.set(name, 'accepted');
          if (answer !== undefined && answer.status !== 503) return void outcomes.set(name, 'refused');
          await sleep(200 * attempt);
        }
      });
      running = false;
      await chaos;
      world.endBlackout();
      // Let the harness catch up: the transcript holds still for 10 s, or 90 s pass.
      let size = -1;
      for (let held = 0, waited = 0; held < 10_000 && waited < 90_000; waited += 1000) {
        await sleep(1000);
        const now = transcript.size();
        held = now === size ? held + 1000 : 0;
        size = now;
      }
      const text = readFileSync(transcript.file(), 'utf8');
      const account = accountSends(outcomes, text);
      // For every accepted Send the transcript lacks: what the daemon's own ledger says became of it (its fate), by request id.
      const fates = new Map<string, number>();
      for (const [name, outcome] of outcomes) {
        if (outcome !== 'accepted' || text.includes(name)) continue;
        const sendId = ids.get(name) ?? '';
        const row = await world.adminCall('GET', `/v1/ferrets/${ferret}/sends/${sendId}`);
        const fate = (JSON.parse(row.text) as { fate?: string }).fate ?? `ledger answered ${row.status}`;
        fates.set(fate, (fates.get(fate) ?? 0) + 1);
      }
      const said = [...fates].map(([fate, n]) => `${n} ${fate}`).join(', ');
      cell(out, 'ftSends', 'text').values.push(
        `${describeAccount(account)}${said === '' ? '' : ` (the daemon's ledger for the lost: ${said})`}`,
      );
    } catch (error) {
      cell(out, 'ftSends', 'text').failures.push(why(error));
    } finally {
      world.endBlackout();
    }
    options.log(`sends run ${run} done`);
  }
};

const HELD_PROBE = fileURLToPath(new URL('./held-probe.ts', import.meta.url));
const probe = async (url: string, token: string, forMs: number): Promise<{ readonly done: Promise<number[]> }> => {
  const child = Bun.spawn([process.execPath, HELD_PROBE, url, String(forMs)], {
    stdout: 'pipe',
    stderr: 'ignore',
    env: { PATH: process.env.PATH ?? '', FY_PROBE_TOKEN: token },
  });
  return { done: new Response(child.stdout).text().then(text => JSON.parse(text) as number[]) };
};
/** Blocks this process's event loop (and so the in-process daemon's) for `ms`, as a long synchronous task does. */
const hold = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** H19: a request to the daemon from ANOTHER process, p95 over 5 s idle, then over 12 s with the daemon's thread held for 2 s three times. */
export const heldRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const token = await world.daemon.adminToken();
  for (let run = 1; run <= options.runs; run += 1) {
    try {
      const idle = await probe(world.daemon.url, token, 5000);
      cell(out, 'ftHeldIdle', 'ms').values.push(percentile(await idle.done, 95));
      const busy = await probe(world.daemon.url, token, 12_000);
      for (let held = 0; held < 3; held += 1) {
        await sleep(2000);
        hold(2000);
      }
      cell(out, 'ftHeldBusy', 'ms').values.push(percentile(await busy.done, 95));
    } catch (error) {
      failAll(
        out,
        [
          ['ftHeldIdle', 'ms'],
          ['ftHeldBusy', 'ms'],
        ],
        why(error),
      );
    }
    options.log(`held run ${run} done`);
  }
};
