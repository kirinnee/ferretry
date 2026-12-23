/**
 * What the two onboarding end-to-end files share (the first run, and the End page of a Pair journey): the variants to walk, how the flow
 * names the page it is on, how a test waits for a page to be READY, and the load-aware time bounds. Split out of
 * onboarding-e2e.visual.test.ts so each file stays inside the 30 s a browser test file may take; nothing here asserts anything.
 */
import { readFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import type { Page } from 'playwright-core';
import { fullGrid, settled } from '../../support/browser/index.ts';

export interface Variant {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly dark: boolean;
}

export const VARIANTS = (
  process.env.FY_ONBOARDING_E2E_VARIANTS ?? (fullGrid() ? '390-dark,390-light,1280-light,1280-dark' : '390-dark')
)
  .split(',')
  .map((name): Variant => {
    const [width = '1280', scheme = 'light'] = name.trim().split('-');
    return {
      name: name.trim(),
      width: Number(width),
      height: Number(width) < 600 ? 844 : 800,
      dark: scheme === 'dark',
    };
  });

export const keyOf = async (tab: Page): Promise<string> =>
  await tab.evaluate(() => {
    if (document.querySelector('[data-flow-end]') !== null) return 'end';
    return document.querySelector('[data-flow-page]')?.getAttribute('data-flow-page') ?? '';
  });

/** Waits until the flow shows `key` (or the end) READY: the cover is down and the page has said so. */
export const reach = async (tab: Page, key: string): Promise<void> => {
  try {
    await tab.waitForFunction(
      wanted => {
        if (wanted === 'end') return document.querySelector('[data-flow-end]') !== null;
        const page = document.querySelector('[data-flow-page]');
        return page?.getAttribute('data-flow-page') === wanted && page.hasAttribute('data-ready');
      },
      key,
      { timeout: loadAware(15_000, IDLE_FRAME_MS) },
    );
  } catch {
    throw new Error(`expected the flow on ${key} but it is on ${await keyOf(tab)}`);
  }
  // The slide-in finishes before anything is measured or shot.
  await settled(tab);
  await shotOf(tab, key);
};

/**
 * LOAD-AWARE TIME BOUNDS (end B5). A fixed bound of N ms is a bound of N ms on an idle machine only: under load 50-70 the same
 * work takes several times as long and the test flaked red with nothing wrong in the product (a Next press measured 152 ms against
 * 150 at load 44, while the page's frames still read an idle 16.7 ms). So each bound is stated at idle and scales with the larger of
 * two measured slow-downs: the page's own median animation-frame interval (measured just before the act) over an idle frame, and the
 * host's load (the larger of the one-minute average and the runnable count of the last ten seconds) over its core count (twice, see `LOAD_MARGIN`). It is never tighter than the idle bound.
 */
export const IDLE_FRAME_MS = 1_000 / 60;
/** The one-minute load average lags and time-slicing costs more than the ratio (a press took 2.6x its idle time at a load ratio of 2.1). */
const LOAD_MARGIN = 2;
/**
 * The host's runnable-task count NOW (Linux: the fourth field of /proc/loadavg), because the one-minute average lags a burst by
 * minutes: a run that started at load 13 saw a Next press take 260 ms once other work arrived. Elsewhere the one-minute load stands in.
 */
const runnableNow = (): number => {
  try {
    return Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[3]?.split('/')[0]);
  } catch {
    return loadavg()[0] ?? 0;
  }
};
const recentRunnable: number[] = [];
const sampler = setInterval(() => {
  recentRunnable.push(runnableNow());
  if (recentRunnable.length > 20) recentRunnable.shift();
}, 500);
sampler.unref();
/** The host's slow-down: the larger of its one-minute load and the mean runnable count of the last ten seconds, over its core count. */
const hostSlowdown = (): number => {
  const recent =
    recentRunnable.length === 0 ? 0 : recentRunnable.reduce((sum, count) => sum + count, 0) / recentRunnable.length;
  return Math.max(loadavg()[0] ?? 0, recent) / cpus().length;
};
export const loadAware = (idleMs: number, frameMs: number): number =>
  Math.round(idleMs * Math.max(1, frameMs / IDLE_FRAME_MS, LOAD_MARGIN * hostSlowdown()));

// ─── PROBE (not for a PR): a webp of every page the flow reaches, when FY_FIRSTRUN_SHOTS is set ─────────────────────
let shotCount = 0;
export const shotOf = async (tab: Page, key: string): Promise<void> => {
  if (process.env.FY_FIRSTRUN_CONTRAST === '1') {
    const { contrastOf } = await import('./zz-contrast-probe.ts');
    shotCount += 1;
    await contrastOf(tab, `${tab.viewportSize()?.width ?? 0}-${key}-${shotCount}`);
    return;
  }
  const dir = process.env.FY_FIRSTRUN_SHOTS ?? '';
  if (dir === '') return;
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(dir, { recursive: true });
  const width = tab.viewportSize()?.width ?? 0;
  if (process.env.FY_FIRSTRUN_FOCUS === '1') {
    await tab.keyboard.press('Shift');
    await tab
      .locator('[data-step-next]')
      .first()
      .focus()
      .catch(() => undefined);
    await tab.waitForTimeout(150);
  }
  const dark = await tab.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  shotCount += 1;
  const png = (await tab.screenshot({ type: 'png' })).toString('base64');
  const probe = await tab.context().newPage();
  try {
    const webp = await probe.evaluate(async source => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d')?.drawImage(image, 0, 0);
      const blob: Blob = await new Promise(done => canvas.toBlob(b => done(b as Blob), 'image/webp', 0.82));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = '';
      for (const byte of bytes) text += String.fromCharCode(byte);
      return btoa(text);
    }, png);
    await writeFile(
      `${dir}/${width}-${dark ? 'dark' : 'light'}-${String(shotCount).padStart(2, '0')}-${key.replace(/[^a-z0-9.-]+/giu, '_')}.webp`,
      Buffer.from(webp, 'base64'),
    );
  } finally {
    await probe.close();
  }
};
