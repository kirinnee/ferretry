/**
 * ADD MCP SERVER › EVERY FERRET, in a real browser over fixed fake data: the default scope, the "you'll sign in next" line,
 * the This project warning for an address that answers 401, and Settings › MCP servers › Add (no ferret, Every ferret only).
 * Each state must stay inside the screen at a phone's width and a desk's, in light and dark.
 *
 * Set `FY_ADD_MCP_EVERY_SHOTS_DIR` to keep a screenshot of each state.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ADD_MCP_EVERY_SHOTS_DIR ?? '';

const FRAME_STYLES = join(packageRoot, '../../../../../core/ferrets/app/features/header/ferret-actions.css');
const SCENE_CSS = `html, body, #root { min-height: 100%; margin: 0; } #root { padding: 16px 0; }`;

const VIEWPORTS = [
  { name: '390', width: 390, height: 900, phone: true, modes: ['light', 'dark'] },
  { name: '1440', width: 1_440, height: 900, phone: false, modes: ['light'] },
] as const;
/** The default run samples phone-light and the desktop; FY_VISUAL_GRID=full runs every width x mode. */
const SAMPLED = cells(
  VIEWPORTS.flatMap(viewport => viewport.modes.map(mode => ({ viewport, mode, width: viewport.width }))),
);
const VIEWPORTS_RUN = VIEWPORTS.filter(viewport => SAMPLED.some(cell => cell.viewport === viewport));
const modesFor = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.mode);

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-add-mcp-every-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/add-mcp-every-ferret-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the add-mcp-every-ferret scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const frame = await readFile(FRAME_STYLES, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${frame}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const newContext = async (viewport: (typeof VIEWPORTS)[number], mode: 'light' | 'dark'): Promise<BrowserContext> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  return context;
};

const open = async (context: BrowserContext, mode: 'light' | 'dark', scene: string): Promise<Page> => {
  const tab = await context.newPage();
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${mode}&case=${scene}`);
  return tab;
};

const fillUrl = async (tab: Page): Promise<void> => {
  await tab.locator('.fy-segmented__option input[value="url"]').check();
  await tab.getByRole('textbox', { name: 'Name' }).fill('docs');
  await tab.getByRole('textbox', { name: 'URL' }).fill('https://mcp.example.test/mcp');
};

const insideTheScreen = async (tab: Page, selector: string, width: number): Promise<void> => {
  const boxes = tab.locator(selector);
  expect(await boxes.count()).toBeGreaterThan(0);
  for (let at = 0; at < (await boxes.count()); at += 1) {
    const box = await boxes.nth(at).boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  }
};

const shoot = async (tab: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}.png`), fullPage: true });
};

describe('Add MCP server: Every ferret', () => {
  for (const viewport of VIEWPORTS_RUN)
    for (const mode of modesFor(viewport)) {
      it.concurrent(`default scope, a command server, at ${viewport.name}, ${mode}`, async () => {
        const context = await newContext(viewport, mode);
        const tab = await open(context, mode, 'default');
        expect(await tab.locator('[data-choice="machine"] input').isChecked()).toBe(true);
        await tab.getByRole('textbox', { name: 'Name' }).fill('sentry');
        await tab.getByRole('textbox', { name: 'Command' }).fill('npx -y @example/mcp-server');
        await tab.waitForSelector('[data-add-mcp-preview="machine"]');
        await insideTheScreen(
          tab,
          '.fy-choice-card, [data-add-mcp-preview], .fy-action-form__foot button',
          viewport.width,
        );
        await shoot(tab, `${viewport.name}-${mode}-every-default`);
        await context.close();
      }, 60_000);

      it.concurrent(`every field of the form is one even width, at ${viewport.name}, ${mode}`, async () => {
        const context = await newContext(viewport, mode);
        const tab = await open(context, mode, 'default');
        await tab.waitForSelector('[data-add-mcp] .fy-choice-card');
        // The scope cards, the Type options and the text fields all start and end on the same two edges (the owner saw the
        // cards stop short of the inputs, and the Type options as wide as their words).
        const edges = await tab.evaluate(() => {
          const read = (selector: string) =>
            [...document.querySelectorAll(selector)].map(node => {
              const box = node.getBoundingClientRect();
              return { left: Math.round(box.left * 2) / 2, right: Math.round(box.right * 2) / 2 };
            });
          return {
            cards: read('[data-add-mcp] .fy-choice-card'),
            types: read('[data-add-mcp] .fy-segmented'),
            options: read('[data-add-mcp] .fy-segmented__option'),
            inputs: read('[data-add-mcp] input.kt-input'),
          };
        });
        const field = edges.inputs[0];
        if (field === undefined) throw new Error('the form drew no text field');
        expect(edges.cards).toHaveLength(3);
        for (const card of edges.cards) {
          expect(card.left, 'a scope card starts where the fields start').toBeCloseTo(field.left, 0);
          expect(card.right, 'a scope card ends where the fields end').toBeCloseTo(field.right, 0);
        }
        const [type] = edges.types;
        expect(type?.right, 'the Type row ends where the fields end').toBeCloseTo(field.right, 0);
        const [first, second] = edges.options;
        expect(first && second, 'two Type options').toBeTruthy();
        expect((first?.right ?? 0) - (first?.left ?? 0), 'the two Type options are one width').toBeCloseTo(
          (second?.right ?? 0) - (second?.left ?? 0),
          0,
        );
        await shoot(tab, `${viewport.name}-${mode}-even-fields`);
        await context.close();
      }, 60_000);

      it.concurrent(`says you'll sign in next, at ${viewport.name}, ${mode}`, async () => {
        const context = await newContext(viewport, mode);
        const tab = await open(context, mode, 'oauth');
        await fillUrl(tab);
        await tab.waitForSelector('[data-add-mcp-preview="machine"]');
        expect(await tab.locator('[data-add-mcp-preview="machine"]').innerText()).toContain('you’ll sign in next');
        await insideTheScreen(tab, '[data-add-mcp-preview], [data-add-mcp-machine-note]', viewport.width);
        await shoot(tab, `${viewport.name}-${mode}-every-signin`);
        await context.close();
      }, 60_000);

      it.concurrent(`warns on This project when the address answers 401, at ${viewport.name}, ${mode}`, async () => {
        const context = await newContext(viewport, mode);
        const tab = await open(context, mode, 'project');
        await fillUrl(tab);
        await tab.waitForSelector('[data-add-mcp-project-signs-in]');
        await insideTheScreen(tab, '[data-add-mcp-project-signs-in], [data-add-mcp-preview]', viewport.width);
        await shoot(tab, `${viewport.name}-${mode}-project-401`);
        await context.close();
      }, 60_000);

      it.concurrent(`Settings › MCP servers › Add is Every ferret only, at ${viewport.name}, ${mode}`, async () => {
        const context = await newContext(viewport, mode);
        const tab = await open(context, mode, 'settings');
        expect(await tab.locator('[data-choice]').count()).toBe(0);
        await fillUrl(tab);
        await tab.waitForSelector('[data-add-mcp-preview="machine"]');
        await insideTheScreen(tab, '[data-add-mcp-preview], .fy-action-form__foot button', viewport.width);
        await shoot(tab, `${viewport.name}-${mode}-settings-add`);
        await context.close();
      }, 60_000);
    }
});
