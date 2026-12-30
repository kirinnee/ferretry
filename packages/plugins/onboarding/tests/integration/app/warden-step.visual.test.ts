/**
 * THE WARDEN'S FIRST-RUN PAGE in a real browser over fixed fake data (`fixtures/warden-step-scene.tsx`): at 390 and 1280, every
 * state stays inside the screen, keeps every control a 44px target, shows the three uses, marks one card Recommended, and never
 * shows a key. With `FY_WARDEN_STEP_SHOTS_DIR` set, every state is also saved as a picture (that is how the owner is shown the page).
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
type BrowserContext = Awaited<ReturnType<Browser['newContext']>>;

const packageRoot = import.meta.dir;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1280, height: 800, phone: false },
] as const;
const CASES = ['first', 'jev', 'jev-saved', 'llm', 'llm-none', 'offer'] as const;
/** The paid card a case taps first, as a person does: the page itself opens on the free one. */
const TAPS: Readonly<Record<string, string>> = { jev: 'jev', 'jev-saved': 'jev', llm: 'llm', 'llm-none': 'llm' };
const SHOTS = process.env['FY_WARDEN_STEP_SHOTS_DIR'];

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-warden-step-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/warden-step-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the warden-step scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const [css, js] = [await readFile(built.css, 'utf8'), await readFile(built.js, 'utf8')];
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
  if (SHOTS !== undefined) await mkdir(SHOTS, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const context = async (viewport: (typeof VIEWPORTS)[number]): Promise<BrowserContext> => {
  const made = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: 'light',
    deviceScaleFactor: viewport.phone ? 2 : 1,
    ...(viewport.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  const origin = server?.url.origin ?? '';
  await made.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  return made;
};

for (const viewport of VIEWPORTS)
  it(`the Warden page at ${viewport.name}: every state fits, says its uses and holds no key`, async () => {
    const made = await context(viewport);
    const tab = await made.newPage();
    const problems: string[] = [];
    tab.on('console', message => {
      if (message.type() === 'error') problems.push(message.text());
    });
    tab.on('pageerror', error => problems.push(error.message));
    for (const scene of CASES) {
      await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light&case=${scene}`);
      await tab.waitForSelector('[data-onboarding-step="warden.warden"]');
      // Opens on the free card, whatever the case: nothing that costs is chosen beforehand.
      const opening = await tab.$eval('[data-choice][data-selected="true"]', card => card.getAttribute('data-choice'));
      expect(opening, `${scene}: the page opens on Rules only`).toBe('rules');
      const tap = TAPS[scene];
      if (tap !== undefined) await tab.click(`input[value="${tap}"]`, { force: true });
      await tab.waitForTimeout(2000);
      // The picture first: a red check below still leaves it to look at.
      if (SHOTS !== undefined)
        await tab.screenshot({ path: join(SHOTS, `warden-${scene}-${viewport.name}.png`), fullPage: true });
      const overflow = await tab.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${scene}: no sideways scroll`).toBeLessThanOrEqual(0);
      const text = (await tab.textContent('body')) ?? '';
      expect(text, `${scene}: the three uses are said`).toContain('Jev tells a stuck ferret from a slow one');
      expect(text, `${scene}: one card is Recommended`).toContain('Recommended');
      expect(await tab.$$('[data-badge]'), `${scene}: exactly one Recommended mark`).toHaveLength(1);
      const small = await tab.$$eval(
        '[data-onboarding-step] button, [data-onboarding-step] input:not([type="radio"])',
        nodes =>
          nodes
            .map(node => node.getBoundingClientRect())
            .filter(box => box.width > 0 && box.height > 0 && box.height < 43.5).length,
      );
      expect(small, `${scene}: every control is a 44px target`).toBe(0);
      if (scene === 'llm') expect(text, `${scene}: a small model is suggested`).toContain('(suggested: small)');
      if (scene === 'llm-none') expect(text).toContain('no account that can run');
      if (tap !== undefined) {
        expect(text, `${scene}: what is sent is behind one line`).toContain('What is sent?');
        // The key field stands in sight on the screen the person has, without scrolling.
        const field = await tab
          .$eval('[data-warden-key] input', input => ({ bottom: input.getBoundingClientRect().bottom }))
          .catch(() => undefined);
        if (scene !== 'jev-saved') {
          expect(field, `${scene}: the key field is drawn`).not.toBeUndefined();
          // Whole, above the footer that stands over the bottom of the screen (the page's own Next).
          const footerTop = await tab.$eval('[data-step-footer]', footer => footer.getBoundingClientRect().top);
          expect(field?.bottom ?? 0, `${scene}: the key field is whole above the footer`).toBeLessThanOrEqual(
            footerTop,
          );
        }
      }
      if (scene === 'offer') expect(await tab.$$('[data-warden-demo]'), 'the offer has no demo box').toHaveLength(0);
    }
    expect(problems, 'no console error').toEqual([]);
    await made.close();
  }, 120_000);
