import { describe, setDefaultTimeout, test } from 'bun:test';
import { startWorld } from './bad-network/world.ts';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { MOCK_CSS, PAGES } from './mock.ts';

setDefaultTimeout(1_200_000);
const SHOTS = process.env.WALK_SHOTS ?? '';
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
describe('rough pictures', () => {
  test('drawn into the real settings page', async () => {
    const world = await startWorld({ seed: 7, talk: true, board: false });
    const browser = await sharedChromium();
    for (const [name, width, height] of [['390', 390, 844], ['1280', 1280, 900]] as const) {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
      const page = await context.newPage();
      const target = await world.pairTarget();
      await page.goto(target.url);
      await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
      await pageSettled(page);
      await page.getByRole('button', { name: 'Connect' }).click();
      const offer = page.locator('[data-first-passkey-offer]');
      await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/runtimes/runtimes`);
      await sleep(6000);
      console.log(`WALK|theme|${await page.evaluate(() => JSON.stringify({ ...document.documentElement.dataset }))}`);
      for (const [key, html] of Object.entries(PAGES)) {
        const where = await page.evaluate(([markup, css]) => {
          const add = [...document.querySelectorAll('button, a')].find(e => (e.textContent ?? '').trim() === 'Add runtime') ?? document.querySelector('[data-mock]');
          let box = add as HTMLElement | null;
          const old = document.querySelector('[data-mock]') as HTMLElement | null;
          if (old === null) {
            while (box !== null && box.parentElement !== null && box.scrollHeight < 300) box = box.parentElement;
          } else box = old;
          if (box === null) return 'nothing';
          box.setAttribute('data-mock', '');
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(css);
          document.adoptedStyleSheets = [...document.adoptedStyleSheets.slice(0, (window as unknown as { was?: number }).was ??= document.adoptedStyleSheets.length), sheet];
          const mk = document.createElement('div');
          mk.className = 'mk';
          const stack: Element[] = [mk];
          for (const [, close, tag, attrs, words] of markup.matchAll(/<(\/)?([a-z0-9]+)((?:\s+[\w-]+="[^"]*")*)\s*>|([^<]+)/gu)) {
            const top = stack[stack.length - 1] as Element;
            if (words !== undefined) { top.append(document.createTextNode(words)); continue; }
            if (close) { stack.pop(); continue; }
            const made = document.createElement(tag as string);
            for (const [, k, v] of (attrs ?? '').matchAll(/([\w-]+)="([^"]*)"/gu)) made.setAttribute(k as string, v as string);
            top.append(made);
            stack.push(made);
          }
          box.replaceChildren(mk);
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node !== null; node = walk.nextNode())
            node.nodeValue = (node.nodeValue ?? '').replaceAll(/ip-\d+-\d+-\d+-\d+/gu, 'studio').replace(/^Runtimes$/u, 'Coding agents').replace(/^Logins$/u, 'Accounts');
          for (const e of document.querySelectorAll('[role=status]')) if (/relay/u.test(e.textContent ?? '')) (e as HTMLElement).style.visibility = 'hidden';
          let up: HTMLElement | null = box;
          while (up !== null) { up.scrollTop = 0; up = up.parentElement; }
          return `${box.tagName} ${box.className}`.slice(0, 200);
        }, [html, MOCK_CSS] as const);
        console.log(`WALK|mock|${name}|${key}|${where}|wide ${await page.evaluate(() => document.documentElement.scrollWidth)}`);
        await sleep(300);
        await page.screenshot({ path: `${SHOTS}/${name}-${key}.jpg`, type: 'jpeg', quality: 80 });
        if (name === '390') { await page.setViewportSize({ width, height: 1500 }); await sleep(300); await page.screenshot({ path: `${SHOTS}/${name}-${key}-long.jpg`, type: 'jpeg', quality: 80 }); await page.setViewportSize({ width, height }); }
      }
      await context.close();
    }
    await world.stop();
  });
});
