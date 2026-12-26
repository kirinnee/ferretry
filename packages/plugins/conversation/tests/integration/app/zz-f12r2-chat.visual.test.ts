/** THROWAWAY (never merged): ROUND 2 website pictures of segments 1 and 2. Real components, made-up data, 390 wide, light + dark, dpr 2, PNG + WebP. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
/** Which groups to run (comma list: voice, chart, chats, diff); empty = all. */
const ONLY = (process.env.FY_ONLY ?? '').split(',').filter(Boolean);
const want = (group: string): boolean => ONLY.length === 0 || ONLY.includes(group);

const VOICE = 'zz-f12r2-voice-scene.tsx';
const CHART = 'zz-f12r2-chart-scene.tsx';
const CHAT = 'zz-f12r2-chat-scene.tsx';
const FILES = 'zz-f12r2-files-scene.tsx';
const FILE = 'src/login/form.ts';

const BASE_CSS = 'html,body{margin:0;padding:0}';
/** The chat page as the app draws it: one window, the log above and the composer at its bottom. */
const CHAT_CSS = `${BASE_CSS}html,body,#root{height:100%}`;
/** The transcript on its own, as tall as its content (no window to scroll in). */
const COLUMN_CSS = `${BASE_CSS}html,body,#root{height:auto;min-height:100%}.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;width:390px}.scene-chat .fy-transcript-shell{flex:0 0 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}.scene-chat .fy-transcript{overflow:visible;-webkit-mask-image:none;mask-image:none}`;
/** The two ferret chats: kai's log alone, mika's whole chat page. */
const KAI_CSS = `${BASE_CSS}html,body,#root{height:100%}.scene-chat{box-sizing:border-box;display:flex;flex-direction:column;inset:0;position:fixed}.scene-chat .fy-transcript-shell{flex:1 1 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}.scene-sub{position:fixed;inset:0;background:var(--bg)}`;

/** Each scene entry: the page styles it is shown with, and whether the hypermedia (Durian) styles go on its page. */
const PAGES: Readonly<Record<string, { readonly css: string; readonly durian: boolean }>> = {
  [VOICE]: { css: CHAT_CSS, durian: true },
  [CHART]: { css: COLUMN_CSS, durian: true },
  [CHAT]: { css: KAI_CSS, durian: false },
  [FILES]: { css: `${BASE_CSS}html,body,#root{height:100%}`, durian: true },
};

interface Spec {
  readonly entry: string;
  readonly query: string;
  /** The file name without `-390-<light|dark>`. */
  readonly file: string;
  readonly wait: string;
  readonly vh: number;
  /** The picture starts at this element (less the frame's padding) instead of at the frame's top. */
  readonly start?: string;
  /** The picture ends at this element's bottom edge: a whole row, never mid-text. */
  readonly end?: string;
  readonly startPad?: number;
  /** The chat page is one window: fit the window to its content, then take the whole window. */
  readonly fit?: 'chat';
  readonly settle?: number;
}

const SPECS: readonly Spec[] = [
  // The real phone chat while it LISTENS (10:01 to 10:02, the next question heard so far) and while it SPEAKS (asked 10:03, answered 10:04).
  { entry: VOICE, file: 'f12-voice-listen-r2', query: 'talk=listen', wait: '[data-voice-mode-controls]', vh: 800, fit: 'chat', settle: 5200 },
  { entry: VOICE, file: 'f12-voice-speak-r2', query: 'talk=speak', wait: '[data-voice-mode-controls]', vh: 800, fit: 'chat', settle: 5200 },
  // The week chart in a chat answer (million tokens), at the real chart's smallest plot (200 px: its own minimum).
  { entry: CHART, file: 'f12r2-chart', query: 'x=1', wait: '[data-fy-render-chart="drawn"]', vh: 440, start: '[data-transcript-kind]', startPad: 10, end: '.fy-render-chart-legend', settle: 2000 },
];

let browser: Browser;
let durian = '';
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const built = new Map<string, { css: string; js: string }>();
const buildErrors = new Map<string, string>();

const durianCss = async (): Promise<string> => {
  try {
    const root = dirname(createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'));
    const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
    return buildCss();
  } catch (error) {
    console.log(`DURIAN CSS MISSING: ${String(error)}`);
    return '';
  }
};

const ENTRIES = [VOICE, CHART, CHAT, FILES].filter(entry => PAGES[entry] !== undefined);

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  durian = await durianCss();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-f12r2-'));
  for (const entry of ENTRIES) {
    const out = join(directory, entry.replace(/\.tsx$/u, ''));
    const child = Bun.spawn([process.execPath, sceneBuilder, '--out', out, '--entry', `fixtures/${entry}`], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) {
      buildErrors.set(entry, `build failed ${code}\n${stderr.slice(-1800)}\n${stdout.slice(-800)}`);
      console.log(`BUILD FAILED ${entry}: ${buildErrors.get(entry)}`);
      continue;
    }
    const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
    built.set(entry, { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') });
    console.log(`BUILT ${entry}`);
  }
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      const entry = url.searchParams.get('e') ?? '';
      const one = built.get(entry);
      const page = PAGES[entry];
      if (one === undefined || page === undefined) return new Response('no', { status: 404 });
      if (url.pathname === '/app.js') return new Response(one.js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${one.css}</style>${page.durian ? `<style>${durian}</style>` : ''}<style>${page.css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js?e=${entry}"></script></body></html>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
  });
}, 600_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** The width and height (in pixels) written in a PNG's header. */
const pngSize = (png: Buffer): { readonly w: number; readonly h: number } => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });

/** Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas) and says its size. */
const save = async (page: Page, file: string, png: Buffer, errors: readonly string[]): Promise<void> => {
  await writeFile(join(OUT, `${file}.png`), png);
  const conv = await page.context().newPage();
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
  await conv.close();
  const webp = Buffer.from(b64, 'base64');
  await writeFile(join(OUT, `${file}.webp`), webp);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const { w, h } = pngSize(png);
  console.log(`SHOT ${file} css ${Math.round(w / 2)}x${Math.round(h / 2)} png ${w}x${h}; webp ${webp.length} B; errors ${errors.length}; overflow-x ${overflow}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ')}` : ''}`);
};

interface Open {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly errors: string[];
}

/** A phone window (touch) on one scene. Nothing leaves this page: only the scene's own files load. */
const open = async (entry: string, query: string, scheme: 'light' | 'dark', vh: number): Promise<Open> => {
  const one = built.get(entry);
  if (one === undefined) throw new Error(buildErrors.get(entry));
  const context = await browser.newContext({ viewport: { width: 390, height: vh }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (new URL(url).origin === origin || url.startsWith('data:') || url.startsWith('blob:')) return await route.continue();
    return await route.abort();
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`${origin}/?e=${entry}&theme=studio-${scheme}&${query}`);
  return { context, page, errors };
};

/** Let every running animation reach its end state, and take the focus off anything (no focus-only stamp). */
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

/** The chat page: grow the window until the log shows its whole content without scrolling, then give the window's box. */
const fitChat = async (page: Page): Promise<{ x: number; y: number; width: number; height: number }> => {
  // The log's own content (not the scroller, which stretches with the window) plus everything under it, down to the composer's end.
  let height = await page.evaluate(() => {
    const content = document.querySelector('.fy-transcript-content')?.getBoundingClientRect().height ?? 0;
    const under = window.innerHeight - (document.querySelector('[data-session-input]')?.getBoundingClientRect().top ?? window.innerHeight);
    return Math.ceil(content + under + 8);
  });
  for (let round = 0; round < 4; round += 1) {
    await page.setViewportSize({ width: 390, height });
    await page.waitForTimeout(450);
    const under = await page.evaluate(() => {
      const scroller = document.querySelector('.fy-transcript');
      return scroller === null ? 0 : scroller.scrollHeight - scroller.clientHeight;
    });
    if (under <= 0) break;
    height += under + 6;
  }
  return { x: 0, y: 0, width: 390, height };
};

/** Shrink #shot to its content (no blank tail): the last drawn leaf, plus a little air. */
const fitShot = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const shot = document.getElementById('shot') as HTMLElement;
    const top = shot.getBoundingClientRect().top;
    let bottom = 0;
    shot.querySelectorAll('*').forEach(el => {
      if (el.children.length > 0 && !(el.textContent ?? '').trim()) return;
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.width > 0 && (el.children.length === 0 || el.matches('.kt-fs-diff-line,.kt-fs-row'))) bottom = Math.max(bottom, r.bottom);
    });
    shot.style.height = `${Math.ceil(bottom - top + 14)}px`;
  });
  await page.waitForTimeout(300);
};

describe('f12r2: voice and chart', () => {
  for (const spec of SPECS)
    for (const scheme of ['light', 'dark'] as const)
      it(`${spec.file} ${scheme}`, async () => {
        if (!want(spec.entry === VOICE ? 'voice' : 'chart')) return;
        const { context, page, errors } = await open(spec.entry, spec.query, scheme, spec.vh);
        try {
          await page.waitForSelector(spec.wait, { timeout: 45_000 });
          await page.evaluate(() => document.fonts.ready);
          await settle(page, spec.settle ?? 1500);
          let clip: { x: number; y: number; width: number; height: number };
          if (spec.fit === 'chat') {
            clip = await fitChat(page);
            await page.waitForTimeout(400);
          } else {
            const shot = await page.locator('[data-shot]').first().boundingBox();
            if (shot === null) throw new Error('no [data-shot] frame');
            let top = shot.y;
            let bottom = shot.y + shot.height;
            if (spec.start !== undefined) {
              const a = await page.locator(spec.start).first().boundingBox();
              if (a === null) throw new Error(`no start element ${spec.start}`);
              top = a.y - (spec.startPad ?? 8);
            }
            if (spec.end !== undefined) {
              const b = await page.locator(spec.end).first().boundingBox();
              if (b === null) throw new Error(`no end element ${spec.end}`);
              bottom = Math.min(bottom, b.y + b.height + 8);
            }
            top = Math.max(0, Math.floor(top));
            clip = { x: 0, y: top, width: 390, height: Math.ceil(bottom - top) };
          }
          const taller = await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 1);
          const png = await page.screenshot({ clip, ...(spec.fit === 'chat' || taller !== true ? {} : { fullPage: true }) });
          await save(page, `${spec.file}-390-${scheme}`, png, errors);
          expect(errors).toEqual([]);
        } catch (error) {
          console.log(`FAIL ${spec.file} ${scheme}: ${String(error).slice(0, 500)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
          await page.screenshot({ path: join(OUT, `FAIL-${spec.file}-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
          throw error;
        } finally {
          await context.close();
        }
      }, 150_000);
});

/** What the two chats must print (read off the page): the three messages between the ferrets, and no answer from nova. */
const CHAT_ROWS = (): string[] =>
  [...document.querySelectorAll('[data-transcript-kind]')].map(el => (el.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 160));

describe('f12r2: kai’s chat and mika’s chat, one moment, one height', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`chats ${scheme}`, async () => {
      if (!want('chats')) return;
      // ---- mika's own chat: one window, fitted to its content (the composer ends the window: no blank tail under it).
      const mika = await open(CHAT, 'scene=sub', scheme, 2600);
      // ---- kai's chat: its log alone, from the first message to the last card.
      const kai = await open(CHAT, 'scene=talk', scheme, 2600);
      try {
        for (const [one, last] of [[mika, 'Sent to Kai. Waiting for the next ask.'], [kai, 'Please review them now.']] as const) {
          await one.page.waitForSelector('[data-transcript-kind]', { timeout: 30_000 });
          await one.page.waitForFunction((text: string) => (document.body.innerText ?? '').includes(text), last, { timeout: 30_000 });
          await one.page.evaluate(() => document.fonts.ready);
          await settle(one.page, 1200);
        }
        const k = await kai.page.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>('[data-transcript-kind]')];
          const first = rows[0]?.getBoundingClientRect();
          const last = rows.at(-1)?.getBoundingClientRect();
          return { top: first?.top ?? 0, bottom: last?.bottom ?? 0, rows: rows.length };
        });
        const m = await mika.page.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>('[data-transcript-kind]')];
          return { bottom: rows.at(-1)?.getBoundingClientRect().bottom ?? 0, inputH: document.querySelector('[data-session-input]')?.getBoundingClientRect().height ?? 0 };
        });
        // The window of mika's chat as round 1 took it.
        const windowH = Math.ceil(m.bottom + m.inputH + 24);
        await mika.page.setViewportSize({ width: 390, height: windowH });
        await mika.page.waitForTimeout(800);
        const composerEnd = await mika.page.evaluate(() => document.querySelector('.fy-chat-input__column')?.getBoundingClientRect().bottom ?? 0);
        const mikaNatural = Math.min(Math.ceil(composerEnd + 8), windowH);
        // kai's log with the air round 1 gave it (12 px above the first message, 12 px under the last card).
        const kaiNatural = Math.ceil(k.bottom - k.top + 24);
        const target = Math.max(kaiNatural, mikaNatural);
        // The shorter picture gets the difference as air, half above and half below: a whole number of pixels, no cut line.
        const extra = target - kaiNatural;
        const topPad = Math.min(12 + Math.ceil(extra / 2), Math.floor(k.top));
        const bottomPad = 12 + (extra - (topPad - 12));
        // The top edge sits on a whole device pixel (dpr 2), so the picture is exactly `target` CSS px tall.
        const kaiClip = { x: 0, y: Math.floor(Math.max(0, k.top - topPad) * 2) / 2, width: 390, height: target };
        await kai.page.waitForTimeout(400);
        const kaiShot = await kai.page.screenshot({ clip: kaiClip });
        await save(kai.page, `pack-talk-chat-390-${scheme}`, kaiShot, kai.errors);

        let mikaShot: Buffer;
        if (mikaNatural >= target) {
          mikaShot = await mika.page.screenshot({ clip: { x: 0, y: 0, width: 390, height: mikaNatural } });
        } else {
          // Air UNDER the composer, on the page's own ground (the window itself stays as tall as its content).
          await mika.page.evaluate((height: number) => {
            const spacer = document.createElement('div');
            spacer.style.cssText = `position:absolute;left:0;top:0;width:100%;height:${height}px;background:var(--bg);z-index:-1`;
            document.body.append(spacer);
          }, target);
          mikaShot = await mika.page.screenshot({ clip: { x: 0, y: 0, width: 390, height: target }, fullPage: true });
        }
        await save(mika.page, `pack-sub-chat-390-${scheme}`, mikaShot, mika.errors);

        const kaiRows = await kai.page.evaluate(CHAT_ROWS);
        const mikaRows = await mika.page.evaluate(CHAT_ROWS);
        const delivered = await kai.page.evaluate(() => [...document.querySelectorAll('[data-transcript-kind]')].filter(el => (el.textContent ?? '').includes('Delivered')).length);
        console.log(`CHAT-HEIGHTS ${scheme}: kai natural ${kaiNatural} (rows ${kai.rows}), mika natural ${mikaNatural}, TARGET ${target}; kai air above ${topPad} below ${bottomPad}; png kai ${pngSize(kaiShot).h} mika ${pngSize(mikaShot).h}`);
        console.log(`KAI-ROWS ${scheme}: ${kaiRows.join(' ‖ ')}`);
        console.log(`MIKA-ROWS ${scheme}: ${mikaRows.join(' ‖ ')}`);
        expect(pngSize(kaiShot).h).toBe(2 * target);
        expect(pngSize(mikaShot).h).toBe(2 * target);
        // One moment: kai's chat ends with its message to nova, and nova has said nothing in it.
        expect(kaiRows.at(-1) ?? '').toContain('nova');
        expect(kaiRows.some(text => text.includes('from ferret nova'))).toBe(false);
        expect(delivered).toBe(2);
        expect([...kai.errors, ...mika.errors]).toEqual([]);
      } catch (error) {
        console.log(`FAIL chats ${scheme}: ${String(error).slice(0, 600)} | errors=${[...kai.errors, ...mika.errors].slice(0, 3).join(' | ').slice(0, 700)}`);
        await kai.page.screenshot({ path: join(OUT, `FAIL-pack-talk-chat-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        await mika.page.screenshot({ path: join(OUT, `FAIL-pack-sub-chat-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        throw error;
      } finally {
        await kai.context.close();
        await mika.context.close();
      }
    }, 240_000);
});

describe('f12r2: the git diff in the Files tab', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`diff ${scheme}`, async () => {
      if (!want('diff')) return;
      const { context, page, errors } = await open(FILES, 'w=390&h=640', scheme, 760);
      try {
        // A person's way in: the folder, the folder, the file; then the diff switch of the open file.
        for (const [label, next] of [['Open folder src', 'Open folder login'], [`Open folder login`, `Open file form.ts`], [`Open file form.ts`, `Show git diff for ${FILE}`]] as const) {
          await page.waitForSelector(`[aria-label^="${label}"]`, { timeout: 45_000 });
          await page.locator(`[aria-label^="${label}"]`).first().click();
          await page.waitForTimeout(350);
          await page.waitForSelector(`[aria-label^="${next}"]`, { timeout: 30_000 });
        }
        await page.locator(`[aria-label^="Show git diff for ${FILE}"]`).first().click();
        await page.waitForSelector('.kt-fs-diff-line', { timeout: 30_000 });
        await page.evaluate(() => document.fonts.ready);
        await settle(page, 1500);
        await fitShot(page);
        const read = await page.evaluate(() => {
          const shot = document.getElementById('shot') as HTMLElement;
          const box = shot.getBoundingClientRect();
          const lines = [...document.querySelectorAll('.kt-fs-diff-line')].map(line => {
            const text = line.querySelector('.kt-fs-diff-text');
            // Where the WORDS start and end. The box of the text stretches to the row's edge, so it says nothing; and the words are
            // coloured word by word (one inline box each), so every box is read and the first and the last are kept.
            const range = document.createRange();
            const boxes = text === null ? [] : (range.selectNodeContents(text), [...range.getClientRects()]);
            return {
              kind: line.getAttribute('data-kind') ?? '?',
              text: text?.textContent ?? '',
              nums: [...line.querySelectorAll('.kt-fs-gutter')].map(gutter => gutter.textContent ?? ''),
              left: boxes.length === 0 ? 0 : Math.min(...boxes.map(box => box.left)),
              right: boxes.length === 0 ? 0 : Math.max(...boxes.map(box => box.right)),
              scrolls: text === null ? false : text.scrollWidth > text.clientWidth,
            };
          });
          return {
            left: box.left,
            right: box.right,
            title: document.querySelector('.kt-fs-title')?.textContent ?? '',
            tab: document.querySelector('.kt-fs-tab[data-active] .kt-fs-tab-open')?.textContent ?? '',
            lines,
          };
        });
        const header = read.lines.find(line => line.text.startsWith('@@'))?.text.trim() ?? '(no hunk header)';
        const oldNumbers = read.lines.map(line => line.nums[0]?.trim() ?? '').filter(text => text !== '');
        const newNumbers = read.lines.map(line => line.nums[1]?.trim() ?? '').filter(text => text !== '');
        const widest = Math.max(...read.lines.map(line => line.right));
        const widestText = read.lines.find(line => line.right === widest)?.text ?? '';
        console.log(`DIFF ${scheme}: title "${read.title.trim()}" tab "${read.tab.trim()}"; shot ${Math.round(read.left)}..${Math.round(read.right)}; header "${header}"; rows ${read.lines.length}; old numbers [${oldNumbers.join(',')}] (${oldNumbers.length}); new numbers [${newNumbers.join(',')}] (${newNumbers.length}); widest line "${widestText.trim()}" (${widestText.trim().length} characters) is drawn from x ${read.lines.find(line => line.right === widest)?.left.toFixed(1)} to ${widest.toFixed(1)} of ${read.right.toFixed(1)} (${(read.right - widest).toFixed(1)} css px free before the picture's right edge); any line scrolled ${read.lines.some(line => line.scrolls)}`);
        console.log(`DIFF-LINES ${scheme}: ${read.lines.map(line => `[${line.kind}|${line.nums.join('|')}|${line.right.toFixed(0)}] ${line.text}`).join(' ‖ ')}`);
        const shot = page.locator('#shot');
        const box = await shot.boundingBox();
        await save(page, `f12r2-diff-view-390-${scheme}`, await shot.screenshot(), errors);
        expect(header).toBe('@@ -1,6 +1,6 @@');
        expect(oldNumbers).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(newNumbers).toEqual(['1', '2', '3', '4', '5', '6']);
        // No line touches the right edge: every line ends at least 12 px inside the picture.
        expect(read.right - widest).toBeGreaterThanOrEqual(12);
        expect(read.lines.some(line => line.scrolls)).toBe(false);
        expect(box?.width).toBe(390);
        expect(errors).toEqual([]);
      } catch (error) {
        console.log(`FAIL diff ${scheme}: ${String(error).slice(0, 600)} | errors=${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
        await page.screenshot({ path: join(OUT, `FAIL-f12r2-diff-view-390-${scheme}.png`), fullPage: true }).catch(() => undefined);
        throw error;
      } finally {
        await context.close();
      }
    }, 150_000);
});
