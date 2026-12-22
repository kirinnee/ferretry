/**
 * A TERMINAL WHOSE FONT ARRIVES LATE ENDS UP THE SIZE OF ONE WHOSE FONT DID NOT (PR 2735).
 *
 * The deck waits at most `FONT_WAIT_MS` for the bundled face, then opens on the fallback so a blocked or dropped request never
 * leaves it blank. xterm measures a cell once, when it opens: a face that lands afterwards was applied by the browser but not
 * measured, so the terminal kept the fallback's cells (13x17 and 55 columns on a box with only a proportional face, against 8x19 and
 * 89 columns on a normal load) and the shell was told the wrong width. Over the REAL deck and a REAL xterm in Chromium, with the
 * face requests held and then released: the terminal ends at the cell size and column count of a normal load, and the stream's
 * last resize frame says so. An aborted request stays readable.
 *
 * `FY_TERMINAL_FONT_SHOTS_DIR=<dir>` keeps `<case>.png` and `<case>.json` (local evidence for the PR, never committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page, Route } from 'playwright-core';
import { chromium } from 'playwright-core';
import { sceneBuilder, settled } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const fontPack = join(packageRoot, '../../../../../app/src/theme/packs/font/jetbrains-mono');
const shotsDir = process.env.FY_TERMINAL_FONT_SHOTS_DIR ?? '';
/** Past the loader's three-second patience, so the terminal has opened on the fallback before the face is let go. */
const PAST_PATIENCE_MS = 3_600;

interface Shape {
  readonly cols: number;
  readonly rows: number;
  readonly cell: readonly [number, number];
  readonly resizes: readonly string[];
  readonly text: string;
  readonly faces: readonly string[];
}

let drawn: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-terminal-font-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/terminal-font-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the terminal font scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html data-theme="studio-light" data-style="studio" data-palette="studio" data-mode="light"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-bg text-fg" style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path !== '/') {
        // The scene's bundle names each face as `<name>-<hash>.woff2`; the file is the shell's own, served from its pack.
        const name = /^\/(jetbrains-mono-latin-\d+-normal)-[^/]+\.woff2$/u.exec(path)?.[1];
        const file = name === undefined ? undefined : Bun.file(join(fontPack, `${name}.woff2`));
        if (file !== undefined && (await file.exists()))
          return new Response(file, { headers: { 'content-type': 'font/woff2' } });
        return new Response('missing', { status: 404 });
      }
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  drawn = await chromium.launch({
    executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
    headless: true,
    args: ['--font-render-hinting=none'],
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  await drawn?.close();
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const isTerminalFace = (url: string): boolean => /\.woff2(?:[?#]|$)/u.test(url) && url.includes('jetbrains-mono');

const shapeOf = (page: Page): Promise<Shape> =>
  page.evaluate(() => {
    const scope = window as unknown as {
      __terminal: {
        cols: number;
        rows: number;
        _core: { _renderService: { dimensions: { css: { cell: { width: number; height: number } } } } };
      };
      __controls: string[];
    };
    const { cell } = scope.__terminal._core._renderService.dimensions.css;
    return {
      cols: scope.__terminal.cols,
      rows: scope.__terminal.rows,
      cell: [cell.width, cell.height] as const,
      resizes: scope.__controls,
      text: document.querySelector('.xterm-rows')?.textContent ?? '',
      faces: [...document.fonts]
        .filter(face => face.family.includes('Terminal') && face.status === 'loaded')
        .map(face => face.weight),
    };
  });

/** Opens the scene with the terminal face requests handled by `mode`; hands back the page and the routes it is holding. */
const open = async (mode: 'allow' | 'hold' | 'abort') => {
  const context = await drawn.newContext({ viewport: { width: 900, height: 480 }, serviceWorkers: 'block' });
  const held: Route[] = [];
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(`http://127.0.0.1:${server?.port}/`)) return await route.abort('blockedbyclient');
    if (!isTerminalFace(url) || mode === 'allow') return await route.continue();
    if (mode === 'abort') return await route.abort('blockedbyclient');
    held.push(route);
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server?.port}/`);
  await page.waitForFunction(() => '__shown' in window, undefined, { timeout: 30_000 });
  await page.waitForFunction(() =>
    document.querySelector('.xterm-rows')?.textContent?.includes('Synthetic terminal output'),
  );
  return { context, page, held };
};

const keep = async (page: Page, name: string, shape: Shape): Promise<void> => {
  if (shotsDir === '') return;
  await page.screenshot({ path: join(shotsDir, `${name}.png`) });
  await writeFile(join(shotsDir, `${name}.json`), JSON.stringify(shape, null, 2));
};

describe('a terminal font that arrives late', () => {
  it.concurrent('ends at the cell size and column count of a normal load, and tells the stream', async () => {
    const normal = await open('allow');
    let reference: Shape;
    try {
      await normal.page.waitForFunction(
        () => [...document.fonts].filter(f => f.family.includes('Terminal') && f.status === 'loaded').length === 2,
      );
      await settled(normal.page);
      reference = await shapeOf(normal.page);
      await keep(normal.page, 'normal-load', reference);
    } finally {
      await normal.context.close();
    }

    const late = await open('hold');
    try {
      // The patience runs out with the requests unanswered: the terminal is on screen, drawn on the fallback.
      await late.page.waitForTimeout(PAST_PATIENCE_MS);
      const fallback = await shapeOf(late.page);
      await keep(late.page, 'late-before-release', fallback);
      expect(fallback.text, 'readable while the face is held').toContain('Synthetic terminal output');
      expect(fallback.faces, 'no face yet').toEqual([]);
      expect(late.held.length, 'both face requests are held').toBe(2);
      expect(
        [fallback.cell, fallback.cols],
        'the fallback measures differently, or this box cannot tell the two apart',
      ).not.toEqual([reference.cell, reference.cols]);

      await Promise.all(late.held.map(route => route.continue()));
      await late.page.waitForFunction(
        () => [...document.fonts].filter(f => f.family.includes('Terminal') && f.status === 'loaded').length === 2,
      );
      await settled(late.page);
      const landed = await shapeOf(late.page);
      await keep(late.page, 'late-after-release', landed);

      expect(landed.cell, 'cell size after the face lands').toEqual(reference.cell);
      expect(landed.cols, 'columns after the face lands').toBe(reference.cols);
      expect(landed.rows, 'rows after the face lands').toBe(reference.rows);
      expect(landed.resizes.at(-1), 'the stream is told the new size').toBe(
        JSON.stringify({ type: 'resize', cols: reference.cols, rows: reference.rows }),
      );
    } finally {
      await late.context.close();
    }
  });

  it.concurrent('stays readable when the face request is refused', async () => {
    const refused = await open('abort');
    try {
      const shape = await shapeOf(refused.page);
      await keep(refused.page, 'abort', shape);
      expect(shape.text).toContain('Synthetic terminal output');
      expect(shape.cols).toBeGreaterThan(0);
    } finally {
      await refused.context.close();
    }
  });
});
