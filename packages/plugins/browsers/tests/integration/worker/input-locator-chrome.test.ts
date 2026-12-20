import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { inputLocatorOf } from '../../../daemon/worker/adapters/input-locator.ts';

/**
 * THE INPUT LOCATOR ADAPTER, OVER A REAL PLAYWRIGHT LOCATOR IN A REAL CHROME.
 *
 * `daemon/worker/adapters/input-locator.ts` narrows a Playwright `Locator` to the slice the input calls use
 * (`InputLocator`/`InputHandle`). The real worker runs as a separate process, so the ledger cannot see it there; this
 * file drives the adapter in-process, in the same group as the rest of the browsers integration tests, and asserts
 * what each narrowed call answers about a real page. Synthetic page only; no request leaves the machine.
 */

const PAGE = `<!doctype html><title>Locator</title><body style="margin:0">
<p style="position:absolute;left:10px;top:10px">Verification code</p>
<input id="a" aria-label="First code" style="box-sizing:border-box;position:absolute;left:20px;top:60px;width:160px;height:28px">
<input id="b" aria-label="Second code" style="box-sizing:border-box;position:absolute;left:20px;top:120px;width:160px;height:28px">
<input id="hidden" aria-label="Hidden code" style="display:none">
</body>`;

let browser: Browser;
let page: Page;

describe('the input locator adapter, in a real Chrome', () => {
  beforeAll(async () => {
    const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
    if (!executablePath) throw new Error('this proof needs a real Chromium on PATH');
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--no-proxy-server', '--disable-background-networking'],
    });
    page = await browser.newPage();
    await page.setContent(PAGE);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  it('should count the matches and narrow to the first or the nth of them', async () => {
    const inputs = inputLocatorOf(page.locator('input'));

    expect(await inputs.count()).toBe(3);
    expect(await inputLocatorOf(page.locator('#nope')).count()).toBe(0);

    const first = await inputs.first().elementHandle({ timeout: 2_000 });
    const second = await inputs.nth(1).elementHandle({ timeout: 2_000 });
    expect((await first?.describe())?.node).toMatchObject({ attributes: expect.arrayContaining(['id', 'a']) });
    expect((await second?.describe())?.node).toMatchObject({ attributes: expect.arrayContaining(['id', 'b']) });
    await first?.dispose();
    await second?.dispose();
  });

  it('should read the text and the accessibility tree a read of the page could show, by Playwright in its own world', async () => {
    const body = inputLocatorOf(page.locator('body'));

    expect(await body.innerText?.({ timeout: 2_000 })).toContain('Verification code');
    const tree = (await body.ariaSnapshot?.({ timeout: 2_000 })) ?? '';
    expect(tree).toContain('First code');
    expect(tree).toContain('Second code');
    expect(tree).not.toContain('Hidden code');
  });

  it('should hold the element: its node and target, its box, its frame and whether it is visible', async () => {
    const handle = await inputLocatorOf(page.locator('#b')).elementHandle({ timeout: 2_000 });
    if (handle === null) throw new Error('the locator found no element for #b');

    const held = await handle.describe();
    expect(typeof held.targetId).toBe('string');
    expect(held.node).toMatchObject({ nodeName: 'INPUT' });

    const box = await handle.boundingBox();
    expect(box).toMatchObject({ x: 20, y: 120, width: 160, height: 28 });
    expect(await handle.isVisible()).toBe(true);

    const frame = await handle.ownerFrame();
    expect(frame?.url()).toBe(page.mainFrame().url());
    expect(frame?.parentFrame()).toBeNull();

    await handle.dispose();
  });

  it('should report an element that is in the page but not shown as not visible, and a missing one as the wait Playwright gives it', async () => {
    const hidden = await inputLocatorOf(page.locator('#hidden')).elementHandle({ timeout: 2_000 });
    if (hidden === null) throw new Error('the locator found no element for #hidden');
    expect(await hidden.isVisible()).toBe(false);
    expect(await hidden.boundingBox()).toBeNull();
    await hidden.dispose();

    await expect(inputLocatorOf(page.locator('#absent')).first().elementHandle({ timeout: 100 })).rejects.toThrow(
      /Timeout/,
    );
  });
});
