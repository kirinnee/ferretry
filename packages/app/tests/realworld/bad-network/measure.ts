/**
 * THE FIVE MEASUREMENTS (plan §4), each run N times over one profile, each cell a MEASURED (M) value or the reason a run failed:
 *
 *   1 cold open to a readable agenda: the service worker installed and the release current; the first open after 10 minutes
 *     (the keeper's clock); offline. Bytes per cold open, by upstream, ride the same runs.
 *   3 an answer delivered exactly once after a 30 s blackout: the blackout BEFORE the answer lands, and AFTER it reached the
 *     daemon but before the reply (only the daemon's replies are cut, so the request arrives and the answer is lost).
 *   4 reconnect to live after a blackout; false 4408 drops over a quiet 5 minutes.
 *   5 the voice path the phone chooses.
 *
 * (2 is the byte counters of 1.) Every blackout ends the way a carrier's does: every open connection is reset.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { type Cell, emptyCell, type ProfileResults } from './results.ts';
import { agendaUrl, openAgenda, prepareKeeper, readDrops, screenText } from './phone.ts';
import type { World } from './world.ts';
import { LEAD_FERRET } from './seed.ts';

/** How long a card gets to settle by itself after the signal is back, before a person would press Retry. */
const SETTLE_CAP_MS = 60_000;
/** After the reply was lost, how long to watch the daemon for a second apply. */
const RESEND_WATCH_MS = 30_000;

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

/** 1 + 2: cold opens, bytes. */
const coldOpens = async (phone: Phone, out: Record<string, Mutable>): Promise<void> => {
  const { world, options } = phone;
  for (const [key, mode] of [
    ['openCurrent', 'current'],
    ['openDue', 'due'],
  ] as const) {
    for (let run = 1; run <= options.runs; run += 1) {
      await prepareKeeper(world, phone.context, mode);
      world.resetCounters();
      const page = await freshPage(phone);
      const opened = await openAgenda(world, page, options.loadCapMs);
      const bytes = world.counters();
      await page.close();
      options.log(`${key} run ${run}: ${opened.ok ? `${Math.round(opened.ms)} ms` : `failed ${opened.reason}`}`);
      if (opened.ok) cell(out, key, 'ms').values.push(opened.ms);
      else cell(out, key, 'ms').failures.push(opened.reason);
      if (mode === 'current') {
        // The bytes of a cold open that did not finish are what it moved before it gave up.
        cell(out, 'bytesSiteDown', 'bytes').values.push(bytes.site.down);
        cell(out, 'bytesSiteUp', 'bytes').values.push(bytes.site.up);
        cell(out, 'bytesDaemonDown', 'bytes').values.push(bytes.daemon.down);
        cell(out, 'bytesDaemonUp', 'bytes').values.push(bytes.daemon.up);
      }
    }
  }
};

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
    const readable = await page
      .waitForFunction(() => document.querySelector('[data-agenda-row]') !== null, null, {
        timeout: 15_000,
        polling: 100,
      })
      .then(() => true)
      .catch(() => false);
    if (readable) cell(out, 'openOffline', 'ms').values.push(performance.now() - started);
    else
      cell(out, 'openOffline', 'ms').failures.push(
        `no agenda to read offline (${shell ? 'the shell opened' : 'nothing opened'}; page said: "${await screenText(page, 100)}")`,
      );
    options.log(`offline run ${run}: shell ${shell}, readable ${readable}`);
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
      let sawMarkers = new Set<string>();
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

/** 4: reconnect to live, and false drops. */
const reconnects = async (phone: Phone, out: Record<string, Mutable>): Promise<void> => {
  const { world, options } = phone;
  for (let run = 1; run <= options.runs; run += 1) {
    const page = await freshPage(phone);
    const opened = await openAgenda(world, page, options.loadCapMs);
    if (!opened.ok) {
      cell(out, 'reconnectToLive', 'ms').failures.push(opened.reason);
      await page.close();
      continue;
    }
    const before = (await readDrops(page)).length;
    world.blackout();
    await sleep(options.blackoutMs);
    world.endBlackout();
    const restored = performance.now();
    // Raise a question on the daemon the moment the signal is back; "live" is the page showing it.
    const saved = world.siteShaper.profile();
    const subject = `Live after blackout ${run}`;
    const id = await world.raiseQuestion(subject);
    void saved;
    try {
      await page.locator('[data-agenda-row]', { hasText: subject }).first().waitFor({ timeout: 120_000 });
      cell(out, 'reconnectToLive', 'ms').values.push(performance.now() - restored);
    } catch {
      cell(out, 'reconnectToLive', 'ms').failures.push(
        `the new item was not shown in 120 s (page said: "${await screenText(page, 100)}")`,
      );
    }
    const drops = (await readDrops(page)).slice(before);
    const reconnect = drops.map(drop => drop.reconnectMs).filter((ms): ms is number => ms !== undefined);
    if (reconnect.length > 0) cell(out, 'reconnectSession', 'ms').values.push(Math.max(...reconnect));
    else
      cell(out, 'reconnectSession', 'ms').failures.push(
        `no reconnect recorded in the drop log (${drops.length} drops)`,
      );
    options.log(`reconnect run ${run}: ${JSON.stringify(drops.map(drop => [drop.code, drop.reconnectMs]))}`);
    await world.dismissQuestion(id);
    await page.close();
  }
  // False drops: a quiet run, nobody touching the link.
  const page = await freshPage(phone);
  await openAgenda(world, page, options.loadCapMs);
  const before = (await readDrops(page)).length;
  await sleep(options.quietMs);
  const quiet = (await readDrops(page)).slice(before);
  cell(out, 'falseDrops4408', 'count').values.push(quiet.filter(drop => drop.code === 4408).length);
  cell(out, 'quietDrops', 'text').values.push(
    quiet.length === 0 ? 'no drops' : quiet.map(drop => `${drop.code} ${drop.purpose}`).join(', '),
  );
  options.log(`quiet ${Math.round(options.quietMs / 1000)} s: ${quiet.length} drops`);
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
        'not measurable on base: Voice-mode button absent for a stopped ferret in the sandbox',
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
    ['offline', () => offlineOpens(phone, out)],
    ['answerBefore', () => answerRuns(phone, out, 'before')],
    ['answerAfter', () => answerRuns(phone, out, 'after')],
    ['reconnect', () => reconnects(phone, out)],
    ['voice', () => voice(phone, out)],
  ];
  for (const [name, step] of steps) {
    if (only.size > 0 && !only.has(name)) continue;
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
