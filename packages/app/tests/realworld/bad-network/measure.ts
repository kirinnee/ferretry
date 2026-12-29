/**
 * THE FIVE MEASUREMENTS (plan §4), each run N times over one profile, each cell a MEASURED (M) value or the reason a run failed:
 *
 *   1 cold open to a readable agenda: the service worker installed and the release current; the first open after 10 minutes
 *     (the keeper's clock); offline. Bytes per cold open, by upstream, ride the same runs.
 *   3 an answer delivered exactly once after a 30 s blackout: the blackout BEFORE the answer lands, and AFTER it reached the
 *     daemon but before the reply (only the daemon's replies are cut, so the request arrives and the answer is lost).
 *   4 reconnect to live after a blackout (restore → the page's next session actually receiving, and the item shown); false 4408
 *     drops over a quiet 5 minutes, counted only once a live session was seen.
 *   5 the voice path the phone chooses.
 *
 * (2 is the byte counters of 1.) Every blackout ends the way a carrier's does: every open connection is reset.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { type Cell, emptyCell, type ProfileResults } from './results.ts';
import {
  agendaUrl,
  countBigSessions,
  openAgenda,
  prepareKeeper,
  readDropsSince,
  screenText,
  waitFor,
  watchBus,
} from './phone.ts';
import {
  describeRoutes,
  firstScreenBytes,
  observeSockets,
  type Phases,
  phasesOf,
  readPaint,
  routeBytes,
  sessionsAt,
} from './phases.ts';
import { chatDarkSends, chatReopen, chatReplies, chatResume, chatSends } from './chat.ts';
import { warmReturn } from './warm-return.ts';
import type { RouteEntry } from './phases.ts';
import type { World } from './world.ts';
import { LEAD_FERRET } from './seed.ts';

/** How long a card gets to settle by itself after the signal is back, before a person would press Retry. */
const SETTLE_CAP_MS = 60_000;
/** After the reply was lost, how long to watch the daemon for a second apply. */
const RESEND_WATCH_MS = 30_000;

/** A board read is 1,091 KB; a session that received at least this much is one (see `countBigSessions`). */
const BOARD_READ_MIN_BYTES = 500 * 1024;
/** How long a cold open stays up after the agenda is readable, so a second read that follows it is counted. */
const AFTER_OPEN_WATCH_MS = Number(process.env.FY_BAD_NETWORK_WATCH_MS ?? '20000');

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

type Mutable = ReturnType<typeof emptyCell>;
const cells = (): Record<string, Mutable> => ({});
const cell = (table: Record<string, Mutable>, key: string, kind: Mutable['kind']): Mutable =>
  (table[key] ??= emptyCell(kind));

export interface MeasureOptions {
  readonly runs: number;
  /** How long a page may take to show a readable agenda before the run is recorded as failed. */
  readonly loadCapMs: number;
  readonly blackoutMs: number;
  /** The quiet run that counts false 4408 drops. */
  readonly quietMs: number;
  readonly log: (line: string) => void;
}

interface Phone {
  readonly world: World;
  readonly context: BrowserContext;
  readonly options: MeasureOptions;
}

/** A fresh page, so nothing of the last run is in memory; storage and the worker stay (that is what "installed" means). */
const freshPage = async (phone: Phone): Promise<Page> => {
  const page = await phone.context.newPage();
  page.setDefaultTimeout(phone.options.loadCapMs);
  return page;
};

/** 1 + 2: cold opens, bytes. `modes` picks 1a (`current`), 1b (`due`) or both. */
const coldOpens = async (
  phone: Phone,
  out: Record<string, Mutable>,
  modes: readonly ('current' | 'due')[] = ['current', 'due'],
): Promise<void> => {
  const { world, options } = phone;
  for (const [key, mode] of [
    ['openCurrent', 'current'],
    ['openDue', 'due'],
  ] as const) {
    if (!modes.includes(mode)) continue;
    for (let run = 1; run <= options.runs; run += 1) {
      await prepareKeeper(world, phone.context, mode);
      world.resetCounters();
      const startedEpoch = Date.now();
      const page = await freshPage(phone);
      const daemonPort = new URL(world.daemonOrigin).port;
      const bigReads = countBigSessions(page, daemonPort, BOARD_READ_MIN_BYTES);
      const sockets = observeSockets(page, daemonPort);
      const navigatedAt = Date.now();
      const opened = await openAgenda(world, page, options.loadCapMs);
      const readableAt = opened.ok ? navigatedAt + opened.ms : undefined;
      const bytes = world.counters();
      // N-7: the same instant as the byte counters above, so the routes and the link bytes describe the same stretch.
      const atOpen = world.routeEntries();
      const sessionsAtOpen = sessionsAt(sockets, Date.now());
      const paintedAt = await readPaint(page);
      // After the bytes are taken (so no number above moves): keep the page open a while, then count the board reads it made.
      if (mode === 'current' && opened.ok) await sleep(AFTER_OPEN_WATCH_MS);
      if (mode === 'current') {
        recordOpen(out, {
          phases: phasesOf({ navigatedAt, paintedAt, readableAt }, sockets, atOpen),
          reason: opened.ok ? 'not reached' : `not reached (open failed: ${opened.reason})`,
          sessionsAtOpen,
          sessionsAfterWatch: sockets.length,
          routesAtOpen: atOpen,
          routesAfterWatch: world.routeEntries(),
          readableAt,
        });
        cell(out, 'boardReads', 'count').values.push(bigReads.count());
        cell(out, 'boardSessions', 'text').values.push(`${bigReads.sizesKb().join(' + ') || 'none'} KB`);
      }
      // What the app itself logged as closed during this open (code, then its reason), so a read that the browser's own
      // keepalive ended ("no sign of life") is seen rather than inferred from the bytes.
      const dropped = mode === 'current' ? await readDropsSince(page, startedEpoch) : [];
      if (mode === 'current')
        options.log(
          `${key} run ${run}: drop log ${JSON.stringify(dropped.map(drop => [drop.code, drop.reason, drop.purpose]))}`,
        );
      await page.close();
      options.log(`${key} run ${run}: ${opened.ok ? `${Math.round(opened.ms)} ms` : `failed ${opened.reason}`}`);
      if (opened.ok) cell(out, key, 'ms').values.push(opened.ms);
      else cell(out, key, 'ms').failures.push(opened.reason);
      if (mode === 'current') {
        if (opened.firstRowsMs !== undefined) cell(out, 'openFirstRows', 'ms').values.push(opened.firstRowsMs);
        else cell(out, 'openFirstRows', 'ms').failures.push(opened.reason);
      }
      if (mode === 'current') {
        // The bytes of a cold open that did not finish are what it moved before it gave up. DELIVERED = written to the far
        // side (to the phone for `Down`, to the server for `Up`); OFFERED = handed to the link, some of it still queued, or lost
        // in a blackout, when the run ended.
        cell(out, 'bytesSiteDown', 'bytes').values.push(bytes.site.downWritten);
        cell(out, 'bytesSiteUp', 'bytes').values.push(bytes.site.upWritten);
        cell(out, 'bytesDaemonDown', 'bytes').values.push(bytes.daemon.downWritten);
        cell(out, 'bytesDaemonUp', 'bytes').values.push(bytes.daemon.upWritten);
        cell(out, 'offeredSiteDown', 'bytes').values.push(bytes.site.down);
        cell(out, 'offeredSiteUp', 'bytes').values.push(bytes.site.up);
        cell(out, 'offeredDaemonDown', 'bytes').values.push(bytes.daemon.down);
        cell(out, 'offeredDaemonUp', 'bytes').values.push(bytes.daemon.up);
      }
    }
  }
};

/** The N-7 rows of one cold open (N7-a phases, N7-b sessions, N7-c bytes by route). */
const PHASE_KEYS: readonly (readonly [keyof Phases, string])[] = [
  ['dial', 'phaseDial'],
  ['session', 'phaseSession'],
  ['inventory', 'phaseInventory'],
  ['firstRoute', 'phaseFirstRoute'],
  ['paint', 'phasePaint'],
  ['readable', 'phaseReadable'],
];

const recordOpen = (
  out: Record<string, Mutable>,
  open: {
    readonly phases: Phases;
    readonly reason: string;
    readonly sessionsAtOpen: number;
    readonly sessionsAfterWatch: number;
    readonly routesAtOpen: readonly RouteEntry[];
    readonly routesAfterWatch: readonly RouteEntry[];
    readonly readableAt: number | undefined;
  },
): void => {
  for (const [phase, key] of PHASE_KEYS) {
    const at = open.phases[phase];
    if (at === undefined) cell(out, key, 'ms').failures.push(open.reason);
    else cell(out, key, 'ms').values.push(at);
  }
  cell(out, 'sessionsAtOpen', 'count').values.push(open.sessionsAtOpen);
  cell(out, 'sessionsAfterWatch', 'count').values.push(open.sessionsAfterWatch);
  cell(out, 'routesAtOpen', 'text').values.push(describeRoutes(routeBytes(open.routesAtOpen), ROUTES_SHOWN));
  cell(out, 'routesAfterWatch', 'text').values.push(describeRoutes(routeBytes(open.routesAfterWatch), ROUTES_SHOWN));
  if (open.readableAt !== undefined)
    cell(out, 'firstScreenRouteBytes', 'bytes').values.push(firstScreenBytes(open.routesAtOpen, open.readableAt));
  else cell(out, 'firstScreenRouteBytes', 'bytes').failures.push(open.reason);
};

/** How many routes a per-route cell names before it sums the rest. */
const ROUTES_SHOWN = 6;

/** 1: an open with no signal at all: the worker still answers the page; is there anything to read? */
const offlineOpens = async (phone: Phone, out: Record<string, Mutable>): Promise<void> => {
  const { world, options } = phone;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, phone.context, 'current');
    const page = await freshPage(phone);
    world.blackout();
    const started = performance.now();
    let shell = false;
    try {
      await page.goto(agendaUrl(world), { waitUntil: 'commit', timeout: 20_000 });
      await page.waitForFunction(() => (document.body?.innerText ?? '').trim().length > 20, null, {
        timeout: 20_000,
        polling: 100,
      });
      shell = true;
      cell(out, 'offlineShell', 'ms').values.push(performance.now() - started);
    } catch {
      cell(out, 'offlineShell', 'ms').failures.push(
        `the page painted nothing in 20 s (said: "${await screenText(page)}")`,
      );
    }
    // Offline the app draws the rows it holds: those rows carry `data-agenda-held-item`, never `data-agenda-row`.
    // Only this step accepts one; every other step counts live `[data-agenda-row]` rows only. Either way the row must be
    // VISIBLE (it has a box and is not hidden) and carry non-empty text, and the step records WHICH marker matched.
    const marker = await page
      .waitForFunction(
        () => {
          const shown = (selector: string): boolean =>
            [...document.querySelectorAll<HTMLElement>(selector)].some(element => {
              const box = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return (
                box.width > 0 &&
                box.height > 0 &&
                style.visibility !== 'hidden' &&
                style.display !== 'none' &&
                (element.innerText ?? '').trim().length > 0
              );
            });
          if (shown('[data-agenda-row]')) return 'live row [data-agenda-row]';
          if (shown('[data-agenda-held-item]')) return 'held rows [data-agenda-held-item]';
          return null;
        },
        null,
        { timeout: 15_000, polling: 100 },
      )
      .then(handle => handle.jsonValue() as Promise<string | null>)
      .catch(() => null);
    if (marker !== null) {
      cell(out, 'openOffline', 'ms').values.push(performance.now() - started);
      cell(out, 'openOfflineMarker', 'text').values.push(marker);
    } else
      cell(out, 'openOffline', 'ms').failures.push(
        `no agenda to read offline (${shell ? 'the shell opened' : 'nothing opened'}; page said: "${await screenText(page, 100)}")`,
      );
    options.log(`offline run ${run}: shell ${shell}, readable ${marker ?? false}`);
    world.endBlackout();
    await page.close();
  }
};

/** What the question's card shows about delivery, and whether a retry button is offered. */
const deliveryOf = (page: Page): Promise<{ marker: string; retry: boolean }> =>
  page
    .evaluate(() => {
      const marker = document.querySelector('[data-agenda-delivery]')?.getAttribute('data-agenda-delivery') ?? '';
      return { marker, retry: document.querySelector('[data-agenda-retry]') !== null };
    })
    .catch(() => ({ marker: 'unreadable', retry: false }));

/** 3: one answer under a 30 s blackout. `where` = which side of the daemon the answer is cut on. */
const answerRuns = async (phone: Phone, out: Record<string, Mutable>, where: 'before' | 'after'): Promise<void> => {
  const { world, options } = phone;
  const key = where === 'before' ? 'answerBefore' : 'answerAfter';
  let previous: string | undefined;
  for (let run = 1; run <= options.runs; run += 1) {
    const fail = (reason: string): void => {
      if (where === 'before') cell(out, `${key}Settle`, 'ms').failures.push(reason);
      else cell(out, `${key}Applied`, 'text').failures.push(reason);
      options.log(`${key} run ${run}: failed ${reason}`);
    };
    // Set the stage over the clean link: a fresh question, nothing else pending.
    const saved = world.siteShaper.profile();
    world.setProfile({ name: 'clean', rttMs: 0, kbps: 0, loss: 0 });
    if (previous !== undefined) await world.dismissQuestion(previous);
    const subject = `Answer ${key} ${run}: ship the fix?`;
    const id = await world.raiseQuestion(subject);
    previous = id;
    world.setProfile(saved);
    const page = await freshPage(phone);
    try {
      const opened = await openAgenda(world, page, options.loadCapMs);
      if (!opened.ok) {
        fail(opened.reason);
        continue;
      }
      await page.locator('[data-agenda-row]', { hasText: subject }).first().click({ timeout: 30_000 });
      const yes = page.getByRole('button', { name: /Yes/ }).first();
      await yes.waitFor({ state: 'visible', timeout: 30_000 });
      if (where === 'before') world.blackout();
      else world.blackoutReplies();
      const pressed = performance.now();
      await yes.click();
      // `after`: wait until the daemon has the answer; the reply is what is lost.
      let reached = pressed;
      if (where === 'after') {
        const deadline = performance.now() + 120_000;
        while ((await world.appliedAnswers(id)) === 0) {
          if (performance.now() > deadline) throw new Error('the answer never reached the daemon in 120 s');
          await sleep(250);
        }
        reached = performance.now();
      }
      await sleep(Math.max(0, options.blackoutMs - (performance.now() - reached)));
      world.endBlackout();
      const restored = performance.now();
      // Does it settle by itself?
      let settledMs: number | undefined;
      const sawMarkers = new Set<string>();
      let retryShownAt: number | undefined;
      // `before`: does the answer ever arrive by itself? `after`: it already arrived once; does anything send it AGAIN?
      const settleBy = restored + (where === 'before' ? SETTLE_CAP_MS : RESEND_WATCH_MS);
      let quietSince: number | undefined;
      while (performance.now() < settleBy) {
        const [state, applied] = await Promise.all([deliveryOf(page), world.appliedAnswers(id)]);
        if (state.marker !== '') sawMarkers.add(state.marker);
        if (state.retry && retryShownAt === undefined) retryShownAt = performance.now() - restored;
        if (where === 'before' && applied >= 1 && state.marker === '') {
          quietSince ??= performance.now();
          if (performance.now() - quietSince > 2000) {
            settledMs = quietSince - restored;
            break;
          }
        } else quietSince = undefined;
        await sleep(500);
      }
      // What the person is looking at now: is the question still open, and what does the screen say about it?
      const evidence = await page
        .evaluate(subjectText => {
          const row = [...document.querySelectorAll('[data-agenda-row]')].find(r =>
            (r.textContent ?? '').includes(subjectText),
          );
          const said = [...document.querySelectorAll('[role=status],[role=alert]')]
            .map(element => (element.textContent ?? '').replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .slice(0, 3)
            .join(' | ');
          return `question ${row === undefined ? 'gone from the list' : 'still open in the list'}; screen said "${said.slice(0, 100)}"`;
        }, subject)
        .catch(() => 'screen unreadable');
      let applied = await world.appliedAnswers(id);
      let how = 'by itself';
      if (settledMs === undefined && where === 'before') {
        // A person would press Retry; record that it was needed, then what Retry did.
        const retry = page.locator('[data-agenda-retry]').first();
        if (await retry.isVisible().catch(() => false)) {
          await retry.click();
          how = 'after a manual Retry';
          await sleep(20_000);
          applied = await world.appliedAnswers(id);
        }
      }
      cell(out, `${key}Applied`, 'text').values.push(`applied ${applied}×`);
      cell(out, `${key}UI`, 'text').values.push(
        `${evidence}; delivery marker ${[...sawMarkers].join('/') || 'none'}; Retry ${retryShownAt === undefined ? 'never offered' : 'offered'}`,
      );
      if (where === 'after') {
        if (applied !== 1)
          fail(`${applied === 0 ? 'answer lost (applied 0×)' : `double apply (${applied}×)`}; ${evidence}`);
      } else if (settledMs !== undefined && applied === 1) cell(out, `${key}Settle`, 'ms').values.push(settledMs);
      else
        fail(
          `${applied === 0 ? 'answer lost (applied 0×)' : applied > 1 ? `double apply (${applied}×)` : 'applied once'}, not settled ${how === 'by itself' ? `in ${SETTLE_CAP_MS / 1000} s` : how}; card marker ${[...sawMarkers].join('/') || 'none'}; ${evidence}${retryShownAt === undefined ? '' : `, Retry offered at +${Math.round(retryShownAt)} ms`}`,
        );
      options.log(
        `${key} run ${run}: applied ${applied}, settled ${settledMs === undefined ? 'never' : `${Math.round(settledMs)} ms`}`,
      );
    } catch (error) {
      world.endBlackout();
      fail(
        `run stopped: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 120)}`,
      );
      cell(out, `${key}Applied`, 'text').values.push(`applied ${await world.appliedAnswers(id)}×`);
    } finally {
      world.endBlackout();
      await page.close().catch(() => undefined);
    }
  }
  if (previous !== undefined) await world.dismissQuestion(previous);
};

/** The agenda has a row with this subject on screen. */
const rowShown = (page: Page, subject: string): Promise<boolean> =>
  page
    .evaluate(
      text => [...document.querySelectorAll('[data-agenda-row]')].some(row => (row.textContent ?? '').includes(text)),
      subject,
    )
    .catch(() => false);

/** 4: reconnect to live, and false drops. */
const reconnects = async (phone: Phone, out: Record<string, Mutable>): Promise<void> => {
  const { world, options } = phone;
  const daemonPort = new URL(world.daemonOrigin).port;
  for (let run = 1; run <= options.runs; run += 1) {
    const page = await freshPage(phone);
    const bus = watchBus(page, daemonPort);
    const opened = await openAgenda(world, page, options.loadCapMs);
    if (!opened.ok) {
      cell(out, 'reconnectToLive', 'ms').failures.push(opened.reason);
      cell(out, 'reconnectSession', 'ms').failures.push(opened.reason);
      await page.close();
      continue;
    }
    const startedEpoch = Date.now();
    world.blackout();
    await sleep(options.blackoutMs);
    world.endBlackout();
    const restored = performance.now();
    // Raise a question on the daemon the moment the signal is back. "Live" is BOTH: a session of the page's that is receiving
    // (it opened after the restore) AND the new item on screen. The session time is measured from the restore, not from the drop.
    const subject = `Live after blackout ${run}`;
    const id = await world.raiseQuestion(subject);
    let sessionAt: number | undefined;
    let itemAt: number | undefined;
    const deadline = restored + 120_000;
    while (performance.now() < deadline && (sessionAt === undefined || itemAt === undefined)) {
      sessionAt ??= bus.openedAfter(restored);
      if (itemAt === undefined && (await rowShown(page, subject))) itemAt = performance.now() - restored;
      await sleep(250);
    }
    if (sessionAt !== undefined) cell(out, 'reconnectSession', 'ms').values.push(sessionAt);
    else
      cell(out, 'reconnectSession', 'ms').failures.push(
        'no session of the page received anything in 120 s after the restore',
      );
    if (sessionAt !== undefined && itemAt !== undefined) {
      cell(out, 'reconnectToLive', 'ms').values.push(Math.max(sessionAt, itemAt));
    } else {
      cell(out, 'reconnectToLive', 'ms').failures.push(
        `not live in 120 s (session ${sessionAt === undefined ? 'never opened' : 'opened'}; item ${itemAt === undefined ? 'not shown' : 'shown'}; page said: "${await screenText(page, 100)}")`,
      );
    }
    const drops = await readDropsSince(page, startedEpoch);
    options.log(
      `reconnect run ${run}: session ${sessionAt === undefined ? 'never' : `${Math.round(sessionAt)} ms`}, item ${itemAt === undefined ? 'never' : `${Math.round(itemAt)} ms`}; drop log ${JSON.stringify(drops.map(drop => [drop.code, drop.reconnectMs]))}`,
    );
    await world.dismissQuestion(id);
    await page.close();
  }
  // False drops: a quiet run, nobody touching the link. It counts only if a live session was SEEN first: with none, "0 drops"
  // would mean nothing was connected, which is not the same as a keepalive that held.
  const page = await freshPage(phone);
  const bus = watchBus(page, daemonPort);
  const opened = await openAgenda(world, page, options.loadCapMs);
  const live = opened.ok && (await waitFor(() => bus.liveNow() > 0, options.loadCapMs));
  if (!live) {
    const reason = `unmeasurable: no live session was seen before the quiet window (${opened.ok ? 'the agenda opened but no session received anything' : opened.reason})`;
    cell(out, 'falseDrops4408', 'count').failures.push(reason);
    cell(out, 'quietDrops', 'text').failures.push(reason);
    options.log(`quiet run skipped: ${reason}`);
    await page.close();
    return;
  }
  const quietStartedEpoch = Date.now();
  await sleep(options.quietMs);
  const quiet = await readDropsSince(page, quietStartedEpoch);
  cell(out, 'falseDrops4408', 'count').values.push(quiet.filter(drop => drop.code === 4408).length);
  cell(out, 'quietDrops', 'text').values.push(
    quiet.length === 0 ? 'no drops' : quiet.map(drop => `${drop.code} ${drop.purpose}`).join(', '),
  );
  options.log(`quiet ${Math.round(options.quietMs / 1000)} s (live session seen first): ${quiet.length} drops`);
  await page.close();
};

/** 5: press Voice mode and see which path the phone takes. */
const voice = async (phone: Phone, out: Record<string, Mutable>): Promise<void> => {
  const { world, options } = phone;
  const page = await freshPage(phone);
  try {
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${LEAD_FERRET}/chat`, {
      waitUntil: 'commit',
      timeout: options.loadCapMs,
    });
    const button = page.locator('[data-voice-mode-start]').first();
    const offered = await button
      .waitFor({ state: 'visible', timeout: Math.min(options.loadCapMs, 20_000) })
      .then(() => true)
      .catch(() => false);
    if (!offered) {
      // Not a finding about the link: the sandbox's ferret is stopped, and Voice mode is offered for a running one.
      cell(out, 'voicePath', 'text').failures.push(
        'not measurable by this rig: Voice-mode button absent for a stopped ferret in the sandbox (the rig has no running ferret)',
      );
      return;
    }
    const before = await page.evaluate(() => document.body.innerText);
    const pressed = performance.now();
    await button.click();
    // The outcome is a sentence on the page: the phone's own speech banner, or the machine's answer.
    await page.waitForFunction(
      previous => {
        const now = document.body.innerText;
        return now !== previous && /speech|voice mode|phone/i.test(now.replace(previous, ''));
      },
      before,
      { timeout: 90_000, polling: 250 },
    );
    const after = await page.evaluate(() => document.body.innerText);
    const added = after
      .split('\n')
      .filter(line => line.trim() !== '' && !before.includes(line))
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 160);
    cell(out, 'voicePath', 'text').values.push(`${added} (after ${Math.round(performance.now() - pressed)} ms)`);
  } catch (error) {
    cell(out, 'voicePath', 'text').failures.push(
      `${String(error instanceof Error ? error.message : error)
        .split('\n')[0]
        ?.slice(0, 100)}; page said: "${await screenText(page, 100)}"`,
    );
  } finally {
    await page.close();
  }
};

/** Everything, over the profile the world is set to. */
export const measureProfile = async (
  world: World,
  context: BrowserContext,
  options: MeasureOptions,
  only: ReadonlySet<string>,
): Promise<ProfileResults> => {
  const phone: Phone = { world, context, options };
  const out = cells();
  const steps: readonly [string, () => Promise<void>][] = [
    ['open', () => coldOpens(phone, out)],
    ['openCurrent', () => coldOpens(phone, out, ['current'])],
    ['offline', () => offlineOpens(phone, out)],
    ['answerBefore', () => answerRuns(phone, out, 'before')],
    ['answerAfter', () => answerRuns(phone, out, 'after')],
    ['reconnect', () => reconnects(phone, out)],
    ['voice', () => voice(phone, out)],
    [
      'chatSend',
      () =>
        chatSends(
          { world, context, options: { runs: options.runs, blackoutMs: options.blackoutMs, log: options.log } },
          out,
        ),
    ],
    [
      'chatDark',
      () =>
        chatDarkSends(
          { world, context, options: { runs: options.runs, blackoutMs: options.blackoutMs, log: options.log } },
          out,
        ),
    ],
    [
      'chatReply',
      () =>
        chatReplies(
          { world, context, options: { runs: options.runs, blackoutMs: options.blackoutMs, log: options.log } },
          out,
        ),
    ],
    [
      'chatReopen',
      () =>
        chatReopen(
          { world, context, options: { runs: options.runs, blackoutMs: options.blackoutMs, log: options.log } },
          out,
        ),
    ],
    [
      'warmReturn',
      () =>
        warmReturn(
          { world, context, options: { runs: options.runs, blackoutMs: options.blackoutMs, log: options.log } },
          out,
        ),
    ],
    [
      'chatResume',
      () =>
        chatResume(
          { world, context, options: { runs: options.runs, blackoutMs: options.blackoutMs, log: options.log } },
          out,
        ),
    ],
  ];
  for (const [name, step] of steps) {
    // Nothing named runs everything but `openCurrent` (it is the `open` step's first half, asked for alone).
    if (only.size === 0 ? name === 'openCurrent' : !only.has(name)) continue;
    if (name === 'open' && only.has('openCurrent')) continue;
    const started = performance.now();
    try {
      await step();
    } catch (error) {
      options.log(`${name} stopped: ${String(error)}`);
      cell(out, `${name}Error`, 'text').failures.push(
        String(error instanceof Error ? error.message : error).slice(0, 200),
      );
    }
    options.log(`${name} took ${Math.round((performance.now() - started) / 1000)} s`);
  }
  return out as ProfileResults satisfies Record<string, Cell>;
};
