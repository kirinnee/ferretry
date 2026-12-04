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

/** An agenda row that holds readable text is on screen. */
const READABLE = (): boolean => {
  const row = document.querySelector('[data-agenda-row]') as HTMLElement | null;
  if (row === null) return false;
  const box = row.getBoundingClientRect();
  return box.height > 0 && (row.textContent ?? '').trim().length > 10;
};

export interface Opened {
  readonly ok: boolean;
  readonly ms: number;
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
    await page.waitForFunction(READABLE, null, {
      timeout: Math.max(1000, capMs - (performance.now() - started)),
      polling: 100,
    });
    return { ok: true, ms: performance.now() - started, reason: '' };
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
  readonly reconnectMs?: number;
}

export const readDrops = async (page: Page): Promise<readonly LoggedDrop[]> => {
  const raw = await page.evaluate(() => localStorage.getItem('fy-carrier-drops-v1')).catch(() => null);
  if (raw === null) return [];
  try {
    return (JSON.parse(raw) as { drops: LoggedDrop[] }).drops;
  } catch {
    return [];
  }
};

/** Pairs a fresh phone over the CLEAN link (a real pairing link, opened in the real browser) and leaves it on a readable agenda. */
export const pairPhone = async (world: World): Promise<{ context: BrowserContext; page: Page }> => {
  const { context, page } = await world.phone();
  await page.goto(await world.pairLink());
  await page.getByRole('button', { name: 'Pair this device' }).click();
  await page.getByText('Connected. Paired with').waitFor({ timeout: 60_000 });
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
