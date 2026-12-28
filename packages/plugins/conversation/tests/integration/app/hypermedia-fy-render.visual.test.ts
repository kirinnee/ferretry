/**
 * AN `fy-render` BLOCK DRAWS ONLY AT ITS CLOSER, in a real browser on a phone (390, light). The scene
 * (`fixtures/hypermedia-fy-render-scene.tsx`) is the REAL `Transcript` over a fake assistant message that streams in: with an opener
 * and no closer, no frame, block or image is drawn and the text stays code; when the closer arrives the block draws (one frame or
 * one image), with no error line, nothing asked of a host outside the scene's own, no console error and nothing scrolling sideways.
 * The same scene also holds ONE PAGE that asks to draw illustrations (`?page=1`, a topic or agenda tab): the diagram, the chart and the
 * svg are drawn and the scripted html, the https picture, the map and the task pointer stay code, with the same four measures.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';

const packageRoot = import.meta.dir;

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-chat-log { flex: 1 1 0; }
`;

/** Durian's stylesheet, built the way the app's Vite plugin builds it: by the package's own script. */
const durianCss = async (): Promise<string> => {
  const root = dirname(
    createRequire(join(packageRoot, '../../../package.json')).resolve('durian-hypermedia/package.json'),
  );
  const { buildCss } = (await import(join(root, 'scripts/build-css.ts'))) as { buildCss: () => string };
  return buildCss();
};

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-hypermedia-fy-render-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/hypermedia-fy-render-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the fy-render hypermedia scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const [{ css, js }, durian, fixture] = await Promise.all([build(), durianCss(), fyRenderIntegrationFixture()]);
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${durian}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/fy-render-sandbox.html')
        return new Response(fixture.shell, {
          headers: {
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (path === '/fy-render-mermaid.js')
        return new Response(fixture.mermaid, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/fy-render-html.html')
        return new Response(fixture.html, {
          headers: {
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [{ name: 'phone', viewport: { width: 390, height: 1_500 }, deviceScaleFactor: 2 }] as const;

const open = async (
  name: (typeof VIEWPORTS)[number]['name'],
  scheme: 'light' | 'dark',
  page = false,
): Promise<{ tab: Page; close: () => Promise<void>; foreign: string[]; errors: string[] }> => {
  const viewport = VIEWPORTS.find(entry => entry.name === name) ?? VIEWPORTS[0];
  const context = await browser.newContext({
    // A page draws a block only near the screen: its phone is tall enough to hold every block of the page at once.
    viewport: page ? { ...viewport.viewport, height: 2_400 } : viewport.viewport,
    colorScheme: scheme,
    deviceScaleFactor: viewport.deviceScaleFactor,
    hasTouch: name === 'phone',
    isMobile: name === 'phone',
  });
  const origin = server?.url.origin ?? '';
  const foreign: string[] = [];
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (new URL(url).origin === origin || url.startsWith('data:') || url.startsWith('blob:'))
      return await route.continue();
    foreign.push(url);
    return await route.abort();
  });
  const tab = await context.newPage();
  const errors: string[] = [];
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await tab.goto(`${origin}/?theme=studio-${scheme}${page ? '&page=1' : ''}`);
  // A scene that dies while it loads says why in `errors`: the wait names them, it does not just time out.
  await tab.waitForSelector('.dh-doc [data-fy-render-type="svg"] img').catch((error: unknown) => {
    throw new Error(`the scene drew no svg (page=${page}), page errors: ${JSON.stringify(errors)}\n${String(error)}`);
  });
  if (!page) await tab.waitForSelector('iframe[data-fy-render-frame="html"]');
  return { tab, close: async () => await context.close(), foreign, errors };
};

describe('nothing at or after an unclosed opener draws while the message streams (r12 H3 R2)', () => {
  const TICKS = '`'.repeat(3);
  const HTML = [`${TICKS}fy-render`, 'type: html', 'alt: An agenda', '---', '<p>partial</p><script>1</script>'];
  const SVG = [
    `${TICKS}fy-render`,
    'type: svg',
    'alt: A square',
    '---',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
  ];
  const quoted = (lines: readonly string[]): string[] => lines.map(line => `> ${line}`);
  const listed = (lines: readonly string[]): string[] =>
    lines.map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`));
  /** A fence behind a list marker and a TAB (content at column 4): the rest of its lines sit four spaces in. */
  const tabbed = (lead: string, lines: readonly string[]): string[] =>
    lines.map((line, index) => (index === 0 ? `${lead}${line}` : `    ${line}`));
  const VARIANTS: readonly {
    readonly name: string;
    readonly lines: string[];
    readonly closer: string | null;
    readonly eol?: string;
  }[] = [
    { name: 'blockquote, partial html', lines: quoted(HTML), closer: `> ${TICKS}` },
    { name: 'list item, complete svg body', lines: listed(SVG), closer: `  ${TICKS}` },
    // A list marker followed by a TAB, partial html.
    { name: '"-\\t" then partial html', lines: tabbed('-\t', HTML), closer: `    ${TICKS}` },
    { name: 'open block, CRLF', lines: HTML, closer: TICKS, eol: '\r\n' },
  ];

  for (const { name } of VIEWPORTS)
    for (const scheme of ['light'] as const)
      it(`keeps the iframe count at 0 until the closer (${name}, ${scheme})`, async () => {
        const { tab, close, foreign, errors } = await open(name, scheme);
        try {
          const show = async (text: string) => {
            await tab.evaluate(
              text => (window as unknown as { fyStream: (text: string) => void }).fyStream(text),
              text,
            );
            await tab.waitForTimeout(400);
            return await tab.evaluate(() => {
              const doc = document.querySelector('.dh-doc') as HTMLElement;
              return {
                frames: doc.querySelectorAll('iframe').length,
                blocks: doc.querySelectorAll('[data-fy-render-type]').length,
                images: doc.querySelectorAll('[data-fy-render-type] img').length,
                errors: doc.querySelectorAll('.dh-error, [data-dh-missing]').length,
                code: doc.querySelectorAll('.code-block').length,
              };
            });
          };
          const measured: Record<string, unknown> = {};
          for (const variant of VARIANTS) {
            const eol = variant.eol ?? '\n';
            const before = await show(['Here is the plan:', '', ...variant.lines].join(eol));
            measured[variant.name] = before;
            expect({ variant: variant.name, ...before }).toMatchObject({
              variant: variant.name,
              frames: 0,
              blocks: 0,
              images: 0,
              errors: 0,
            });
            expect(before.code).toBeGreaterThan(0);
            if (variant.closer === null) continue;
            // The closer arrives: it is a block now.
            const after = await show(['Here is the plan:', '', ...variant.lines, variant.closer].join(eol));
            expect({ variant: variant.name, blocks: after.blocks, errors: after.errors }).toEqual({
              variant: variant.name,
              blocks: 1,
              errors: 0,
            });
            expect(after.frames + after.images).toBe(1);
          }
          if (process.env.FY_MEASURE !== undefined) console.log(JSON.stringify(measured));
          expect(foreign).toEqual([]);
          expect(errors).toEqual([]);
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
        } finally {
          await close();
        }
        // ONE PAGE that asks to draw: the diagram, the chart and the svg are drawn; the four closed doors stay code.
        const draws = await open(name, scheme, true);
        try {
          await draws.tab.waitForSelector('.dh-doc [data-fy-render-type="svg"] img', { timeout: 30_000 });
          await draws.tab.waitForSelector('.dh-doc [data-fy-render-type="mermaid"] img[src^="data:image/svg+xml"]', {
            timeout: 60_000,
          });
          await draws.tab.waitForSelector('.dh-doc [data-fy-render-type="chart"] canvas', { timeout: 30_000 });
          const seen = await draws.tab.evaluate(() => {
            const doc = document.querySelector('.dh-doc') as HTMLElement;
            return {
              htmlFrames: doc.querySelectorAll('iframe[data-fy-render-frame="html"]').length,
              drawnTypes: [...doc.querySelectorAll('[data-fy-render-type]')]
                .map(box => box.getAttribute('data-fy-render-type'))
                .sort(),
              code: doc.textContent ?? '',
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          expect(seen.drawnTypes).toEqual(['chart', 'mermaid', 'svg']);
          expect(seen.htmlFrames).toBe(0);
          expect(seen.code).toContain('src: https://tracker.invalid/p.png');
          expect(seen.code).toContain('type: map');
          expect(seen.code).toContain('type: task');
          expect(seen.sideways).toBeLessThanOrEqual(0);
          expect(draws.foreign).toEqual([]);
          expect(draws.errors).toEqual([]);
        } finally {
          await draws.close();
        }
      }, 90_000);
});
