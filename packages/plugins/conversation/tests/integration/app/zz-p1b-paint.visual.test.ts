/**
 * THROWAWAY (never merged): ROUND 6 website pictures in PAINT, PART 1 scenes 2 to 4 (helper p1b), each drawn by the Paint kit
 * (`zz-paint-kit.ts`) in the app's Paint style with its Watercolour palette, light and dark, dpr 2, shown 1:1:
 *
 *   p1-diff-<lap|ph>-<light|dark>          the git diff of src/login/form.ts in the real Files tab (header, tabs, hunk header, whole rows)
 *   p1-voice-listen-<lap|ph>-<light|dark>  the real phone chat with the live wave in the composer box (voice plugin, listen)
 *   p1-voice-speak-<lap|ph>-<light|dark>   the reply being read, with Stop (voice plugin, speak)
 *   p1-chart-<lap|ph>-<light|dark>         the tokens chart in an answer (four bars Mon to Thu, whole legend)
 *
 * A LAPTOP file is shot in a window as wide as the picture (520 or 400 css px), a PHONE file in a window 340 css px wide: so every
 * character is as large as the app draws it at that width (its small-screen sizes, 14 css px and up) and the page shows it 1:1.
 * Each picture keeps AIR css px of the painted ground around whole rows; it starts at a row's border and ends at one.
 * Proof lines go to `<FY_TRIAL_DIR>/measure.txt`. `FY_SITE_ONLY=diff,chart,voice` (or a piece name) narrows a run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import {
  buildScene,
  lookReport,
  paintContext,
  type Built,
  type Mode,
  type PaintServer,
  startPaintServer,
} from './zz-paint-kit.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const NOTES = join(OUT, 'measure.txt');
const note = (line: string): void => {
  try {
    appendFileSync(NOTES, `${line}\n`);
  } catch {
    // the picture is still made
  }
};

const ONLY = (process.env.FY_SITE_ONLY ?? '')
  .split(',')
  .map(part => part.trim())
  .filter(part => part !== '');

const DIFF = 'fixtures/zz-p1b-diff-scene.tsx';
const CHART = 'fixtures/zz-p1b-chart-scene.tsx';
const VOICE = 'fixtures/zz-p1b-voice-scene.tsx';
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
/** The painted ground kept around the rows of every picture (css px). */
const AIR = 14;
const FILE = 'src/login/form.ts';

const BASE_CSS = 'html,body{margin:0;padding:0}';
/** The Files tab as a block with AIR px of ground on every side; `#shot` (the scene's own box) keeps only its rows. */
const DIFF_CSS = `${BASE_CSS}html,body,#root{height:100%}#root{box-sizing:border-box;padding:${AIR}px}#shot{margin:0 !important}`;
/** The transcript on its own, as wide as the ground leaves (the round-3 page styles, the width opened). */
const CHART_CSS =
  `${BASE_CSS}html,body,#root{height:auto;min-height:100%}#root{box-sizing:border-box;padding:${AIR}px}` +
  '.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;width:100%}' +
  '.scene-chat .fy-transcript-shell{flex:0 0 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}' +
  '.scene-chat .fy-transcript{overflow:visible;-webkit-mask-image:none;mask-image:none}' +
  // `z` (a PHONE picture): the chat laid out 396 css px wide (the app's own phone layout, where the title and the legend are one line)
  // and scaled 0.8718x to the 340 stage; its 16.06 px padding is 14 px once scaled.
  `.z #root{width:396px;padding:${(AIR / (340 / 396)).toFixed(2)}px;zoom:${(340 / 396).toFixed(4)}}`;
/** The real chat page, inset by AIR px. With `v2` (set by the test) the page is a block at the top of a TALL window, so the sky and
 *  the hills keep the window's size and no hill reaches the picture; without it the window is fitted to the content (the old framing). */
const VOICE_CSS =
  `${BASE_CSS}html,body,#root{height:100%}main[data-shot]{left:${AIR}px !important;right:${AIR}px !important;top:${AIR}px !important}` +
  '.v2 main[data-shot]{position:absolute !important;bottom:auto !important;height:auto !important}' +
  '.v2 main[data-shot] .kt-chat-surface,.v2 main[data-shot] .kt-chat-surface > *,.v2 main[data-shot] .fy-chat-log{flex-basis:auto !important}';

const durianCss = async (): Promise<string> => {
  try {
    const root = dirname(createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'));
    const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
    return buildCss();
  } catch (error) {
    note(`DURIAN CSS MISSING: ${String(error).slice(0, 300)}`);
    return '';
  }
};

interface Spec {
  readonly piece: string;
  readonly family: 'diff' | 'chart' | 'voice';
  readonly kind: 'lap' | 'ph';
  readonly entry: string;
  readonly width: number;
  readonly height: number;
  /** The tallest this picture may be (css px). */
  readonly tallest: number;
  readonly touch: boolean;
  readonly shoot: (page: Page, spec: Spec, file: string) => Promise<void>;
}

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
const built: Built[] = [];
const failures = new Map<string, string>();

const want = (spec: Spec): boolean => ONLY.length === 0 || ONLY.includes(spec.family) || ONLY.includes(spec.piece);

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  const durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p1b-'));
  for (const [name, entry] of [
    ['diff', DIFF],
    ['chart', CHART],
    ['voice', VOICE],
  ] as const) {
    if (!SPECS.some(spec => spec.entry === entry && want(spec))) continue;
    try {
      built.push(await buildScene(packageRoot, join(directory, name), entry));
      note(`BUILT ${name}: ${entry}`);
    } catch (error) {
      failures.set(entry, String(error));
      note(`BUILD FAILED ${name}: ${entry}: ${String(error).slice(0, 1800)}`);
    }
  }
  if (built.length > 0)
    server = startPaintServer({
      built,
      pages: {
        [DIFF]: { css: DIFF_CSS },
        [CHART]: { css: CHART_CSS, sheets: durian === '' ? [] : [durian], paper: 'chat-page' },
        [VOICE]: { css: VOICE_CSS, sheets: durian === '' ? [] : [durian], paper: 'chat-page' },
      },
      packFolder: PACK,
      note,
    });
}, 600_000);

afterAll(async () => {
  if (server !== undefined) note(`SERVED ${server.served()}`);
  server?.stop();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** The width and height (pixels) written in a PNG's header. */
const pngSize = (png: Buffer): { readonly w: number; readonly h: number } => ({
  w: png.readUInt32BE(16),
  h: png.readUInt32BE(20),
});

/** Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas) and says its size. */
const save = async (page: Page, file: string, png: Buffer, what: string): Promise<void> => {
  await writeFile(join(OUT, `${file}.png`), png);
  const conv = await page.context().newPage();
  try {
    const b64 = await conv.evaluate(async (data: string) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d')?.drawImage(img, 0, 0);
      return c.toDataURL('image/webp', 0.92).split(',')[1] as string;
    }, png.toString('base64'));
    await writeFile(join(OUT, `${file}.webp`), Buffer.from(b64, 'base64'));
  } finally {
    await conv.close();
  }
  const { w, h } = pngSize(png);
  const webp = (await Bun.file(join(OUT, `${file}.webp`)).exists()) ? Bun.file(join(OUT, `${file}.webp`)).size : 0;
  note(`SIZE ${file} css ${Math.round(w / 2)}x${Math.round(h / 2)} png ${w}x${h} webp ${webp} B :: ${what}`);
};

/** Let every running animation reach its end state, and take the focus off anything. */
const settle = async (page: Page, ms: number): Promise<void> => {
  await page.waitForTimeout(ms);
  await page.evaluate(() => {
    document.getAnimations().forEach(animation => {
      try {
        animation.finish();
      } catch {
        /* an endless one */
      }
    });
    (document.activeElement as HTMLElement | null)?.blur?.();
  });
  await page.waitForTimeout(300);
};

/** One rectangle of the page, in css px with one decimal. */
const rectOf = (el: Element | null): { top: number; bottom: number; left: number; right: number } | null => {
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  const round = (n: number): number => Math.round(n * 10) / 10;
  return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right) };
};

/** Of the places a picture may start, the first that keeps it within its tallest; else the last (the fewest rows). */
const pickStart = (
  starts: readonly { readonly name: string; readonly top: number }[],
  end: number,
  tallest: number,
): { readonly name: string; readonly top: number; readonly over: boolean } => {
  for (const start of starts) {
    const top = Math.max(0, Math.floor(start.top - AIR));
    if (end + AIR - top <= tallest + 0.5) return { ...start, top, over: false };
    // Up to 3 px may come off the air above (never less than 11 px) so the picture stays within its tallest.
    const snug = Math.ceil(end + AIR - tallest);
    if (snug >= start.top - AIR - 3.5 && snug <= start.top - 11) return { ...start, top: snug, over: false };
  }
  const last = starts[starts.length - 1] ?? { name: 'top', top: AIR };
  return { ...last, top: Math.max(0, Math.floor(last.top - AIR)), over: true };
};

const shootDiff = async (page: Page, spec: Spec, file: string): Promise<void> => {
  // A person's way in: the folder, the folder, the file; then the diff switch of the open file.
  for (const [label, next] of [
    ['Open folder src', 'Open folder login'],
    ['Open folder login', 'Open file form.ts'],
    ['Open file form.ts', `Show git diff for ${FILE}`],
  ] as const) {
    await page.waitForSelector(`[aria-label^="${label}"]`, { timeout: 45_000 });
    await page.locator(`[aria-label^="${label}"]`).first().click();
    await page.waitForTimeout(350);
    await page.waitForSelector(`[aria-label^="${next}"]`, { timeout: 30_000 });
  }
  await page.locator(`[aria-label^="Show git diff for ${FILE}"]`).first().click();
  await page.waitForSelector('.kt-fs-diff-line', { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await settle(page, 1500);
  // The scene's box keeps its rows and the code box's own bottom padding (8 px): no blank tail.
  await page.evaluate(() => {
    const shot = document.getElementById('shot') as HTMLElement;
    const top = shot.getBoundingClientRect().top;
    let bottom = 0;
    shot.querySelectorAll('.kt-fs-diff-line').forEach(el => {
      bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
    });
    shot.style.height = `${Math.ceil(bottom - top + 8)}px`;
  });
  await page.waitForTimeout(400);
  const read = await page.evaluate(() => {
    const rectOf = (el: Element | null): { top: number; bottom: number; left: number; right: number } | null => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const round = (n: number): number => Math.round(n * 10) / 10;
      return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right) };
    };
    const shot = document.getElementById('shot');
    const grid = shot?.querySelector('.kt-fs-grid') ?? null;
    const title = shot?.querySelector<HTMLElement>('.kt-fs-title-path') ?? null;
    const code = shot?.querySelector('.kt-fs-code') ?? null;
    const lines = [...(shot?.querySelectorAll('.kt-fs-diff-line') ?? [])].map(line => {
      const text = line.querySelector('.kt-fs-diff-text');
      // Where the WORDS end: the text box stretches to the row's edge, so the inline boxes are read instead.
      const range = document.createRange();
      const boxes = text === null ? [] : (range.selectNodeContents(text), [...range.getClientRects()]);
      const r = line.getBoundingClientRect();
      return {
        kind: line.getAttribute('data-kind') ?? '?',
        text: text?.textContent ?? '',
        nums: [...line.querySelectorAll('.kt-fs-gutter')].map(gutter => gutter.textContent ?? ''),
        right: boxes.length === 0 ? 0 : Math.round(Math.max(...boxes.map(box => box.right)) * 10) / 10,
        h: Math.round(r.height * 10) / 10,
      };
    });
    const header = shot?.querySelector('.kt-fs-head') ?? null;
    const tabs = shot?.querySelector('.kt-fs-tabs') ?? null;
    return {
      shot: rectOf(shot),
      codeFont: grid === null ? '' : getComputedStyle(grid).fontSize,
      titleFont: title === null ? '' : getComputedStyle(title).fontSize,
      title: title?.textContent ?? '',
      titleBox: title === null ? null : `${title.scrollWidth} of ${title.clientWidth} px`,
      tab: shot?.querySelector('.kt-fs-tab[data-active="true"] .kt-fs-tab-open')?.textContent ?? '',
      header: rectOf(header),
      tabs: rectOf(tabs),
      lines,
      codeScrolls: code === null ? false : code.scrollWidth > code.clientWidth + 1,
    };
  });
  const start = pickStart([{ name: 'the tab header', top: read.shot?.top ?? AIR }], read.shot?.bottom ?? 0, spec.tallest);
  const clip = { x: 0, y: start.top, width: spec.width, height: Math.ceil((read.shot?.bottom ?? 0) + AIR - start.top) };
  await save(page, file, await page.screenshot({ clip }), `${read.lines.length} rows under the header and the tab row; air ${AIR} px; ${start.over ? 'OVER ITS TALLEST' : 'within its tallest'}`);
  const widest = Math.max(...read.lines.map(line => line.right));
  note(
    `DIFF ${file}: shot ${JSON.stringify(read.shot)}; header ${JSON.stringify(read.header)}; tabs ${JSON.stringify(read.tabs)}; title "${read.title.trim()}" (${read.titleBox}, ${read.titleFont}); tab "${read.tab.trim()}"; code font ${read.codeFont}; rows ${read.lines.length}; widest word ends ${widest} of ${read.shot?.right} (${((read.shot?.right ?? 0) - widest).toFixed(1)} px free inside the tab, ${spec.width - widest} of the picture); the code box scrolls: ${read.codeScrolls}`,
  );
  note(`DIFF-LINES ${file}: ${read.lines.map(line => `[${line.kind}|${line.nums.join('|')}|${line.h}|${line.right}]${line.text}`).join(' ‖ ')}`);
  note(`FONTS ${file}: ${await fontReport(page, ['.kt-fs-title-path', '.kt-fs-tab-open', '.kt-fs-gutter', '.kt-fs-diff-text'])}`);
};

const shootChart = async (page: Page, spec: Spec, file: string): Promise<void> => {
  await page.waitForSelector('[data-fy-render-chart="drawn"]', { timeout: 45_000 });
  await page.evaluate(() => document.fonts.ready);
  await settle(page, 2000);
  if (spec.kind === 'ph') {
    // A phone picture: the chat at the app's own 390 phone layout (title and legend on one line), scaled to the 340 stage.
    await page.evaluate(() => document.documentElement.classList.add('z'));
    await page.waitForTimeout(900);
  }
  const read = await page.evaluate(() => {
    const rectOf = (el: Element | null): { top: number; bottom: number; left: number; right: number } | null => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const round = (n: number): number => Math.round(n * 10) / 10;
      return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right) };
    };
    const chart = document.querySelector('.fy-render-chart');
    const root = document.getElementById('root');
    const legend = chart?.querySelector('.fy-render-chart-legend') ?? null;
    const canvas = chart?.querySelector('canvas') ?? null;
    return {
      rows: [...document.querySelectorAll('[data-transcript-kind]')].map(el => ({ kind: el.getAttribute('data-transcript-kind') ?? '', ...rectOf(el) })),
      chart: rectOf(chart),
      title: rectOf(chart?.querySelector('.fy-render-chart-title') ?? null),
      plot: rectOf(chart?.querySelector('.fy-render-chart-plot') ?? null),
      canvas: rectOf(canvas),
      legend: rectOf(legend),
      legendItems: [...(legend?.querySelectorAll('li') ?? [])].map(li => Math.round(li.getBoundingClientRect().top)),
      legendText: (legend?.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      legendFont: legend === null ? '' : getComputedStyle(legend).fontSize,
      titleFont: chart === null ? '' : getComputedStyle(chart.querySelector('.fy-render-chart-title') ?? chart).fontSize,
      zoom: root === null ? 1 : Number(getComputedStyle(root).zoom) || 1,
    };
  });
  // A laptop picture shows the question, the answer and the chart; a phone picture the chart alone (the answer's own block).
  const starts =
    spec.kind === 'lap'
      ? [
          { name: 'the question, the answer and the chart', top: read.rows[0]?.top ?? read.chart?.top ?? AIR },
          { name: 'the answer and the chart', top: read.rows[1]?.top ?? read.chart?.top ?? AIR },
          { name: 'the chart', top: read.chart?.top ?? AIR },
        ]
      : [{ name: 'the chart', top: read.chart?.top ?? AIR }];
  const start = pickStart(starts, read.legend?.bottom ?? 0, spec.tallest);
  const clip = { x: 0, y: start.top, width: spec.width, height: Math.ceil((read.legend?.bottom ?? 0) + AIR - start.top) };
  await save(page, file, await page.screenshot({ clip }), `${start.name}; air ${AIR} px; ${start.over ? 'OVER ITS TALLEST' : 'within its tallest'}`);
  note(
  note(`CHART ${file}: zoom ${read.zoom}`);
  if (spec.kind === 'lap' && start.name !== 'the chart') {
    // A SPARE: the chart alone (520 wide, shorter).
    const alone = pickStart([{ name: 'the chart', top: read.chart?.top ?? AIR }], read.legend?.bottom ?? 0, spec.tallest);
    await save(
      page,
      `${file}-alone`,
      await page.screenshot({ clip: { x: 0, y: alone.top, width: spec.width, height: Math.ceil((read.legend?.bottom ?? 0) + AIR - alone.top) } }),
      'SPARE: the chart alone',
    );
  }
  note(
    `CHART ${file}: starts with ${start.name}; rows ${JSON.stringify(read.rows)}; chart ${JSON.stringify(read.chart)}; title ${JSON.stringify(read.title)} (${read.titleFont}); plot ${JSON.stringify(read.plot)}; canvas ${JSON.stringify(read.canvas)}; legend ${JSON.stringify(read.legend)} (${read.legendFont}; item tops ${read.legendItems.join(',')}); legend "${read.legendText}"`,
  );
  note(`FONTS ${file}: ${await fontReport(page, ['.fy-render-chart-title', '.fy-render-chart-key'])}`);
};

/** What the voice page lays out: the chat page block, its rows, what sits above the composer, and where the hills begin. */
const voiceFrame = (page: Page, prefix: string): Promise<VoiceFrame> =>
  page.evaluate(prefixText => {
    const rectOf = (el: Element | null): { top: number; bottom: number; left: number; right: number } | null => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      const round = (n: number): number => Math.round(n * 10) / 10;
      return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right) };
    };
    const main = document.querySelector('main[data-shot]');
    const scroller = document.querySelector('.fy-transcript');
    const entries = [...document.querySelectorAll('[data-transcript-kind]')].map(el => ({ kind: el.getAttribute('data-transcript-kind') ?? '', ...rectOf(el) }));
    const column = document.querySelector('.fy-chat-input__column');
    // The outermost element above the composer whose words are the live draft (listen) or the reading chip (speak).
    const extra = column === null ? undefined : [...column.querySelectorAll('*')].find(el => (el.textContent ?? '').trim().startsWith(prefixText));
    const raw = Number.parseFloat(getComputedStyle(document.documentElement, '::after').height);
    return {
      main: rectOf(main),
      win: window.innerHeight,
      hills: Number.isFinite(raw) ? raw : 0,
      under: scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight,
      entries,
      extra: rectOf(extra ?? null),
      input: rectOf(document.querySelector('[data-session-input]')),
    };
  }, prefix);

interface VoiceFrame {
  readonly main: { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number } | null;
  readonly win: number;
  readonly hills: number;
  readonly under: number;
  readonly entries: readonly { readonly kind: string; readonly top: number; readonly bottom: number }[];
  readonly extra: { readonly top: number; readonly bottom: number } | null;
  readonly input: { readonly top: number; readonly bottom: number } | null;
}

/** The chat page as one window grown to its content (the framing of the round-2 and round-4c voice picture), for the fallback. */
const fitChat = async (page: Page, width: number): Promise<void> => {
  let height = await page.evaluate(() => {
    const content = document.querySelector('.fy-transcript-content')?.getBoundingClientRect().height ?? 0;
    const under = window.innerHeight - (document.querySelector('[data-session-input]')?.getBoundingClientRect().top ?? window.innerHeight);
    return Math.ceil(content + under + 8);
  });
  for (let round = 0; round < 5; round += 1) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(450);
    const under = await page.evaluate(() => {
      const scroller = document.querySelector('.fy-transcript');
      return scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight;
    });
    if (under <= 0) break;
    height += under + 6;
  }
};

const shootVoice =
  (talk: 'listen' | 'speak') =>
  async (page: Page, spec: Spec, file: string): Promise<void> => {
    await page.waitForSelector('[data-voice-mode-controls]', { timeout: 45_000 });
    await page.evaluate(() => document.fonts.ready);
    await settle(page, 5200);
    // The chat page as a block at the top of the tall window: the sky and the hills keep the window's size.
    await page.evaluate(() => document.documentElement.classList.add('v2'));
    await page.waitForTimeout(800);
    let frame = await voiceFrame(page, talk === 'speak' ? 'Reading' : 'And can it follow');
    let how = 'a block at the top of a tall window';
    note(`VOICE-BLOCK ${file}: ${JSON.stringify(frame)}`);
    const clear = frame.under <= 0 && (frame.main?.top ?? 0) >= AIR - 0.5 && (frame.main?.bottom ?? 0) + AIR <= frame.win - frame.hills;
    if (!clear) {
      await page.evaluate(() => document.documentElement.classList.remove('v2'));
      await page.waitForTimeout(400);
      await fitChat(page, spec.width);
      await page.waitForTimeout(500);
      frame = await voiceFrame(page, talk === 'speak' ? 'Reading' : 'And can it follow');
      how = 'a window FITTED to its content (the sky and the hills are that size)';
    }
    const bottom = frame.main?.bottom ?? 0;
    const starts = [
      { name: 'every row', top: frame.main?.top ?? AIR },
      ...(frame.entries[1] === undefined ? [] : [{ name: 'from the answer', top: frame.entries[1].top }]),
      ...(frame.extra === null ? [] : [{ name: talk === 'speak' ? 'from the reading chip and the composer' : 'from the live draft and the composer', top: frame.extra.top }]),
      { name: 'the composer only', top: frame.input?.top ?? bottom },
    ];
    const start = pickStart(starts, bottom, spec.tallest);
    const clip = { x: 0, y: start.top, width: spec.width, height: Math.ceil(bottom + AIR - start.top) };
    note(`VOICE ${file}: ${how}; frame main ${JSON.stringify(frame.main)} window ${frame.win} tall, hills ${frame.hills} px at the foot, transcript under ${frame.under}; entries ${JSON.stringify(frame.entries)}; above the composer ${JSON.stringify(frame.extra)}; input ${JSON.stringify(frame.input)}`);
    await save(page, file, await page.screenshot({ clip }), `${start.name}; air ${AIR} px; ${start.over ? 'OVER ITS TALLEST' : 'within its tallest'}`);
    note(`FONTS ${file}: ${await fontReport(page, ['[data-transcript-kind]', '[data-session-input]'])}`);
  };

/** The font of the first element each selector finds (size and family): what the app draws the words at. */
const fontReport = async (page: Page, selectors: readonly string[]): Promise<string> =>
  page.evaluate(list =>
    list
      .map(selector => {
        const el = document.querySelector(selector);
        if (el === null) return `${selector}: (none)`;
        const style = getComputedStyle(el);
        return `${selector}: ${style.fontSize} ${style.fontFamily.split(',')[0]?.trim() ?? ''}`;
      })
      .join(' | '),
    selectors,
  );

const path = (spec: Spec, mode: Mode): string => {
  const theme = `theme=watercolour-${mode}`;
  if (spec.family === 'diff')
    return `/?e=${DIFF}&${theme}&w=${spec.width - 2 * AIR}${spec.kind === 'ph' ? '&short=1' : ''}&h=${spec.height - 2 * AIR}`;
  if (spec.family === 'chart') return `/?e=${CHART}&${theme}&x=1`;
  return `/?e=${VOICE}&${theme}&talk=${spec.piece.endsWith('speak') ? 'speak' : 'listen'}`;
};

const SPECS: readonly Spec[] = [
  { piece: 'p1-diff', family: 'diff', kind: 'lap', entry: DIFF, width: 520, height: 900, tallest: 380, touch: false, shoot: shootDiff },
  { piece: 'p1-diff', family: 'diff', kind: 'ph', entry: DIFF, width: 340, height: 736, tallest: 300, touch: true, shoot: shootDiff },
  { piece: 'p1-voice-listen', family: 'voice', kind: 'lap', entry: VOICE, width: 400, height: 900, tallest: 420, touch: false, shoot: shootVoice('listen') },
  { piece: 'p1-voice-listen', family: 'voice', kind: 'ph', entry: VOICE, width: 340, height: 736, tallest: 330, touch: true, shoot: shootVoice('listen') },
  { piece: 'p1-voice-speak', family: 'voice', kind: 'lap', entry: VOICE, width: 400, height: 900, tallest: 420, touch: false, shoot: shootVoice('speak') },
  { piece: 'p1-voice-speak', family: 'voice', kind: 'ph', entry: VOICE, width: 340, height: 736, tallest: 330, touch: true, shoot: shootVoice('speak') },
  { piece: 'p1-chart', family: 'chart', kind: 'lap', entry: CHART, width: 520, height: 900, tallest: 480, touch: false, shoot: shootChart },
  { piece: 'p1-chart', family: 'chart', kind: 'ph', entry: CHART, width: 340, height: 736, tallest: 380, touch: true, shoot: shootChart },
];

describe('part 1 scenes 2 to 4 in Paint (round 6)', () => {
  for (const spec of SPECS)
    for (const mode of ['light', 'dark'] as const)
      it(`${spec.piece} ${spec.kind} ${mode}`, async () => {
        if (!want(spec)) return;
        if (failures.has(spec.entry)) throw new Error(failures.get(spec.entry));
        const origin = server?.origin ?? '';
        const context = await paintContext(browser, { mode, width: spec.width, height: spec.height, touch: spec.touch });
        const errors: string[] = [];
        try {
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const page = await context.newPage();
          page.on('pageerror', error => errors.push(String(error)));
          page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
          });
          const file = `${spec.piece}-${spec.kind}-${mode}`;
          await page.goto(`${origin}${path(spec, mode)}`);
          try {
            await spec.shoot(page, spec, file);
            note(`LOOK ${file}\n  ${await lookReport(page)}`);
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            note(
              `PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} overflow-x ${overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`,
            );
          } catch (error) {
            note(`FAIL ${file}: ${String(error).slice(0, 700)} | errors ${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
            await page.screenshot({ path: join(OUT, `FAIL-${file}.png`) }).catch(() => undefined);
            throw error;
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 300_000);
});
