/**
 * Two promises of a drawn fy-render block that only a real browser can prove, over the shipped `FyRenderBlock`, the generated sandbox
 * shell and the two real libraries (`support/fy-render-integration-fixture.ts`):
 *
 *   - a Mermaid author's `%%{init}%%` cannot turn HTML labels back on: the diagram compiles, and holds no `foreignObject`;
 *   - a click on a playing Lottie leaves the keyboard in the app: focus never goes into the frame, so Escape still reaches the page.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import type { Browser, Page } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { FY_RENDER_VISUAL_CASES } from './fixtures/fy-render-visual-cases.ts';
import { fyRenderIntegrationFixture } from './support/fy-render-integration-fixture.ts';

setDefaultTimeout(60_000);

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  browser = await sharedChromium();
  const fixture = await fyRenderIntegrationFixture();
  const answer = (body: string, type: string): Response =>
    new Response(body, { headers: { 'content-type': `${type}; charset=utf-8` } });
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/fy-render-sandbox.html')
        return new Response(fixture.shell, {
          headers: {
            // What `public/_headers` sends for this path; the content policy travels in the document itself.
            'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts",
            'content-type': 'text/html; charset=utf-8',
          },
        });
      if (path === '/fy-render-mermaid.js') return answer(fixture.mermaid, 'text/javascript');
      if (path === '/fy-render-lottie.js') return answer(fixture.lottie, 'text/javascript');
      if (path === '/app.js') return answer(fixture.appJs, 'text/javascript');
      if (path === '/app.css') return answer(fixture.appCss, 'text/css');
      if (path === '/')
        return answer(
          '<!doctype html><html lang="en" data-theme="studio-light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
          'text/html',
        );
      return new Response('not here', { status: 404 });
    },
  });
}, 180_000);

afterAll(async () => {
  await server?.stop(true);
});

/** One case of the shared fixtures on its own phone page; the test's own checks, then: no page error, nothing scrolls sideways. */
const drawn = async (
  which: keyof typeof FY_RENDER_VISUAL_CASES,
  check: (page: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${server.url.origin}/?case=${which}&theme=studio-light`);
    await check(page);
    expect(errors).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
  } finally {
    await context.close();
  }
};

it('draws a Mermaid diagram whose author asks for HTML labels without one foreignObject', async () => {
  expect(FY_RENDER_VISUAL_CASES['init-directive'], 'the fixture asks for HTML labels').toContain('htmlLabels');
  await drawn('init-directive', async page => {
    const image = page.locator('img[data-fy-render-diagram="true"]');
    await image.waitFor({ timeout: 40_000 });
    const svg = decodeURIComponent(((await image.getAttribute('src')) ?? '').replace('data:image/svg+xml,', ''));
    expect(svg).toMatch(/^<svg/u);
    expect(svg).not.toContain('foreignObject');
  });
});

it('keeps the keyboard in the app when a playing Lottie is clicked', async () => {
  await drawn('lottie', async page => {
    await page.waitForSelector('[data-fy-render-playing="true"]', { state: 'attached', timeout: 40_000 });
    const frame = page.locator('iframe[data-fy-render-frame="lottie"]');
    await frame.scrollIntoViewIfNeeded();
    const box = await frame.boundingBox();
    if (box === null) throw new Error('the Lottie frame has no box to click');
    expect(box.width * box.height).toBeGreaterThan(0);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
    // The click landed on the block and not beside it.
    expect(
      await page.evaluate(
        ([x, y]) => document.elementFromPoint(x ?? 0, y ?? 0)?.closest('[data-fy-render-type]') !== null,
        [box.x + box.width / 2, box.y + box.height / 2],
      ),
    ).toBe(true);
    await page.evaluate(() => {
      window.addEventListener('keydown', event => document.body.setAttribute('data-key', event.key), { once: true });
    });
    await page.keyboard.press('Escape');
    expect(await page.locator('body').getAttribute('data-key'), 'Escape reaches the app').toBe('Escape');
  });
});
