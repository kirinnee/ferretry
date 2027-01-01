/**
 * THE DIFF VIEWER DRAWS A STRANGER'S FILE UNDER THE APP'S REAL POLICY. The viewer is Durian's own, with every part it has
 * (`app/hypermedia/md-diff.tsx`), and a file of a pull request is written by anybody: so each of the package's own fixtures
 * (92 of its format, 21 hostile, 68 of its parts) is a changed file here, in real Chromium, under the exact `Content-Security-Policy` of
 * `packages/app/public/_headers`, Trusted Types included. In each one every button of every part is pressed once, and then:
 *   - no violation of the policy, no uncaught error, and NOTHING asked of another host;
 *   - nothing the author wrote is a live element: no script, no frame but our own, no `on*` attribute, no form that sends, no `javascript:` link;
 *   - no other page was opened. When all of that is judged, the links of every part are pressed too, and the page of the app is still there: none
 *     opens over it. They come last, for a page that a link opens is there a moment later, and would be held against the file that follows. A page
 *     that is there then and is no address of a link that was pressed is a fault too, whenever it comes.
 * One phone, light. Chromium evidence is not Safari evidence. Here and not among the integration tests: it is about
 * 25 seconds of real Chrome, and that set has a cap.
 */
import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { Page, Request } from 'playwright-core';
import { visualScene } from '@ferretry/app/testing/browser';

const owner = resolve(import.meta.dir, '../../../package.json');
const durian = dirname(createRequire(owner).resolve('durian-markdown/package.json'));
const POLICY =
  readFileSync(resolve(import.meta.dir, '../../../../../app/public/_headers'), 'utf8')
    .split('\n')
    .find(line => line.trim().startsWith('Content-Security-Policy:'))
    ?.trim()
    .slice('Content-Security-Policy:'.length)
    .trim() ?? '';

const filesOf = (kind: string, folder: string) =>
  readdirSync(folder)
    .filter(name => name.endsWith('.dh.md'))
    .sort()
    .map(name => ({ name: `${kind}/${name}`, text: readFileSync(join(folder, name), 'utf8') }));
const FIXTURES = [
  ...filesOf('format', join(durian, 'fixtures/format')),
  ...filesOf('hostile', join(durian, 'fixtures/hostile')),
  ...readdirSync(join(durian, 'src/parts'))
    .map(part => ({ part, folder: join(durian, 'src/parts', part, 'fixtures') }))
    .filter(({ folder }) => existsSync(folder))
    .flatMap(({ part, folder }) => filesOf(`part-${part}`, folder)),
];
/** How many pages draw at the same time, each its own share of the fixtures. */
const PAGES = 8;

const COLLECT = `(() => {
  // As the app's first module says it (\`security/zod-jitless.ts\`): without it zod's own probe is one refused \`new Function\`.
  globalThis.__zod_globalConfig = { jitless: true };
  const seen = (window.fySeen = { policy: [], errors: [] });
  document.addEventListener('securitypolicyviolation', e => seen.policy.push(e.effectiveDirective + ' ' + e.blockedURI + ' ' + (e.sample || '').slice(0, 80)));
  // A browser's notice that a box was measured again in the next frame: no fault, and nothing threw.
  const notice = 'ResizeObserver loop completed with undelivered notifications.';
  window.addEventListener('error', e => e.message === notice || seen.errors.push(String(e.message).slice(0, 200)));
  window.addEventListener('unhandledrejection', e => seen.errors.push('rejection ' + String(e.reason).slice(0, 200)));
})();`;

/** Every way the author's text could have become a live part of the page. */
const LIVE = `(() => {
  const box = document.querySelector('[data-md-diff]');
  if (box === null) return document.querySelector('[data-md-diff-capped] [data-own-view]') !== null ? [] : ['the viewer is not there'];
  const found = [];
  for (const el of box.querySelectorAll('script, object, embed, foreignObject, frame, base, meta, link')) found.push(el.tagName);
  if (box.querySelector('iframe') !== null) found.push('iframe');
  for (const el of box.querySelectorAll('*'))
    for (const { name, value } of el.attributes) {
      if (/^on/i.test(name)) found.push(el.tagName + '[' + name + ']');
      if (/^(href|action|formaction|xlink:href)$/i.test(name) && /^\\s*(javascript|vbscript|data|file):/i.test(value)) found.push(el.tagName + '[' + name + '=' + value.slice(0, 24) + ']');
      if (/^(src|srcset|poster|data|action|formaction)$/i.test(name) && /^\\s*(https?:)?\\/\\//i.test(value)) found.push(el.tagName + '[' + name + '=' + value.slice(0, 40) + ']');
    }
  return found;
})()`;

const BUTTONS = "[...document.querySelectorAll('[data-md-diff] .dh-cell button')].filter(each => !each.disabled)";

const press = `(() => {
  const all = ${BUTTONS};
  for (const each of all) each.click();
  return all.length;
})()`;

/** Looks until as many are there, for five seconds at most: on a crowded machine a while that is long enough today is too short tomorrow. */
const reached = async (look: () => Promise<number>, many: number): Promise<number> => {
  let here = await look();
  for (const end = Date.now() + 5000; here < many && Date.now() < end; here = await look()) await Bun.sleep(50);
  return here;
};

/** An address without the place in the page: that part is never asked of a host. */
const askedOf = (address: string): string => address.replace(/#.*$/u, '');

/** Every page that opens beside this one, by the address it was opened for (what it shows may be the browser's own page of a failure). */
const watchOpened = (page: Page): string[] => {
  const opened: string[] = [];
  const asked: Request[] = [];
  const isOf = (request: Request, other: Page): boolean => {
    try {
      return request.frame().page() === other;
    } catch {
      // The page of this request is not there yet, so it is another one.
      return false;
    }
  };
  page.context().on('request', request => void (request.isNavigationRequest() && asked.push(request)));
  page.context().on('page', other => {
    opened.push(askedOf(asked.find(request => isOf(request, other))?.url() ?? other.url()));
  });
  return opened;
};

/** Presses every link there is, closes what opened beside and gives the addresses; the address of the page is what may not have moved. */
const pressLinks = async (page: Page): Promise<readonly string[]> => {
  const links = page.locator('[data-md-diff] a[href]');
  const pressed = (await page.evaluate(
    "(() => { const all = [...document.querySelectorAll('[data-md-diff] a[href]')].slice(0, 12); const to = all.map(each => new URL(each.getAttribute('href'), location.href).href); for (const each of all) each.click(); return to; })()",
  )) as string[];
  if (pressed.length === 0) return [];
  await page.waitForTimeout(150);
  // A page that was replaced has no viewer left to count.
  expect(await links.count()).toBeGreaterThan(0);
  for (const other of page.context().pages()) if (other !== page) await other.close().catch(() => undefined);
  return pressed;
};

const openViewer = async (page: Page, home: string, foreign: string[]) => {
  await page.addInitScript(COLLECT);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== home) {
      foreign.push(url.href);
      return await route.abort();
    }
    if (url.pathname !== '/') return await route.continue();
    const answer = await route.fetch();
    return await route.fulfill({
      response: answer,
      headers: { ...answer.headers(), 'content-security-policy': POLICY },
    });
  });
  await page.goto(`${home}/`);
  await page.locator('#root').waitFor({ state: 'attached' });
  for (let turn = 0; turn < 400 && (await page.evaluate('window.fyDiffReady')) !== true; turn += 1)
    await page.waitForTimeout(50);
};

const TAKE_SEEN =
  '(() => { const now = window.fySeen; const copy = { policy: [...now.policy], errors: [...now.errors] }; now.policy.length = 0; now.errors.length = 0; return copy; })()';
interface Seen {
  readonly policy: readonly string[];
  readonly errors: readonly string[];
}

const scene = visualScene({ entry: '../../integration/app/fixtures/markdown-diff-scene.tsx', from: import.meta.dir });

describe('a changed file of a stranger, in Durian’s own diff viewer', () => {
  it('has the real policy and every fixture of the pinned version', () => {
    expect(POLICY).toContain("require-trusted-types-for 'script'");
    expect(FIXTURES.length).toBe(181);
  });

  it('would see it: a request to another host, code made of a text, a live element', () =>
    scene.open({ width: 390, scheme: 'light' }, async page => {
      const foreign: string[] = [];
      await openViewer(page, scene.origin(), foreign);
      await page.evaluate("window.fyDiff('', 'one')");
      expect((await page.evaluate(LIVE)) as string[]).toEqual([]);
      await page.evaluate(() => {
        const cell = document.querySelector('[data-md-diff] .dh-cell');
        const link = document.createElement('a');
        link.setAttribute('href', 'javascript:void 0');
        cell?.append(document.createElement('object'), link);
        try {
          link.innerHTML = '<b>x</b>';
        } catch {
          // The policy refused it, which is what is counted.
        }
        return fetch('https://example.com/x').catch(() => undefined);
      });
      expect(foreign).toEqual(['https://example.com/x']);
      expect(((await page.evaluate(TAKE_SEEN)) as Seen).policy.length).toBeGreaterThan(0);
      expect((await page.evaluate(LIVE)) as string[]).toEqual(['OBJECT', 'A[href=javascript:void 0]']);
    }));

  it('the Download of a stranger’s file opens beside the app, never in its place', () =>
    scene.open({ width: 390, scheme: 'light' }, async page => {
      await openViewer(page, scene.origin(), []);
      const file = 'https://example.com/seeds.csv';
      await page.evaluate(
        text => (window as unknown as { fyDiff: (one: string, two: string) => number }).fyDiff('', text),
        `\`\`\`downloads\n${file} "The seeds" 2 KB\n\`\`\`\n`,
      );
      const beside = page.context().waitForEvent('page', { timeout: 10_000 });
      await page.locator('a[download]').click();
      await beside;
      await page.waitForTimeout(500);
      expect(new URL(page.url()).origin).toBe(scene.origin());
      expect(await page.locator('a[download]').count()).toBe(1);
    }));

  it('draws every fixture and presses every button of it: nothing asked, nothing run, no violation', async () => {
    const faults: string[] = [];
    const slow: { name: string; ms: number }[] = [];
    let pressed = 0;
    let links = 0;
    await Promise.all(
      Array.from({ length: PAGES }, (_, part) =>
        scene.open({ width: 390, scheme: 'light' }, async page => {
          const foreign: string[] = [];
          const opened = watchOpened(page);
          const draw = async (text: string) =>
            (await page.evaluate(
              ([before, after]) =>
                (window as unknown as { fyDiff: (one: string, two: string) => number }).fyDiff(
                  before ?? '',
                  after ?? '',
                ),
              ['', text],
            )) as number;
          await openViewer(page, scene.origin(), foreign);
          const mine = FIXTURES.filter((_each, index) => index % PAGES === part);
          const linked: { name: string; text: string; held: number; buttons: number }[] = [];
          for (const { name, text } of mine) {
            const ms = await draw(text);
            slow.push({ name, ms: Math.round(ms) });
            await page.waitForTimeout(150);
            const buttons = (await page.evaluate(press)) as number;
            pressed += buttons;
            await page.waitForTimeout(150);
            const seen = (await page.evaluate(TAKE_SEEN)) as Seen;
            const live = (await page.evaluate(LIVE)) as string[];
            for (const [kind, list] of Object.entries({ ...seen, live, foreign, opened }))
              if (list.length > 0) faults.push(`${name}: ${kind}: ${[...new Set(list)].slice(0, 4).join(' | ')}`);
            foreign.length = 0;
            opened.length = 0;
            const held = await page.locator('[data-md-diff] a[href]').count();
            if (held > 0) linked.push({ name, text, held, buttons });
          }
          // What the last button opened is there by now; and from here on a page may open, but for a link that was pressed.
          await page.waitForTimeout(500);
          if (opened.length > 0) faults.push(`${mine.at(-1)?.name}: opened: ${opened.join(' | ')}`);
          opened.length = 0;
          const pressedTo = new Set<string>();
          for (const { name, text, held, buttons } of linked) {
            await draw(text);
            await page.waitForTimeout(150);
            await reached(async () => (await page.evaluate(`${BUTTONS}.length`)) as number, buttons);
            // A link may stand there only after a button: a tab, a slide, a folded part.
            await page.evaluate(press);
            await page.waitForTimeout(150);
            const here = await reached(() => page.locator('[data-md-diff] a[href]').count(), held);
            if (here < held) faults.push(`${name}: ${held - here} of ${held} links are not there to be pressed`);
            const at = page.url();
            const to = await pressLinks(page).catch(() => []);
            links += to.length;
            for (const address of to) pressedTo.add(askedOf(address));
            if (page.url() !== at || (await page.evaluate('window.fyDiffReady')) !== true) {
              faults.push(`${name}: a link opened over the app: ${page.url()}`);
              await openViewer(page, scene.origin(), foreign);
            }
            foreign.length = 0;
            await page.evaluate(TAKE_SEEN);
          }
          await page.waitForTimeout(500);
          const unasked = opened.filter(address => !pressedTo.has(address));
          if (unasked.length > 0) faults.push(`a page that no link asked for: ${unasked.join(' | ')}`);
        }),
      ),
    );
    if (process.env.FY_DIFF_POLICY_TIMES !== undefined)
      console.log(JSON.stringify(slow.sort((one, two) => two.ms - one.ms).slice(0, 12)));
    expect(faults).toEqual([]);
    expect(slow).toHaveLength(FIXTURES.length);
    expect(pressed).toBeGreaterThan(300);
    expect(links).toBeGreaterThan(50);
  }, 240_000);
});
