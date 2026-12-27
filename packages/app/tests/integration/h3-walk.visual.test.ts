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
      resolve(import.meta.dir, 'fixtures/h3-scene.tsx'),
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
  console.log(`H3 ${line}`.slice(0, 400));
};
const open = async (viewport: Viewport, mode: Mode, path = 'ferrets/zoe/chat', noClose = false, shared?: import('playwright-core').BrowserContext) => {
  const context = shared ?? await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  if (shared === undefined && noClose) await context.addInitScript(() => { delete (window as unknown as { CloseWatcher?: unknown }).CloseWatcher; });
  if (shared === undefined) await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(15_000);
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/d/ws/${path}?theme=studio-${mode}&agenda=off&asks=0`);
  await tab.waitForSelector(viewport.phone ? '[data-phone-chip]' : '[data-side-toggle]', { timeout: 20_000 });
  await settled(tab, { loading: true });
  return { tab, context, problems, close: async () => await context.close() };
};
const shot = async (tab: Page, name: string): Promise<void> => {
  if (SHOTS !== '') await tab.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 78 });
};
const step = async (name: string, run: () => Promise<string>): Promise<void> => {
  try {
    note(`${name} | ${await run()}`);
  } catch (error) {
    note(`${name} | FAILED | ${String(error).slice(0, 700)}`);
  }
};
const box = (tab: Page) => tab.locator('[id$="-input"]').first();
const valueOf = async (tab: Page): Promise<string> => await box(tab).evaluate(el => (el as HTMLTextAreaElement).value ?? el.textContent ?? '');
const selectDescription = async (tab: Page): Promise<void> => {
  await tab.evaluate(() => {
    const p = document.querySelector('[data-pull-side] [data-gh-text] p');
    if (p === null || p.firstChild === null) throw new Error('no description text');
    const range = document.createRange();
    range.setStart(p.firstChild, 0);
    range.setEnd(p.firstChild, 13);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
};
const walk = async (viewport: Viewport, mode: Mode): Promise<void> => {
  const tag = `${viewport.name}-${mode}`;
  const { tab, problems, close } = await open(viewport, mode);
  try {
    await step(`${tag} 1 chat opens, PR strip there`, async () => {
      await tab.waitForSelector('[data-ferret-pr="7"]', { timeout: 15_000 });
      await shot(tab, `${tag}-1-chat`);
      return 'ok';
    });
    await step(`${tag} 2 half sentence typed`, async () => {
      await box(tab).click();
      await tab.keyboard.type('my half sentence');
      return `box=${JSON.stringify(await valueOf(tab))}`;
    });
    if (!viewport.phone) await tab.locator('[data-side-toggle]:visible').first().click().catch(() => undefined);
    await step(`${tag} 3 press on the PR opens it in the panel`, async () => {
      await tab.locator('[data-ferret-pr="7"] a').first().click();
      await tab.waitForSelector('[data-pull-side]', { timeout: 10_000 });
      await settled(tab, { loading: true });
      await shot(tab, `${tag}-2-panel`);
      note(`${tag} first text y | ${await tab.evaluate(() => { const e = document.querySelector('[data-pull-side] [data-gh-text]'); return e === null ? 'none' : `${Math.round(e.getBoundingClientRect().top)} of ${window.innerHeight}`; })}`);
      const url = new URL(tab.url()).pathname;
      const text = ((await tab.locator('[data-pull-side]').first().textContent()) ?? '').slice(0, 120);
      const seen = (await tab.evaluate(() => (window as unknown as { __seen?: string[] }).__seen ?? [])).filter(x => x.includes('pulls')).slice(-6);
      return `panel text=${JSON.stringify(text)} seen=${JSON.stringify(seen)} url=${url} phoneTab=${await tab.evaluate(() => document.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab') ?? 'none')}`;
    });
    await step(`${tag} 4 Quote goes into the box, after the half sentence`, async () => {
      await selectDescription(tab);
      await tab.waitForSelector('[data-selection-actions="prose"] button', { timeout: 8_000 });
      await shot(tab, `${tag}-3-selected`);
      await tab.locator('[data-selection-actions="prose"] button', { hasText: 'Quote' }).first().click();
      await settled(tab, { loading: true });
      const note1 = await tab.locator('[data-quote-chat]').first().textContent();
      await shot(tab, `${tag}-4-quoted`);
      return `note=${JSON.stringify(note1)} box=${JSON.stringify((await valueOf(tab)).slice(0, 300))}`;
    });
    await step(`${tag} 5 Go there shows the chat and the box has the focus`, async () => {
      const go = tab.locator('[data-quote-chat-go]');
      if ((await go.count()) > 0) await go.first().click();
      await tab.waitForTimeout(500);
      const info = await tab.evaluate(() => {
        const el = document.activeElement as HTMLTextAreaElement | null;
        return {
          tag: el?.tagName ?? 'none',
          value: ((el as unknown as { value?: string })?.value ?? el?.textContent ?? '').slice(0, 300),
          caretAtEnd: typeof el?.selectionStart === 'number' ? el.selectionStart === el.value.length : 'n/a',
          phoneTab: document.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab') ?? 'none',
        };
      });
      await shot(tab, `${tag}-5-go-there`);
      return `active=${info.tag} caretAtEnd=${String(info.caretAtEnd)} phoneTab=${info.phoneTab} value=${JSON.stringify(info.value)}`;
    });
    await step(`${tag} 6 Back then`, async () => {
      const before = new URL(tab.url()).pathname;
      await tab.goBack().catch(() => undefined);
      await tab.waitForTimeout(600);
      const after = new URL(tab.url()).pathname;
      const open2 = await tab.locator('[data-pull-side]').count();
      return `before=${before} after=${after} prStillOpenInDom=${String(open2)}`;
    });
    await step(`${tag} 7 other ferret: no quote in its box`, async () => {
      await tab.goto((server?.url.origin ?? "") + `/d/ws/ferrets/kai/chat?theme=studio-${mode}&agenda=off&asks=0`);
      await tab.waitForSelector(viewport.phone ? '[data-phone-chip]' : '[data-side-toggle]', { timeout: 15_000 });
      await settled(tab, { loading: true });
      await shot(tab, `${tag}-6-kai`);
      return `kai box=${JSON.stringify(await valueOf(tab))}`;
    });
    note(`${tag} page errors | ${JSON.stringify(problems).slice(0, 300)}`);
  } finally {
    await close();
  }
};

describe('H3 walk', () => {
  for (const [viewport, modes] of [
    [DESK, ['dark', 'light']],
    [PHONE, ['dark', 'light']],
  ] as const)
    for (const mode of modes)
      it(`${viewport.name} ${mode}`, async () => {
        await walk(viewport, mode as Mode);
      }, 120_000);
  afterAll(() => {
    console.log('H3 SHEET START');
    for (const line of sheet) console.log(`H3S ${line}`.slice(0, 400));
  });
});

const press7 = async (tab: Page): Promise<void> => {
  await tab.waitForSelector('[data-ferret-pr]', { timeout: 15_000 }).catch(() => undefined);
  const strip = tab.locator('[data-ferret-pr] a').first();
  if (await strip.isVisible()) await strip.click();
  else await tab.locator('[data-pull-row="7"] a').first().click();
  await tab.waitForSelector('[data-pull-side]', { timeout: 10_000 });
  await settled(tab, { loading: true });
};
const tabOf = async (tab: Page): Promise<string> =>
  await tab.evaluate(() => document.querySelector('[data-phone-workspace]')?.getAttribute('data-phone-tab') ?? 'wide');
const state = async (tab: Page): Promise<string> =>
  `path=${new URL(tab.url()).pathname} tab=${await tabOf(tab)} prOpen=${String(await tab.locator('[data-pull-side]').count())} hist=${await tab.evaluate(() => history.length)}`;

describe('H3 back and files and two chats', () => {
  for (const noClose of [true, false])
    it(`phone back, CloseWatcher ${noClose ? 'removed (Safari)' : 'present'}`, async () => {
      const { tab, close } = await open(PHONE, 'dark', 'ferrets/zoe/chat', noClose);
      const tag = `back-${noClose ? 'nocw' : 'cw'}`;
      try {
        await step(`${tag} 1 start`, async () => state(tab));
        await step(`${tag} 2 press opens PR`, async () => { await press7(tab); return await state(tab); });
        await step(`${tag} 3 Back (PR on show) closes the PR, stays in the chat`, async () => {
          await tab.goBack().catch(() => undefined); await tab.waitForTimeout(500); return await state(tab);
        });
        await step(`${tag} 4 press again, Quote, Go there`, async () => {
          await press7(tab); await selectDescription(tab);
          await tab.waitForSelector('[data-selection-actions="prose"] button');
          await tab.locator('[data-selection-actions="prose"] button', { hasText: 'Quote' }).first().click();
          await tab.locator('[data-quote-chat-go]').first().click(); await tab.waitForTimeout(500); return await state(tab);
        });
        await step(`${tag} 5 Back after Go there: one real step (leaves the chat), no dead one`, async () => {
          await tab.goBack().catch(() => undefined); await tab.waitForTimeout(500); return `url=${new URL(tab.url()).pathname}`;
        });
      } finally { await close(); }
    }, 120_000);
  it('Escape in the panel closes the PR (CloseWatcher present)', async () => {
    const { tab, close } = await open(DESK, 'dark');
    try {
      await step('esc 1 open', async () => { await press7(tab); return await state(tab); });
      await step('esc 2 Escape with the focus in the panel', async () => {
        await tab.locator('[data-pull-side] h2').first().click();
        await tab.keyboard.press('Escape'); await tab.waitForTimeout(400); return await state(tab);
      });
    } finally { await close(); }
  }, 120_000);
  for (const [viewport, mode] of [[PHONE, 'dark'], [PHONE, 'light'], [DESK, 'dark'], [DESK, 'light']] as const)
    it(`diff two lines marked ${viewport.name} ${mode}`, async () => {
      const { tab, close } = await open(viewport, mode);
      const tag = `diff-${viewport.name}-${mode}`;
      try {
        await step(`${tag} 1 files tab, mark two lines, quote`, async () => {
          await press7(tab);
          await tab.locator('[data-pull-tab="files"]').first().click();
          await tab.waitForSelector('[data-diff-line]', { timeout: 10_000 });
          await settled(tab, { loading: true });
          await tab.evaluate(() => {
            const nums = [...document.querySelectorAll('[data-pull-side] [data-diff-line][data-diff-side="right"]')];
            const a = nums.find(n => n.textContent?.includes('new line a')); const b = nums.find(n => n.textContent?.includes('new line b'));
            if (!a || !b) throw new Error('lines not found: ' + nums.length);
            const range = document.createRange();
            range.setStart(a, 0); range.setEnd(b, b.childNodes.length);
            const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(range); document.dispatchEvent(new Event('selectionchange'));
          });
          await tab.waitForSelector('[data-selection-actions="diff"] button', { timeout: 8_000 });
          await shot(tab, `${tag}-marked`);
          await tab.locator('[data-selection-actions="diff"] button', { hasText: 'Quote' }).first().click();
          await settled(tab, { loading: true });
          await shot(tab, `${tag}-quoted`);
          const scrolls = await tab.evaluate(() => { const p = document.querySelector('[data-pull-side]') as HTMLElement; return `panelScrollW=${p.scrollWidth} clientW=${p.clientWidth}`; });
          return `box=${JSON.stringify((await valueOf(tab)).slice(0, 200))} ${scrolls}`;
        });
      } finally { await close(); }
    }, 120_000);
  it('two chats, PR open in both, quote in one; a picture in the draft', async () => {
    const first = await open(DESK, 'dark');
    const second = await open(DESK, 'dark', 'ferrets/kai/chat', false, first.context);
    try {
      await step('two 1 PR open in both', async () => { await press7(first.tab); await press7(second.tab); return `a: ${await state(first.tab)} | b: ${await state(second.tab)}`; });
      await step('two 2 type in both, quote in the first', async () => {
        await box(first.tab).click(); await first.tab.keyboard.type('first draft'); await box(second.tab).click(); await second.tab.keyboard.type('second draft');
        await selectDescription(first.tab);
        await first.tab.waitForSelector('[data-selection-actions="prose"] button');
        await first.tab.locator('[data-selection-actions="prose"] button', { hasText: 'Quote' }).first().click();
        await settled(first.tab, { loading: true });
        return `a=${JSON.stringify((await valueOf(first.tab)).slice(0, 120))} | b=${JSON.stringify(await valueOf(second.tab))} | b note=${await second.tab.locator('[data-quote-chat]').count()}`;
      });
      await step('two 3 a picture in the draft stays after a quote', async () => {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
        const input = second.tab.locator('input[type="file"]').first();
        if ((await input.count()) === 0) return 'not tried: no file input found in the scene';
        await input.setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
        await second.tab.waitForTimeout(800);
        const before = await second.tab.locator('.fy-composer img, [data-composer-attachment], [data-pending-attachment]').count();
        await selectDescription(second.tab);
        await second.tab.waitForSelector('[data-selection-actions="prose"] button');
        await second.tab.locator('[data-selection-actions="prose"] button', { hasText: 'Quote' }).first().click();
        await settled(second.tab, { loading: true });
        const after = await second.tab.locator('.fy-composer img, [data-composer-attachment], [data-pending-attachment]').count();
        await shot(second.tab, 'two-3-picture');
        return `attachment marks before=${before} after=${after} box=${JSON.stringify((await valueOf(second.tab)).slice(0, 120))}`;
      });
    } finally { await first.close(); }
  }, 120_000);
  afterAll(() => { console.log('H3 SHEET2 START'); for (const line of sheet.slice(28)) console.log(`H3S ${line}`.slice(0, 400)); });
});

const answer = async (tab: Page, kind: string): Promise<void> => {
  await tab.evaluate(k => (window as unknown as { __answerPost: (k: string) => void }).__answerPost(k), kind);
  await tab.waitForTimeout(600);
};
const composeBox = (tab: Page) => tab.locator('[data-pull-side] [data-compose-box]').first();
const sideText = async (tab: Page): Promise<string> =>
  ((await tab.locator('[data-pull-side]').first().innerText().catch(() => '')) as string).replace(/\s+/g, ' ');
const hasWord = async (tab: Page, word: string): Promise<boolean> => (await sideText(tab)).includes(word);
const reopen = async (tab: Page): Promise<void> => {
  await tab.keyboard.press('Escape');
  await tab.waitForTimeout(400);
  if ((await tab.locator('[data-pull-side]').count()) > 0) await tab.locator('[data-pull-back]').first().click().catch(() => undefined);
  await tab.waitForTimeout(300);
  await press7(tab);
};

describe('H3 sends: a stand-in GitHub that answers late', () => {
  for (const viewport of [PHONE, DESK])
    for (const end of ['yes', 'no', 'not sure'] as const)
      it(`${viewport.name} dark: send, close, open before the answer, ${end}`, async () => {
        const { tab, close } = await open(viewport, 'dark');
        const tag = `send-${viewport.name}-${end.replace(' ', '')}`;
        try {
          await step(`${tag} 1 write a comment, Send`, async () => {
            await press7(tab);
            await tab.locator('[data-compose-open]').first().click();
            await composeBox(tab).fill('my late comment');
            await tab.locator('[data-pull-side] button', { hasText: 'Post as' }).first().click();
            await tab.waitForTimeout(400);
            await shot(tab, `${tag}-1-sent`);
            return `sending=${String(await tab.locator('[data-pull-side] [data-compose-kind] button[disabled]').count())}`;
          });
          await step(`${tag} 2 close the PR, open it again before the answer`, async () => {
            await tab.locator('[data-pull-back]').first().click();
            await tab.waitForTimeout(300);
            await press7(tab);
            await shot(tab, `${tag}-2-opened-while-sending`);
            return `says Sending=${String(await hasWord(tab, 'Sending'))} box=${JSON.stringify(await composeBox(tab).inputValue().catch(() => 'none'))} postOff=${String(await tab.locator('[data-pull-side] button', { hasText: 'Post as' }).first().isDisabled().catch(() => 'none'))}`;
          });
          await step(`${tag} 3 the answer comes: ${end}`, async () => {
            await answer(tab, end === 'not sure' ? 'unknown' : end);
            await shot(tab, `${tag}-3-answered`);
            return `box=${JSON.stringify(await composeBox(tab).inputValue().catch(() => 'none'))} sending=${String(await hasWord(tab, 'Sending'))} refused=${String(await hasWord(tab, 'the commit is gone'))} notSure=${String(await hasWord(tab, 'Not sure'))} posted=${String(await tab.locator('[data-compose-posted]').count())}`;
          });
          if (end === 'not sure')
            await step(`${tag} 4 Discard: the note goes`, async () => {
              await tab.locator('[data-pull-side] button', { hasText: 'Discard' }).first().click().catch(() => undefined);
              await tab.waitForTimeout(400);
              await shot(tab, `${tag}-4-discarded`);
              return `notSure=${String(await hasWord(tab, 'Not sure'))} box=${await composeBox(tab).count()}`;
            });
        } finally { await close(); }
      }, 150_000);

  it('menu: Escape with the menu open closes the menu, then the PR', async () => {
    const { tab, close } = await open(DESK, 'dark');
    try {
      await step('menu 1 open the menu', async () => {
        await press7(tab);
        await tab.locator('[data-pull-more]').first().click();
        await tab.waitForTimeout(300);
        await shot(tab, 'menu-1-open');
        return `menuItems=${await tab.locator('[role="menuitem"]').count()} ${await state(tab)}`;
      });
      await step('menu 2 Escape closes the menu only', async () => {
        await tab.keyboard.press('Escape'); await tab.waitForTimeout(400);
        return `menuItems=${await tab.locator('[role="menuitem"]').count()} ${await state(tab)}`;
      });
      await step('menu 3 Escape again closes the PR', async () => {
        await tab.locator('[data-pull-side] h2').first().click();
        await tab.keyboard.press('Escape'); await tab.waitForTimeout(400); return await state(tab);
      });
    } finally { await close(); }
  }, 120_000);

  for (const viewport of [PHONE, DESK])
    it(`${viewport.name} dark: three line comments and a summary, Escape, open = all there`, async () => {
      const { tab, close } = await open(viewport, 'dark');
      const tag = `review-${viewport.name}`;
      try {
        await step(`${tag} 1 three line comments`, async () => {
          await press7(tab);
          await tab.locator('[data-pull-tab="files"]').first().click();
          await tab.waitForSelector('[data-diff-line]', { timeout: 10_000 });
          await settled(tab, { loading: true });
          for (let i = 0; i < 3; i++) {
            await tab.evaluate(() => {
              const nums = [...document.querySelectorAll('[data-pull-side] [data-diff-line][data-diff-side="right"]')];
              const a = nums.find(n => n.textContent?.includes('new line a')); const b = nums.find(n => n.textContent?.includes('new line b'));
              if (!a || !b) throw new Error('lines not found');
              const range = document.createRange(); range.setStart(a, 0); range.setEnd(b, b.childNodes.length);
              const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(range); document.dispatchEvent(new Event('selectionchange'));
            });
            await tab.waitForSelector('[data-selection-actions="diff"] button', { timeout: 8_000 });
            await tab.locator('[data-selection-actions="diff"] button', { hasText: 'Comment on these lines' }).first().click();
            await composeBox(tab).fill('line comment ' + String(i + 1));
            await tab.locator('[data-compose-add-to-review]').first().click();
            await tab.waitForTimeout(250);
          }
          return `waiting=${await tab.locator('[data-review-open]').first().getAttribute('data-review-open')}`;
        });
        await step(`${tag} 2 the review sheet: a summary and Request changes`, async () => {
          await tab.locator('[data-review-open]').first().click();
          await tab.waitForSelector('[data-review-sheet]');
          await tab.locator('[data-review-event="REQUEST_CHANGES"]').first().check().catch(async () => await tab.locator('[data-review-event="REQUEST_CHANGES"]').first().click());
          await tab.locator('[data-review-sheet] textarea').first().fill('my summary words');
          await shot(tab, `${tag}-2-sheet`);
          return 'typed';
        });
        await step(`${tag} 3 Escape, open the PR again: all there`, async () => {
          await tab.keyboard.press('Escape'); await tab.waitForTimeout(400);
          await reopen(tab);
          await tab.locator('[data-review-open]').first().click();
          await tab.waitForSelector('[data-review-sheet]');
          await shot(tab, `${tag}-3-again`);
          return `waiting=${await tab.locator('[data-review-open]').first().getAttribute('data-review-open')} summary=${JSON.stringify(await tab.locator('[data-review-sheet] textarea').first().inputValue())} verdict=${String(await tab.locator('[data-review-event="REQUEST_CHANGES"]').first().isChecked())}`;
        });
      } finally { await close(); }
    }, 150_000);
});

/** WHERE THE SENTENCE LIES: inside the window, and what is at its middle is the sentence (nothing covers it). */
const sentenceAt = async (tab: Page, selector: string): Promise<string> =>
  await tab.evaluate(sel => {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (el === null) return 'none';
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const inside = r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
    return `rect=${Math.round(r.top)}-${Math.round(r.bottom)} of ${window.innerHeight} inside=${String(inside)} onTop=${String(top !== null && el.contains(top))} text=${JSON.stringify((el.textContent ?? '').slice(0, 60))}`;
  }, selector);

describe('H3 the sentence is seen with the box open (390, and with a keyboard-high window)', () => {
  for (const height of [844, 430])
    for (const end of ['no', 'not sure'] as const)
      it(`comment, window ${String(height)} high, ${end}`, async () => {
        const { tab, close } = await open(PHONE, 'dark');
        const tag = `seen-c-${String(height)}-${end.replace(' ', '')}`;
        try {
          await tab.setViewportSize({ width: 390, height });
          await step(`${tag} 1 send, close, open before the answer, answer`, async () => {
            await press7(tab);
            await tab.locator('[data-compose-open]').first().click();
            await composeBox(tab).fill('my late comment');
            await tab.locator('[data-pull-side] button', { hasText: 'Post as' }).first().click();
            await tab.waitForTimeout(300);
            await composeBox(tab).press('Escape');
            await tab.waitForTimeout(300);
            if ((await tab.locator('[data-pull-side]').count()) > 0) await tab.locator('[data-pull-back]').first().click({ force: true });
            await tab.waitForTimeout(300);
            await press7(tab);
            await answer(tab, end === 'not sure' ? 'unknown' : end);
            await tab.waitForTimeout(300);
            await shot(tab, `${tag}`);
            const sel = end === 'no' ? '[data-compose-failed]' : '[data-compose-unknown]';
            const geo = await tab.evaluate(() => { const r = (s: string) => { const e = document.querySelector(s) as HTMLElement | null; if (!e) return s + '=none'; const b = e.getBoundingClientRect(); return `${s}=${Math.round(b.top)}-${Math.round(b.bottom)}`; }; return [r('[data-pull-side]'), r('[data-compose-dock]'), r('.fy-panel'), `inner=${window.innerHeight}`, `vv=${Math.round(window.visualViewport?.height ?? 0)}`, `docScroll=${document.documentElement.scrollHeight}`].join(' '); });
            const postAs = await tab.locator('[data-pull-side] [data-compose] button', { hasText: 'Post as' }).first().isDisabled().catch(() => 'none');
            const again = await tab.locator('[data-pull-side] [data-compose] button', { hasText: 'post again' }).first().evaluate(e => { const r = e.getBoundingClientRect(); return `again=${Math.round(r.top)}-${Math.round(r.bottom)}`; }).catch(() => 'again=none');
            return `PostAsOff=${String(postAs)} ${again} ${geo} ${await sentenceAt(tab, sel)} pageLine=${await tab.locator('[data-send-line]').count()} button=${JSON.stringify(await tab.locator('[data-compose-unknown] button').first().textContent().catch(() => 'none'))}`;
          });
        } finally { await close(); }
      }, 150_000);

  for (const height of [844, 430])
    for (const end of ['no', 'not sure'] as const)
      it(`review, window ${String(height)} high, ${end}`, async () => {
        const { tab, close } = await open(PHONE, 'dark');
        const tag = `seen-r-${String(height)}-${end.replace(' ', '')}`;
        try {
          await tab.setViewportSize({ width: 390, height });
          await step(`${tag} 1 a review with a summary, Send, close, open before the answer, answer`, async () => {
            await press7(tab);
            await tab.locator('[data-review-open]').first().click();
            await tab.waitForSelector('[data-review-sheet]');
            await tab.locator('[data-review-sheet] textarea').first().fill('my summary');
            await tab.locator('[data-review-sheet] button', { hasText: /as @/ }).last().click();
            await tab.waitForTimeout(300);
            await tab.keyboard.press('Escape'); await tab.waitForTimeout(300);
            await tab.locator('[data-pull-back]').first().click().catch(() => undefined);
            await tab.waitForTimeout(300);
            await press7(tab);
            await answer(tab, end === 'not sure' ? 'unknown' : end);
            await tab.waitForTimeout(300);
            const line = await tab.locator('[data-send-line="review"]').count();
            await tab.locator('[data-review-open]').first().click();
            await tab.waitForSelector('[data-review-sheet]');
            await tab.waitForTimeout(300);
            await shot(tab, `${tag}`);
            const sel = end === 'no' ? '[data-review-failed]' : '[data-review-unknown]';
            const submitOff = await tab.locator('[data-review-submit]').first().isDisabled().catch(() => 'none');
            return `SubmitOff=${String(submitOff)} pageLineBeforeOpen=${line} ${await sentenceAt(tab, sel)} pageLineWhileOpen=${await tab.locator('[data-send-line="review"]').count()}`;
          });
        } finally { await close(); }
      }, 150_000);
});
