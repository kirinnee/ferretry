/**
 * THROWAWAY (never merged): ROUND 6, PART 1 SCENE 1, "The same chat for Claude Code and Codex", in PAINT.
 *
 * Four pictures, each in a LAPTOP window (1440 x 900, the piece 400 css wide) and a PHONE window (390 x 844, the piece 340 css wide), light and
 * dark, dpr 2, all drawn by the Paint kit (`zz-paint-kit.ts`): the Claude Code terminal, Kai's chat for it, the Codex terminal, Mika's chat for it.
 * The scene is `fixtures/zz-p1-scene.tsx`: the REAL `TerminalSnapshotView` and the REAL `Transcript`, cut by their data (which lines, which rows).
 * Every picture is a CLIP at row borders with 14 css px of the Paint ground all round. Nothing is hidden by CSS.
 *
 * The terminal pane is enlarged 1.2x as in round 3 (the real pane draws its text at 12 px at most, `FIT_MAX_FONT_PX`), so its text is 14.4 px.
 *
 * Files (webp beside the png, in FY_TRIAL_DIR):
 *   p1-term-<claude|codex>-vfull-lap-<mode>       laptop terminal, header + Update/Bash lines + Done line (13 rows)
 *   p1-chat-<claude|codex>-vfull-lap-<mode>        laptop chat: the request, the answer, the three tool rows, the Done line
 *   p1-term-<claude|codex>-vc-ph-<mode>            phone terminal, the header cut off: Update/Bash lines with their results + Done line (7 rows)
 *   p1-chat-<claude|codex>-vat-ph-<mode>           phone chat: the answer + the tools row
 *   x-...                                         spares, to choose from after looking (named in the SHOT lines of measure.txt)
 *   ref-real-app-lap-<mode>                        THE REAL APP at 1440 x 900 in Paint, for a side by side only (the repo's fake machine)
 *
 * `FY_SITE_ONLY=lap,ph,ref` narrows a run. Proof lines go to `<FY_TRIAL_DIR>/measure.txt`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium } from '@ferretry/app/testing/browser';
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
const want = (name: string): boolean => ONLY.length === 0 || ONLY.includes(name);

const SCENE = 'fixtures/zz-p1-scene.tsx';
const REAL = resolve(packageRoot, '../../../../../app/tests/integration/fixtures/mobile-scene.tsx');
const PACK = resolve(packageRoot, '../../../../../app/src/theme/packs/style/paint');
/** The scene's page: the piece starts 12 px down, so 14 px of ground fit above its first row. */
const CSS = 'html,body{margin:0}body{padding:0}#root{padding-top:12px}';

/** 14 css px of the Paint ground all round every picture. */
const AIR = 14;
/** The screens the landing page shows the pictures on. */
type Window_ = { readonly width: number; readonly height: number; readonly touch: boolean };
/** The picture widths (css px) the landing page shows 1:1. */
const LAPTOP: Window_ = { width: 1440, height: 900, touch: false };
const PHONE: Window_ = { width: 390, height: 844, touch: true };
const W_LAP = 400;
const W_PH = 340;
/** The enlargement of the real terminal pane (round 3's 1.2). */
const Z = 1.2;
const HARNESS = ['claude', 'codex'] as const;
type Who = (typeof HARNESS)[number];

let browser: Browser;
let directory = '';
let server: PaintServer | undefined;
const built: Built[] = [];
const failures = new Map<string, string>();

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-site-p1-'));
  const entries: readonly [string, string, boolean][] = [
    ['p1', SCENE, want('lap') || want('ph')],
    ['realapp', REAL, want('ref')],
  ];
  for (const [name, entry, needed] of entries) {
    if (!needed) continue;
    try {
      built.push(await buildScene(packageRoot, join(directory, name), entry));
      note(`BUILT ${name}: ${entry}`);
    } catch (error) {
      failures.set(name, String(error));
      note(`BUILD FAILED ${name}: ${entry}: ${String(error).slice(0, 1800)}`);
    }
  }
  for (const one of built) {
    const files = (await readdir(one.directory)).sort();
    note(`FILES beside app.css (${basename(one.entry)}): ${files.length} files; not fonts: ${files.filter(name => !name.endsWith('.woff2')).join(' ')}`);
  }
  if (built.length > 0)
    server = startPaintServer({
      built,
      pages: { [SCENE]: { css: CSS, paper: 'chat-page' }, [REAL]: { real: true } },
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

/** Writes the PNG and its WebP twin (quality 0.92, converted in a page's canvas). */
const save = async (page: Page, file: string, png: Buffer): Promise<void> => {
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
  note(`SIZE ${file} css ${Math.round(w / 2)}x${Math.round(h / 2)} png ${w}x${h} webp ${webp} B`);
};

/**
 * A CUT PIECE ON THE PAGE'S OWN GROUND: the picture is three parts of ONE screenshot of the page, laid on a canvas in order:
 * the AIR px of Paint ground above the piece, the piece from `top` to `end` (device px), the AIR px of ground under it. Used where a
 * row is cut off INSIDE a card (the terminal's header on a phone): there the ground cannot stand above the cut by itself.
 */
const compose = async (
  page: Page,
  png: Buffer,
  cut: { readonly top: number; readonly end: number; readonly air: number },
): Promise<{ readonly png: Buffer; readonly webp: Buffer }> => {
  const conv = await page.context().newPage();
  try {
    const out = await conv.evaluate(
      async (input: { data: string; cut: { top: number; end: number; air: number } }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${input.data}`;
        await img.decode();
        const piece = input.cut;
        const c = document.createElement('canvas');
        const body = piece.end - piece.top;
        c.width = img.naturalWidth;
        c.height = piece.air + body + piece.air;
        const ctx = c.getContext('2d');
        if (ctx === null) throw new Error('no canvas');
        ctx.drawImage(img, 0, 0, img.naturalWidth, piece.air, 0, 0, img.naturalWidth, piece.air);
        ctx.drawImage(img, 0, piece.top, img.naturalWidth, body, 0, piece.air, img.naturalWidth, body);
        ctx.drawImage(img, 0, img.naturalHeight - piece.air, img.naturalWidth, piece.air, 0, piece.air + body, img.naturalWidth, piece.air);
        return {
          png: c.toDataURL('image/png').split(',')[1] as string,
          webp: c.toDataURL('image/webp', 0.92).split(',')[1] as string,
        };
      },
      { data: png.toString('base64'), cut },
    );
    return { png: Buffer.from(out.png, 'base64'), webp: Buffer.from(out.webp, 'base64') };
  } finally {
    await conv.close();
  }
};

/** A length in css px snapped to a whole device pixel (dpr 2). */
const snap = (value: number): number => Math.round(value * 2) / 2;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const url = (mode: Mode, query: Readonly<Record<string, string>>): string =>
  `/?e=${SCENE}&theme=watercolour-${mode}&${new URLSearchParams(query)}`;

/**
 * THE TERMINAL. One page state, then each clip named in `variants`: where the clip starts (`header` = the pane's own header,
 * `afterHeader` = right under the header, `rows` = the first text row) and where it ends (`card` = the pane's own bottom edge, `rows` = the
 * last text row). Rows are 12 px x 1.5 at most, enlarged Z.
 */
const TERM_CLIPS: Readonly<Record<string, readonly [string, string]>> = {
  // eslint-disable-next-line no-restricted-syntax
  full: ['header', 'card'],
  c: ['afterHeader', 'card'],
  c1: ['rows', 'card'],
  c0: ['rows', 'rows'],
  b: ['header', 'card'],
};

const shootTerm = async (page: Page, files: Readonly<Record<string, string>>): Promise<void> => {
  await page.waitForSelector('pre[data-terminal-fit-px]', { timeout: 45_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  const g = await page.evaluate(() => {
    const box = (el: Element | null): Box | null => {
      if (el === null) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const piece = document.querySelector('[data-piece]');
    const pane = document.querySelector('[data-pane]');
    const card = pane?.firstElementChild ?? null;
    const pre = document.querySelector('pre[data-terminal-fit-px]');
    const scroller = document.querySelector('[data-testid="terminal-snapshot-scroller"]');
    return {
      piece: box(piece),
      card: box(card),
      header: box(card?.firstElementChild ?? null),
      pre: box(pre),
      scroller: box(scroller),
      fit: pre?.getAttribute('data-terminal-fit-px') ?? '',
      toggle: document.querySelector('[data-terminal-fit]')?.textContent ?? '',
      headerText: (card?.firstElementChild?.textContent ?? '').replace(/\s+/gu, ' ').trim(),
      lines: Number(piece?.getAttribute('data-lines') ?? 0),
      font: pre === null ? '' : `${getComputedStyle(pre).fontFamily.split(',')[0]} ${getComputedStyle(pre).fontSize}`,
    };
  });
  if (g.piece === null || g.card === null || g.header === null || g.pre === null) throw new Error('terminal pane not found');
  // The pane lays itself out at 1/Z of the picture and is enlarged Z, so every rect is already in the page's css px.
  const fit = Number(g.fit);
  const rowHeight = fit * 1.5 * Z;
  const rowsTop = g.pre.y + 8 * Z;
  const rowsBottom = rowsTop + g.lines * rowHeight;
  const top: Record<string, number> = { header: g.card.y, afterHeader: g.header.y + g.header.h, rows: rowsTop };
  const bottom: Record<string, number> = { card: g.card.y + g.card.h, rows: rowsBottom };
  const widest = Math.max(...(await page.evaluate(() => [...document.querySelectorAll('pre[data-terminal-fit-px]')].map(pre => pre.scrollWidth))));
  note(
    `TERM pane ${g.card.w.toFixed(1)}x${g.card.h.toFixed(1)} at x ${g.card.x.toFixed(1)} y ${g.card.y.toFixed(1)}; header ${g.header.h.toFixed(1)} "${g.headerText}" (${g.toggle}); ` +
      `text ${g.font} (the pane computed ${g.fit} px, drawn x${Z} = ${(fit * Z).toFixed(2)} px); rows ${g.lines} x ${rowHeight.toFixed(2)} from y ${rowsTop.toFixed(1)} to ${rowsBottom.toFixed(1)}; ` +
      `pre ${g.pre.w.toFixed(1)} wide, its text ${widest} px; scroller ${g.scroller === null ? '-' : `${g.scroller.w.toFixed(1)}x${g.scroller.h.toFixed(1)}`}`,
  );
  for (const [variant, file] of Object.entries(files)) {
    if (variant === 'cc') {
      // THE HEADER CUT OFF at its bottom edge, and the page's own ground above and under the rest of the card.
      const x = snap(g.piece.x);
      const y0 = snap(g.card.y - AIR);
      const y1 = snap(g.card.y + g.card.h + AIR);
      const whole = await page.screenshot({ clip: { x, y: y0, width: Math.round(g.piece.w), height: y1 - y0 } });
      const { top, end, air } = {
        top: Math.ceil((g.header.y + g.header.h - y0) * 2),
        end: Math.ceil((g.card.y + g.card.h - y0) * 2),
        air: AIR * 2,
      };
      const made = await compose(page, whole, { top, end, air });
      await writeFile(join(OUT, `${file}.png`), made.png);
      await writeFile(join(OUT, `${file}.webp`), made.webp);
      const { w, h } = pngSize(made.png);
      const wholeSize = pngSize(whole);
      note(
        `SIZE ${file} css ${w / 2}x${(h / 2).toFixed(1)} png ${w}x${h} webp ${made.webp.length} B`,
      );
      note(
        `SHOT ${file}: one screenshot of the card and its air (${wholeSize.w}x${wholeSize.h} px at x ${x} y ${y0}); kept: the top ${air} px of ground, the card from device row ${top} to ${end} (its header is above ${top}), the bottom ${air} px of ground`,
      );
      continue;
    }
    const [from, to] = TERM_CLIPS[variant] ?? ['header', 'card'];
    const y0 = snap(top[from] - AIR);
    const y1 = snap(bottom[to] + AIR);
    const clip = { x: snap(g.piece.x), y: y0, width: Math.round(g.piece.w), height: y1 - y0 };
    await save(page, file, await page.screenshot({ clip }));
    note(`SHOT ${file}: clip x ${clip.x} y ${clip.y} ${clip.width}x${clip.height} (from ${from} to ${to})`);
  }
};

/** THE CHAT: the clip runs from the top of the first row to the bottom of the last row, AIR all round, the picture `width` wide. */
const shootChat = async (page: Page, file: string, width: number, open: boolean): Promise<void> => {
  await page.waitForSelector('[data-piece] .fy-transcript', { timeout: 45_000 });
  await page.waitForTimeout(500);
  if (open) {
    // As the round-1 test did: the folded tools group of the chat is opened, as a person opens it.
    const group = page.locator('.fy-transcript button[aria-expanded="false"]').filter({ hasText: /tools/u });
    if ((await group.count()) > 0) await group.first().click();
    await page.waitForTimeout(350);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
  const g = await page.evaluate(() => {
    const box = (el: Element): Box => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height };
    };
    const piece = document.querySelector('[data-piece]');
    const scroller = document.querySelector('.fy-transcript');
    const content = document.querySelector('.fy-transcript-content');
    const size = (selector: string): string => {
      const el = document.querySelector(selector);
      return el === null ? '' : getComputedStyle(el).fontSize;
    };
    return {
      piece: piece === null ? null : box(piece),
      scroller: scroller === null ? null : box(scroller),
      rows:
        content === null
          ? []
          : [...content.children].map(el => ({ cls: typeof el.className === 'string' ? el.className.slice(0, 70) : '', ...box(el) })),
      sizes: {
        text: size('.fy-message p'),
        name: size('.fy-message header'),
        time: size('.fy-receipt'),
        tools: size('.fy-transcript button[aria-expanded]'),
      },
      groups: document.querySelectorAll('.fy-transcript button[aria-expanded]').length,
    };
  });
  if (g.piece === null) throw new Error('no chat piece');
  const rows = g.rows.filter(row => row.h > 0.5);
  if (rows.length === 0) throw new Error('no chat rows');
  const top = Math.min(...rows.map(row => row.y));
  const bottom = Math.max(...rows.map(row => row.y + row.h));
  const y0 = snap(top - AIR);
  const y1 = snap(bottom + AIR);
  const clip = { x: snap(g.piece.x + 2), y: y0, width, height: y1 - y0 };
  note(
    `CHAT rows ${rows.length}: ${rows.map(row => `${row.cls.split(' ')[0]} y${row.y.toFixed(1)} h${row.h.toFixed(1)}`).join(' | ')}; ` +
      `text ${g.sizes.text}, name ${g.sizes.name}, time ${g.sizes.time}, tools row ${g.sizes.tools}; groups ${g.groups}; ` +
      `scroller bottom ${g.scroller === null ? '-' : (g.scroller.y + g.scroller.h).toFixed(1)} (its last 12 px fade), last row bottom ${bottom.toFixed(1)}`,
  );
  await save(page, file, await page.screenshot({ clip }));
  note(`SHOT ${file}: clip x ${clip.x} y ${clip.y} ${clip.width}x${clip.height}`);
};

interface Spec {
  readonly name: string;
  readonly group: 'lap' | 'ph' | 'ref';
  readonly path: (mode: Mode) => string;
  readonly shoot: (page: Page, mode: Mode) => Promise<void>;
}

const SPECS: readonly Spec[] = [
  // ---- LAPTOP: 1440 x 900, the piece 400 css wide ----
  ...HARNESS.map((who: Who): Spec[] => [
    {
      name: `lap-term-${who}`,
      group: 'lap',
      path: mode => url(mode, { piece: 'term', who, w: `${W_LAP}`, z: `${Z}`, cut: 'full', paper: '0' }),
      shoot: async (page, mode) => {
        await shootTerm(page, { full: `p1-term-${who}-vfull-lap-${mode}` });
      },
    },
    {
      name: `lap-chat-${who}`,
      group: 'lap',
      path: mode => url(mode, { piece: 'chat', who, w: `${W_LAP}`, rows: '0-8' }),
      shoot: async (page, mode) => {
        await shootChat(page, `p1-chat-${who}-vfull-lap-${mode}`, W_LAP, true);
      },
    },
    {
      name: `lap-chat-${who}-collapsed`,
      group: 'lap',
      path: mode => url(mode, { piece: 'chat', who, w: `${W_LAP}`, rows: '0-7' }),
      shoot: async (page, mode) => {
        await shootChat(page, `x-p1-chat-${who}-collapsed-lap-${mode}`, W_LAP, false);
      },
    },
    {
      name: `lap-chat-${who}-z11`,
      group: 'lap',
      path: mode => url(mode, { piece: 'chat', who, w: `${W_LAP}`, rows: '0-8', zz: '1.1' }),
      shoot: async (page, mode) => {
        await shootChat(page, `x-p1-chat-${who}-z11-lap-${mode}`, W_LAP, true);
      },
    },
    // ---- PHONE: 390 x 844, the piece 340 css wide ----
    {
      name: `ph-term-${who}`,
      group: 'ph',
      path: mode => url(mode, { piece: 'term', who, w: `${W_PH}`, z: `${Z}`, cut: 'c', paper: '0' }),
      shoot: async (page, mode) => {
        const again = process.env.FY_P1_TERM_ONLY === '1';
        await shootTerm(
          page,
          again
            ? { cc: `p1-term-${who}-vcc-ph-${mode}` }
            : {
                c: `p1-term-${who}-vc-ph-${mode}`,
                c1: `x-p1-term-${who}-c1-ph-${mode}`,
                c0: `x-p1-term-${who}-c0-ph-${mode}`,
              },
        );
      },
    },
    {
      name: `ph-term-${who}-b`,
      group: 'ph',
      path: mode => url(mode, { piece: 'term', who, w: `${W_PH}`, z: `${Z}`, cut: 'b', paper: '0' }),
      shoot: async (page, mode) => {
        await shootTerm(page, { b: `x-p1-term-${who}-b-ph-${mode}` });
      },
    },
    {
      name: `ph-chat-${who}-at`,
      group: 'ph',
      path: mode => url(mode, { piece: 'chat', who, w: `${W_PH}`, rows: '1-7' }),
      shoot: async (page, mode) => {
        await shootChat(page, `p1-chat-${who}-vat-ph-${mode}`, W_PH, false);
      },
    },
    {
      name: `ph-chat-${who}-rat`,
      group: 'ph',
      path: mode => url(mode, { piece: 'chat', who, w: `${W_PH}`, rows: '0-7' }),
      shoot: async (page, mode) => {
        await shootChat(page, `x-p1-chat-${who}-rat-ph-${mode}`, W_PH, false);
      },
    },
    ...(who === 'claude'
      ? ([
          {
            name: 'ph-chat-claude-t3',
            group: 'ph',
            path: (mode: Mode) => url(mode, { piece: 'chat', who, w: `${W_PH}`, rows: '1-7' }),
            shoot: async (page: Page, mode: Mode) => {
              await shootChat(page, `x-p1-chat-claude-t3-ph-${mode}`, W_PH, true);
            },
          },
          {
            name: 'ph-chat-claude-ra',
            group: 'ph',
            path: (mode: Mode) => url(mode, { piece: 'chat', who, w: `${W_PH}`, rows: '0-1' }),
            shoot: async (page: Page, mode: Mode) => {
              await shootChat(page, `x-p1-chat-claude-ra-ph-${mode}`, W_PH, false);
            },
          },
        ] as const)
      : []),
  ]).flat(),
  // ---- THE REAL APP at 1440 x 900, for a side by side only ----
  {
    name: 'ref-real-app',
    group: 'ref',
    path: mode =>
      `/d/ws/ferrets/zoe/chat?e=${encodeURIComponent(REAL)}&theme=watercolour-${mode}&style=paint&palette=watercolour&mode=${mode}`,
    shoot: async (page, mode) => {
      await page.waitForSelector('[data-composer-send]', { timeout: 150_000 });
      try {
        await settled(page, { within: 30_000 });
      } catch (error) {
        note(`REALAPP did not settle by itself: ${String(error).slice(0, 300)}`);
        await page.waitForTimeout(1500);
      }
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(800);
      const text = await page.evaluate(() => {
        const size = (selector: string): string => {
          const el = document.querySelector(selector);
          return el === null ? '' : `${getComputedStyle(el).fontSize}`;
        };
        return `chat text ${size('.fy-message p')}, name ${size('.fy-message header')}, time ${size('.fy-receipt')}, body ${getComputedStyle(document.body).fontSize}, window ${window.innerWidth}x${window.innerHeight}`;
      });
      note(`REALAPP ${text}`);
      await save(page, `ref-real-app-lap-${mode}`, await page.screenshot());
    },
  },
];

const WINDOWS: Readonly<Record<Spec['group'], Window_>> = { lap: LAPTOP, ph: PHONE, ref: LAPTOP };

describe('part 1 scene 1 in Paint (round 6)', () => {
  for (const spec of SPECS)
    for (const mode of ['light', 'dark'] as const)
      it(`${spec.name} ${mode}`, async () => {
        if (!want(spec.group)) return;
        // FY_P1_TERM_ONLY=1: a short second run that makes only the phone terminals with the header cut off (variant cc).
        if (process.env.FY_P1_TERM_ONLY === '1' && !(spec.group === 'ph' && spec.name.startsWith('ph-term-') && !spec.name.endsWith('-b')))
          return;
        if (failures.has('p1') && spec.group !== 'ref') throw new Error(failures.get('p1'));
        if (failures.has('realapp') && spec.group === 'ref') throw new Error(failures.get('realapp'));
        const origin = server?.origin ?? '';
        const context = await paintContext(browser, { mode, ...WINDOWS[spec.group] });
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
          await page.goto(`${origin}${spec.path(mode)}`);
          const file = `${spec.name}-${mode}`;
          try {
            await spec.shoot(page, mode);
            note(`LOOK ${file}\n  ${await lookReport(page)}`);
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
            note(`PAGE ${file} window ${await page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`)} overflow-x ${overflow} errors ${errors.length}${errors.length > 0 ? ` :: ${errors.slice(0, 3).join(' | ').slice(0, 500)}` : ''}`);
          } catch (error) {
            note(`FAIL ${file}: ${String(error).slice(0, 700)} | errors ${errors.slice(0, 3).join(' | ').slice(0, 700)}`);
            await page.screenshot({ path: join(OUT, `FAIL-${file}.png`) }).catch(() => undefined);
            throw error;
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 180_000);
});
