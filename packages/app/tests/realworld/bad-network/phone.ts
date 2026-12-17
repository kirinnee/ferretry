/**
 * THE PHONE: what a person does on it, as small measured steps over a paired Chromium context. Every wait has a cap and a
 * failed wait answers with what the page was SHOWING, so a failure is a reason, never a hang.
 */
import type { BrowserContext, Page } from 'playwright-core';
import type { World } from './world.ts';

export const agendaUrl = (world: World): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The page's own words, flattened and cut: what a person would read off the screen. */
export const screenText = async (page: Page, limit = 140): Promise<string> => {
  const read = page
    .evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim())
    .catch(() => 'the page could not be read');
  const text = await Promise.race([read, sleep(4000).then(() => 'the page did not answer')]);
  return text.slice(0, limit) || 'a blank page';
};

/** Any agenda row on screen holds readable text: a live row, or a row the device holds that the machine has not yet confirmed. */
const ANY_ROWS = (): boolean =>
  [...document.querySelectorAll<HTMLElement>('[data-agenda-row], [data-agenda-held-item], [data-ask]')].some(
    row => row.getBoundingClientRect().height > 0 && (row.textContent ?? '').trim().length > 10,
  );

/** An agenda row that holds readable text is on screen (`[data-ask]` is the row on a base where the agenda is drawn by the asks core). */
const READABLE = (): boolean => {
  const row = document.querySelector('[data-agenda-row], [data-ask]') as HTMLElement | null;
  if (row === null) return false;
  const box = row.getBoundingClientRect();
  return box.height > 0 && (row.textContent ?? '').trim().length > 10;
};

export interface Opened {
  readonly ok: boolean;
  readonly ms: number;
  /** The first moment any agenda text (a held row or a live one) was on screen, from the navigation; absent if none was. */
  readonly firstRowsMs?: number;
  /** When it failed: what the page showed. */
  readonly reason: string;
}

const shortError = (error: unknown): string =>
  String(error instanceof Error ? error.message : error)
    .split('\n')[0]
    ?.slice(0, 100) ?? 'unknown';

/** `page.goto` to the agenda and wait for the first readable row, for at most `capMs`. */
export const openAgenda = async (world: World, page: Page, capMs: number): Promise<Opened> => {
  const started = performance.now();
  try {
    await page.goto(agendaUrl(world), { waitUntil: 'commit', timeout: capMs });
    let firstRowsMs: number | undefined;
    const firstRows = page
      .waitForFunction(ANY_ROWS, null, { timeout: capMs, polling: 50 })
      .then(() => {
        firstRowsMs = performance.now() - started;
      })
      .catch(() => undefined);
    await page.waitForFunction(READABLE, null, {
      timeout: Math.max(1000, capMs - (performance.now() - started)),
      polling: 100,
    });
    await Promise.race([firstRows, sleep(0)]);
    const ms = performance.now() - started;
    return { ok: true, ms, reason: '', firstRowsMs: Math.min(firstRowsMs ?? ms, ms) };
  } catch (error) {
    const seen = await screenText(page);
    return {
      ok: false,
      ms: performance.now() - started,
      reason: `no readable agenda in ${Math.round(capMs / 1000)} s (${shortError(error).includes('Timeout') ? 'timed out' : shortError(error)}; page said: "${seen}")`,
    };
  }
};

/** The page asks its worker for a release check and waits for the answer (a check already running is shared). */
const askCheck = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>(done => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done();
        navigator.serviceWorker.controller?.postMessage({ type: 'fy-release-check' }, [channel.port2]);
      }),
  );

/** Forgets that any check was answered, as `release-reload.test.ts` does: a reader who last opened the app a while ago. */
const forgetCheck = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('fy-app', 1);
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const transaction = open.result.transaction('state', 'readwrite');
          const store = transaction.objectStore('state');
          const read = store.get('keeper');
          read.onsuccess = () => store.put({ ...(read.result as object), checkedAt: null }, 'keeper');
          transaction.oncomplete = () => done();
          transaction.onerror = () => fail(transaction.error);
        };
      }),
  );

/**
 * Sets the keeper up for a cold open, over the CLEAN link: `current` = a check was answered just now (a reload does not
 * wait for one); `due` = none was for a while (the first open after 10 minutes pays the check's wait). The profile that is
 * being measured is put back by the caller.
 */
export const prepareKeeper = async (world: World, context: BrowserContext, mode: 'current' | 'due'): Promise<void> => {
  const profile = world.siteShaper.profile();
  world.setProfile({ name: 'clean', rttMs: 0, kbps: 0, loss: 0 });
  const control = await context.newPage();
  try {
    await control.goto(`${world.siteOrigin}/manifest.webmanifest`, { timeout: 30_000 });
    await control.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30_000 });
    await askCheck(control);
    if (mode === 'due') await forgetCheck(control);
  } finally {
    await control.close();
    world.setProfile(profile);
  }
};

/** A drop the app logged for itself (`fy-carrier-drops-v1`): the close code and, once known, how long the reconnect took. */
export interface LoggedDrop {
  readonly code: number;
  readonly reason: string;
  readonly purpose: string;
  /** Epoch ms the app logged it. */
  readonly at: number;
  readonly reconnectMs?: number;
}

const readAllDrops = async (page: Page): Promise<readonly LoggedDrop[]> => {
  const raw = await page.evaluate(() => localStorage.getItem('fy-carrier-drops-v1')).catch(() => null);
  if (raw === null) return [];
  try {
    return (JSON.parse(raw) as { drops: LoggedDrop[] }).drops;
  } catch {
    return [];
  }
};

/**
 * The drops the app logged at or after `sinceEpochMs`. The log is a RING (the newest 100): it is sliced by the time each drop
 * says it happened, never by how many entries it held earlier, because the oldest entries fall off as new ones arrive.
 */
export const readDropsSince = async (page: Page, sinceEpochMs: number): Promise<readonly LoggedDrop[]> =>
  (await readAllDrops(page)).filter(drop => drop.at >= sinceEpochMs);

/** One WebSocket the page opened to the daemon's (shaped) address. Times are on this process's clock (`performance.now()`). */
interface BusSocket {
  readonly createdAt: number;
  firstFrameAt: number | undefined;
  closedAt: number | undefined;
}

/**
 * WATCHES THE LIVE CONNECTIONS a page holds to the daemon: every WebSocket to `daemonPort`. A session is LIVE once it has
 * received a frame (the sealed session answered) and has not closed. This is the proof a measurement needs that "live" means a
 * session, not only that the agenda happens to show text.
 */
export interface BusWatch {
  /** Sessions live now. */
  liveNow(): number;
  /** ms from `sinceMs` (a `performance.now()` reading) to the first frame of a session created at or after it; undefined if none yet. */
  openedAfter(sinceMs: number): number | undefined;
}

export const watchBus = (page: Page, daemonPort: string): BusWatch => {
  const sockets: BusSocket[] = [];
  page.on('websocket', socket => {
    if (new URL(socket.url()).port !== daemonPort) return;
    const entry: BusSocket = { createdAt: performance.now(), firstFrameAt: undefined, closedAt: undefined };
    sockets.push(entry);
    socket.on('framereceived', () => {
      entry.firstFrameAt ??= performance.now();
    });
    socket.on('close', () => {
      entry.closedAt = performance.now();
    });
  });
  return {
    liveNow: () => sockets.filter(entry => entry.firstFrameAt !== undefined && entry.closedAt === undefined).length,
    openedAfter: sinceMs => {
      const frames = sockets
        .filter(entry => entry.createdAt >= sinceMs && entry.firstFrameAt !== undefined)
        .map(entry => (entry.firstFrameAt as number) - sinceMs);
      return frames.length === 0 ? undefined : Math.min(...frames);
    },
  };
};

/**
 * COUNTS BOARD READS: the page's WebSockets to the daemon that received at least `minBytes` in all. A request is a session of
 * its own and the board answer (1,091 KB) is the only thing on an agenda open anywhere near that size, so one big session is
 * one board read. A read cut off before `minBytes` arrived is not counted, so this is a floor on reads STARTED.
 */
export const countBigSessions = (
  page: Page,
  daemonPort: string,
  minBytes: number,
): { count(): number; sizesKb(): readonly number[] } => {
  const received: number[] = [];
  page.on('websocket', socket => {
    if (new URL(socket.url()).port !== daemonPort) return;
    const at = received.push(0) - 1;
    socket.on('framereceived', frame => {
      received[at] = (received[at] ?? 0) + frame.payload.length;
    });
  });
  return {
    count: () => received.filter(bytes => bytes >= minBytes).length,
    /** Every session that received 50 KB or more, in KB, largest first (a read cut short shows here, below `minBytes`). */
    sizesKb: () =>
      received
        .filter(bytes => bytes >= 50 * 1024)
        .map(bytes => Math.round(bytes / 1024))
        .sort((a, b) => b - a),
  };
};

/** Waits (polling) for `until` for at most `capMs`; whether it held. */
export const waitFor = async (until: () => boolean, capMs: number): Promise<boolean> => {
  const deadline = performance.now() + capMs;
  while (performance.now() < deadline) {
    if (until()) return true;
    await sleep(100);
  }
  return until();
};

/** Words of an error with every secret taken out: Playwright prints the URL it was given, and a pairing URL carries a live code. */
export const scrubbed = (error: unknown, secrets: readonly string[]): string => {
  let text = String(error instanceof Error ? error.message : error);
  for (const secret of secrets) if (secret !== '') text = text.split(secret).join('[pairing link]');
  // Whatever form the fragment took, nothing after `#v1;` survives.
  return text.replace(/#v1;[^\s"'`)]*/g, '#[pairing link]');
};

/** Pairs a fresh phone over the CLEAN link (a real pairing link, opened in the real browser) and leaves it on a readable agenda. */
export const pairPhone = async (world: World): Promise<{ context: BrowserContext; page: Page }> => {
  const target = await world.pairTarget();
  try {
    return await pairWith(world, target);
  } catch (error) {
    // Nothing that reaches the log, the runner or a report may carry the one-time code: the error is REPLACED, with no cause.
    throw new Error(`pairing the phone failed: ${scrubbed(error, [target.fragment, target.code]).split('\n')[0]}`);
  }
};

const pairWith = async (
  world: World,
  target: { readonly url: string; readonly fragment: string },
): Promise<{ context: BrowserContext; page: Page }> => {
  const { context, page } = await world.phone();
  // Fragment-free: Playwright prints the URL it was given in a failed navigation's call log. The code goes in AFTER, in the page
  // (the router reads the address again on `hashchange`), where no tool echoes it.
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await page.getByRole('button', { name: 'Connect' }).click();
  // A machine with no passkey yet offers one before the pairing lands (a person taps "Not now"); THERE IS NO CONNECTED PAGE:
  // the success is a toast on the page the pairing lands on.
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  const opened = await openAgenda(world, page, 60_000);
  if (!opened.ok) throw new Error(`the paired phone's agenda never became readable: ${opened.reason}`);
  // The one-time naming prompt would sit over the agenda; a person taps "Not now" once.
  await page
    .getByRole('button', { name: 'Not now' })
    .first()
    .click({ timeout: 3000 })
    .catch(() => undefined);
  // The worker installs the WHOLE release before it takes over (a first visit downloads it): wait for it, over the clean link.
  await page
    .waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
      timeout: 240_000,
      polling: 500,
    })
    .catch(async () => {
      throw new Error(
        `the release worker never became active: ${await page.evaluate(async () => JSON.stringify({ reg: !!(await navigator.serviceWorker.getRegistration()), installing: !!(await navigator.serviceWorker.getRegistration())?.installing }))}`,
      );
    });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30_000 });
  await prepareKeeper(world, context, 'current');
  return { context, page };
};
