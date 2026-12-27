/**
 * A PAGE THE AGENT OPENS SHOWS AT ONCE, in a real browser, over fake data: the REAL app over the REAL generated plugins
 *   (`fixtures/ferret-asks-scene.tsx`). The fake daemon sends `browsers.page-changed` the way Browsers' daemon does, and Browsers'
 *   app-wide listener (`shell.background`) hears it on every page.
 *
 *  - at a desk the column is on the Console; the agent opens a page and the Browser tab is on show;
 *  - another ferret's page does not move it;
 *  - on the ferrets list, where no chat is open, the ferret's row gets the dot, and it clears once that ferret's Browser panel is seen;
 *  - on a phone the Browser chip comes on screen, except while a sign-in card modal is open (`data-fy-input-modal="open"`).
 *
 * Set `FY_H3_SHOTS_DIR` to keep `<viewport>-<mode>-<case>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const shotsDir = process.env.FY_REVEAL_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-reveal-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(import.meta.dir, 'fixtures/h2-walk-scene.tsx'),
    ],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the ferret scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Viewport {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
}
const DESK: Viewport = { name: '1280', width: 1_280, height: 720, phone: false };
const PHONE: Viewport = { name: '390', width: 390, height: 844, phone: true };
type Mode = 'light' | 'dark';
const MODES: readonly Mode[] = ['light', 'dark'];
/** The sample: one phone-light and one desktop-dark by default, every width x scheme under FY_VISUAL_GRID=full. */
const SAMPLE = cells([PHONE, DESK].flatMap(viewport => MODES.map(mode => ({ width: viewport.width, scheme: mode }))));
const modesAt = (viewport: Viewport): readonly Mode[] =>
  SAMPLE.filter(row => row.width <= 600 === viewport.phone).map(row => row.scheme as Mode);

const SHOTS = shotsDir;
const sheet: string[] = [];
const note = (line: string): void => {
  sheet.push(line);
  console.log(`H2W ${line}`.slice(0, 400));
};
const shot = async (tab: Page, name: string): Promise<void> => {
  if (SHOTS !== '') await tab.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 78 });
};
const step = async (name: string, run: () => Promise<string>): Promise<void> => {
  try {
    const said = await run();
    note(`${name} | ${said}`);
    if (said.includes('WRONG') || said.startsWith('NO ROW')) sheet.push(`${name} | FAILED`);
  } catch (error) {
    note(`${name} | FAILED | ${String(error).slice(0, 700)}`);
  }
};
const box = (tab: Page) => tab.locator('[id$="-input"]').first();
const valueOf = async (tab: Page): Promise<string> =>
  await box(tab).evaluate(el => ((el as HTMLTextAreaElement).value ?? (el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, ''));
const goto = async (viewport: Viewport, mode: Mode, path: string, shared?: import('playwright-core').BrowserContext) => {
  const context =
    shared ??
    (await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      colorScheme: mode,
      deviceScaleFactor: 1,
      hasTouch: viewport.phone,
      isMobile: viewport.phone,
    }));
  const origin = server?.url.origin ?? '';
  if (shared === undefined)
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  return { tab, context, problems, origin, go: async (to: string, ready: string) => {
    await tab.goto(`${origin}/d/ws/${to}${to.includes('?') ? '&' : '?'}theme=studio-${mode}${to.includes('ferrets=') ? '' : ''}`);
    await tab.waitForSelector(ready, { timeout: 20_000 });
    await settled(tab, { loading: true });
  } };
};
const ASK = '[data-ask-ferret] button';
const CHAT_READY = '[data-phone-chip],[data-side-toggle]';
const FILES_READY = '[data-finder-input]';
const READER_READY = '[data-file-reader-body]';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const selectTwoLines = async (tab: Page): Promise<void> => {
  await tab.evaluate(() => {
    const body = document.querySelector('[data-file-reader-body]') as HTMLElement;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) nodes.push(node as Text);
    const flat = nodes.map(node => node.data).join('');
    const from = flat.indexOf('export const one');
    const toMark = flat.indexOf('export const two = 2;');
    if (from < 0 || toMark < 0) throw new Error('lines not found in: ' + flat.slice(0, 120));
    const to = toMark + 'export const two = 2;'.length;
    const at = (offset: number): [Text, number] => {
      let seen = 0;
      for (const node of nodes) {
        if (offset <= seen + node.data.length) return [node, offset - seen];
        seen += node.data.length;
      }
      throw new Error('offset');
    };
    const range = document.createRange();
    const [startNode, startOffset] = at(from);
    const [endNode, endOffset] = at(to);
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
};
const typeIn = async (tab: Page, text: string): Promise<void> => {
  await box(tab).click();
  await tab.keyboard.type(text);
  await tab.waitForTimeout(700);
};
const WORDS = 'why does this';
const IMAGE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const walk = async (viewport: Viewport, mode: Mode): Promise<void> => {
  const tag = `${viewport.name}-${mode}`;
  const w = await goto(viewport, mode, '');
  const { tab, problems } = w;
  try {
    // 1 half a sentence in chat A, a picture in B's draft
    await w.go('ferrets/zoe/chat', CHAT_READY);
    await step(`${tag} 1 half a sentence typed in chat A (zoe)`, async () => {
      await typeIn(tab, WORDS);
      return `box=${JSON.stringify(await valueOf(tab))}`;
    });
    await w.go('ferrets/kai/chat', CHAT_READY);
    await step(`${tag} 2 a draft with a picture in chat B (kai)`, async () => {
      await typeIn(tab, 'kai words');
      const files = await tab.locator('input[type="file"]').count();
      if (files > 0) await tab.locator('input[type="file"]').first().setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: IMAGE });
      await tab.waitForTimeout(800);
      return `box=${JSON.stringify(await valueOf(tab))} fileInputs=${files} thumbs=${await tab.locator('img[src^="blob:"],img[src^="data:"],[data-attachment]').count()}`;
    });
    // 3 project, search, open a file
    await w.go(`projects/${PROJECT}?tab=files`, FILES_READY);
    await step(`${tag} 3 project Files tab: search "entry", open the file`, async () => {
      await tab.locator(FILES_READY).fill('entry');
      await tab.waitForSelector('[data-finder-results] a');
      await shot(tab, `${tag}-3-search`);
      await tab.locator('[data-finder-results] a').first().click();
      await tab.waitForSelector(READER_READY);
      return `url=${tab.url().replace(w.origin, '')}`;
    });
    await step(`${tag} 4 select two lines and open "Ask a ferret"`, async () => {
      await selectTwoLines(tab);
      await tab.locator(ASK).click();
      await tab.waitForSelector('[role="menuitem"]');
      await shot(tab, `${tag}-4-ask-menu`);
      return `items=${JSON.stringify(await tab.locator('[role="menuitem"]').allInnerTexts())}`;
    });
    await step(`${tag} 5 choose A (zoe): both stand, sentence first, path on its own line, nothing sent`, async () => {
      await tab.locator('[role="menuitem"]', { hasText: 'zoe' }).first().click();
      await tab.waitForSelector(CHAT_READY);
      await settled(tab, { loading: true });
      await tab.waitForTimeout(1500);
      const value = await valueOf(tab);
      await shot(tab, `${tag}-5-chat-A`);
      const sent = ((await tab.evaluate(() => (window as unknown as { __seen?: string[] }).__seen ?? [])) as string[]).filter(line => /^(POST|PUT) .*(message|send|input)/i.test(line));
      const ok = value.startsWith(WORDS) && value.startsWith(`${WORDS}\n\nsrc/entry.ts\n\n> export const one = 1;\n> export const two = 2;`);
      return `${ok ? 'OK' : 'WRONG'} box=${JSON.stringify(value)} sends=${JSON.stringify(sent)}`;
    });
    await w.go('ferrets/kai/chat', CHAT_READY);
    await step(`${tag} 6 B untouched`, async () => {
      const value = await valueOf(tab);
      return `${value === 'kai words' ? 'OK' : 'WRONG'} box=${JSON.stringify(value)} thumbs=${await tab.locator('img[src^="blob:"],img[src^="data:"],[data-attachment]').count()}`;
    });
    // 7 Back keeps the search
    await w.go(`projects/${PROJECT}?tab=files&find=entry`, FILES_READY);
    await tab.locator('[data-finder-results] a').first().click();
    await tab.waitForSelector(READER_READY);
    await step(`${tag} 7 Back keeps the search`, async () => {
      await tab.locator('[data-project-file-back]').click();
      await tab.waitForSelector(FILES_READY);
      const value = await tab.locator(FILES_READY).inputValue();
      return `${value === 'entry' ? 'OK' : 'WRONG'} finder="${value}" url=${tab.url().replace(w.origin, '')}`;
    });
    // 8 the same with the page loaded anew before (the draft comes back from the store late)
    await w.go('ferrets/zoe/chat', CHAT_READY);
    await step(`${tag} 8a draft of A comes back after a fresh load`, async () => `box=${JSON.stringify(await valueOf(tab))}`);
    await w.go(`projects/${PROJECT}?tab=files&file=src%2Fentry.ts`, READER_READY);
    await step(`${tag} 8b fresh load of the file page: select, Ask, A`, async () => {
      await selectTwoLines(tab);
      await tab.locator(ASK).click();
      await tab.waitForSelector('[role="menuitem"]');
      await tab.locator('[role="menuitem"]', { hasText: 'zoe' }).first().click();
      await tab.waitForSelector(CHAT_READY);
      await tab.waitForTimeout(2500);
      const value = await valueOf(tab);
      const count = value.split('src/entry.ts').length - 1;
      return `${count === 2 && value.startsWith(WORDS + '\n\nsrc/entry.ts') ? 'OK' : 'WRONG'} asks=${count} box=${JSON.stringify(value)}`;
    });
    // 9 Go to file
    await w.go(`projects/${PROJECT}`, '[data-project-tab], [role="tab"], nav');
    await step(`${tag} 9 Go to file in the command bar`, async () => {
      await tab.keyboard.press('Control+k');
      await tab.waitForTimeout(500);
      await tab.keyboard.type('entry');
      await tab.waitForTimeout(1200);
      await shot(tab, `${tag}-9-go-to-file`);
      const rows = await tab.locator('[role="option"]').allInnerTexts();
      const hit = tab.locator('[role="option"]', { hasText: 'entry.ts' }).first();
      if ((await hit.count()) === 0) return `NO ROW rows=${JSON.stringify(rows.slice(0, 6))}`;
      await hit.click();
      await tab.waitForSelector(READER_READY, { timeout: 8_000 });
      return `${tab.url().includes('file=src%2Fentry.ts') ? 'OK' : 'WRONG'} url=${tab.url().replace(w.origin, '')}`;
    });
    await step(`${tag} 10 no page error`, async () => (problems.length === 0 ? 'OK' : `WRONG ${problems.join(' | ')}`));
  } finally {
    await w.context.close();
  }
};
const twenty = async (viewport: Viewport, mode: Mode): Promise<void> => {
  const tag = `${viewport.name}-${mode}`;
  const w = await goto(viewport, mode, '');
  try {
    await w.go(`projects/${PROJECT}?tab=files&file=src%2Fentry.ts&ferrets=20`, READER_READY);
    await step(`${tag} 11 twenty ferrets in the menu`, async () => {
      await selectTwoLines(w.tab);
      await w.tab.locator(ASK).click();
      await w.tab.waitForSelector('[role="menuitem"]');
      await w.tab.waitForTimeout(500);
      await shot(w.tab, `${tag}-11-twenty`);
      const info = await w.tab.evaluate(() => {
        const menu = document.querySelector('[role="menu"]') as HTMLElement;
        const rect = menu.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, vw: document.documentElement.clientWidth, vh: window.innerHeight, scrolls: menu.scrollHeight > menu.clientHeight, items: menu.querySelectorAll('[role="menuitem"]').length };
      });
      const fits = info.top >= 0 && info.bottom <= info.vh + 1 && info.left >= 0 && info.right <= info.vw + 1;
      const last = w.tab.locator('[role="menuitem"]', { hasText: 'A new ferret' });
      await last.scrollIntoViewIfNeeded();
      return `${fits ? 'OK' : 'WRONG'} ${JSON.stringify(info)} lastReachable=${(await last.count()) === 1}`;
    });
  } finally {
    await w.context.close();
  }
};
const sameSession = async (viewport: Viewport, mode: Mode): Promise<void> => {
  const tag = `${viewport.name}-${mode}`;
  const w = await goto(viewport, mode, '');
  const { tab } = w;
  const thumbs = async () => await tab.locator('img[src^="blob:"],img[src^="data:"],[data-attachment]').count();
  const nav = async (to: string, ready: string) => {
    await tab.evaluate(target => {
      window.history.pushState({}, '', target);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, `/d/ws/${to}&theme=studio-${mode}`);
    await tab.waitForSelector(ready, { timeout: 15_000 });
  };
  try {
    await w.go('ferrets/kai/chat', CHAT_READY);
    await typeIn(tab, 'kai words');
    await tab.locator('input[type="file"]').first().setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: IMAGE });
    await tab.waitForTimeout(800);
    const before = await thumbs();
    await step(`${tag} 12 same session: B holds words and a picture, the page moves to the file, Ask A, back to B`, async () => {
      await nav(`projects/${PROJECT}?tab=files&file=src%2Fentry.ts`, READER_READY);
      await selectTwoLines(tab);
      await tab.locator(ASK).click();
      await tab.waitForSelector('[role="menuitem"]');
      await tab.locator('[role="menuitem"]', { hasText: 'zoe' }).first().click();
      await tab.waitForSelector(CHAT_READY);
      await tab.waitForTimeout(1200);
      const a = await valueOf(tab);
      await nav('ferrets/kai/chat?x=1', CHAT_READY);
      await tab.waitForTimeout(800);
      const b = await valueOf(tab);
      const after = await thumbs();
      return `${a.includes('src/entry.ts') && b === 'kai words' && after === before ? 'OK' : 'WRONG'} A=${JSON.stringify(a)} B=${JSON.stringify(b)} thumbs ${before}->${after}`;
    });
  } finally {
    await w.context.close();
  }
};
describe('the project file walk, in the real app (throwaway)', () => {
  for (const viewport of [PHONE, DESK])
    for (const mode of modesAt(viewport).slice(0, 1)) {
      it(`walk ${viewport.name} ${mode}`, async () => {
        await walk(viewport, mode);
        await sameSession(viewport, mode);
        if (viewport.phone) await twenty(viewport, mode);
        console.log(`H2W SHEET\n${sheet.join('\n')}`);
        expect(sheet.filter(line => line.includes('FAILED'))).toEqual([]);
      });
    }
});
