import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_HELD_SHOTS_DIR ?? '';
const scheme = process.env.FY_HELD_SCHEME === 'light' ? 'light' : 'dark';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-settings-forms-'));
  const entry = join(directory, 'entry.tsx');
  await Bun.write(
    entry,
    `await import(${JSON.stringify(resolve(packageRoot, 'fixtures/shells-frame-scene.tsx'))});\n`,
  );
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the forms scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 300_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/**
 * `seed` steers the fake machine from `localStorage` (see `fixtures/sweep/answers-forms.ts`). It is written only where nothing is kept
 * yet, so a reload reads back what a Save wrote instead of the seed.
 */
const open = async (
  width: number,
  height: number,
  plugin: string,
  tab: string,
  seed: Readonly<Record<string, string>> = {},
) => {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
  await context.addInitScript(entries => {
    for (const [key, value] of entries) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }, Object.entries(seed));
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${origin}/d/ws/settings/${plugin}/${tab}?theme=studio-${scheme}`);
  await page.waitForSelector('.fy-settings-page', { timeout: 20_000 });
  await settled(page);
  return { page, problems, close: async () => await context.close() };
};

/** An after-shot of what the page shows now (kept only when `FY_HELD_SHOTS_DIR` is set). */
const shot = async (page: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${name}-${scheme}.png`) });
};

const writes = async (page: Page, prefix: string): Promise<number> =>
  await page.evaluate(
    needle =>
      ((globalThis as { __fyRequests?: string[] }).__fyRequests ?? []).filter(line => line.startsWith(needle)).length,
    prefix,
  );



const open2 = async (width: number) => {
  const context = await browser.newContext({ viewport: { width, height: 1_100 }, colorScheme: scheme });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${origin}/?theme=studio-${scheme}`);
  await page.waitForSelector('[data-testid="shells-settings"]', { timeout: 20_000 });
  await settled(page);
  return { page, problems, close: async () => await context.close() };
};

describe('Settings › Shells: the held add, then the frame', () => {
  for (const width of [390, 1_280])
    it(`held add note, then the list and note after the owner allows it, at ${width}`, async () => {
      const { page, problems, close } = await open2(width);
      try {
        const fields = page.locator('[data-testid="shells-add"] input.kt-input');
        await fields.nth(0).fill('tools-lab');
        await fields.nth(1).fill('git jq ripgrep fd bat eza delta lazygit gh yq btop tmux neovim shellcheck hyperfine tokei');
        await page.getByRole('button', { name: 'Resolve and look', exact: true }).click();
        await page.waitForSelector('[data-testid="shells-preview"]');
        await page.getByRole('button', { name: 'Add it', exact: true }).click();
        await page.waitForSelector('[data-testid="shells-note"]');
        await settled(page);
        console.log(`NOTE-BEFORE ${width}: ${await page.locator('[data-testid="shells-note"]').innerText()}`);
        console.log(`ROWS-BEFORE ${width}: ${JSON.stringify(await page.locator('[data-shell]').evaluateAll(all => all.map(a => a.getAttribute('data-shell'))))}`);
        await shot(page, `${width}-4-held-add-note`);
        await page.evaluate(() => (window as unknown as { __allow: (n: string) => void }).__allow('tools-lab'));
        await page.waitForSelector('[data-shell="tools-lab"]', { timeout: 5_000 });
        await settled(page);
        console.log(`NOTE-AFTER ${width}: ${await page.locator('[data-testid="shells-note"]').innerText()}`);
        console.log(`ROWS-AFTER ${width}: ${JSON.stringify(await page.locator('[data-shell]').evaluateAll(all => all.map(a => a.getAttribute('data-shell'))))}`);
        await shot(page, `${width}-5-after-allow-row`);
        expect(problems).toEqual([]);
      } finally {
        await close();
      }
    });
});
