/** Scratch pictures of the Files-tab editor. FY_SAVE_APP_SHOTS_DIR keeps `<scene>-<width>-<scheme>.png`. Never merged. */
import { describe, it } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/save-editor-scene.tsx', from: import.meta.dir, shots: 'SAVE_APP' });
const dir = process.env.FY_SAVE_APP_SHOTS_DIR ?? '';
const WIDTHS = [390, 1280] as const;
const SCHEMES = ['light', 'dark'] as const;
const measures: Record<string, unknown> = {};

/** Where the gutter's "1" and the code's first word sit, and how big the code pane and its colours are. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('.kt-fs-code') as HTMLElement;
    const find = (test: (text: string) => boolean): DOMRect | null => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        if (!test(text)) continue;
        const range = document.createRange();
        const at = text.search(/\S/);
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        return range.getBoundingClientRect();
      }
      return null;
    };
    const one = find(
      text => text.trim().startsWith('1') && text.trim().length <= 3 && /^\s*1\s*$/.test(text.split('\n')[0] ?? ''),
    );
    const word = find(text => text.startsWith('import'));
    const box = root.getBoundingClientRect();
    const style = getComputedStyle(root);
    const scroller = document.querySelector('.cm-scroller') as HTMLElement | null;
    const page = document.documentElement;
    return {
      gutterOne: one && { x: one.x, y: one.y },
      firstWord: word && { x: word.x, y: word.y },
      codeBox: { x: box.x, y: box.y, w: box.width, h: box.height },
      bg: style.backgroundColor,
      font: `${style.fontSize}/${style.lineHeight} ${style.fontFamily.slice(0, 30)}`,
      cmBg: scroller ? getComputedStyle(scroller.parentElement as Element).backgroundColor : null,
      pageOverflowX: page.scrollWidth - page.clientWidth,
    };
  });

/** Buttons shorter than 44px, and anything that spills past the right edge of the screen. */
const audit = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"]')) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
      if (box.height < 44) out.push(`h${Math.round(box.height)}x${Math.round(box.width)} ${name}`);
      if (box.right > width + 0.5) out.push(`OVERFLOW right=${Math.round(box.right)} ${name}`);
    }
    return out;
  });

const open = async (page: Page, run: { goto: (p: string) => Promise<void>; origin: string }, query: string): Promise<void> => {
  page.on('pageerror', async error => {
    console.log('PAGEERR', error.message, '\n', (error.stack ?? '').split('\n').slice(0, 6).join('\n'));
    const at = /app\.js:(\d+):(\d+)/u.exec(error.stack ?? '');
    if (at === null) return;
    const lines = (await (await fetch(`${run.origin}/app.js`)).text()).split('\n');
    const line = Number(at[1]);
    let module = '';
    for (let i = line - 1; i >= 0; i -= 1) if (lines[i]?.startsWith('// ')) { module = lines[i] ?? ''; break; }
    const decl: string[] = [];
    lines.forEach((l, i) => { if (/^\s*(?:class|var|let|const|function)\b[^(]*\bElement\b|(?:^|[^.\w$])Element\s*=[^=]/u.test(l) && decl.length < 12) { let m = ''; for (let j = i; j >= 0; j -= 1) if (lines[j]?.startsWith('// ')) { m = lines[j] ?? ''; break; } decl.push(`${i + 1}: ${l.slice(0, 80)} IN ${m}`); } });
    console.log('PAGEERR-DECLS', decl.join('\n'));
    console.log('PAGEERR-SRC', module, '\n', lines.slice(Math.max(0, line - 4), line + 3).map(l => l.slice(0, 160)).join('\n'));
  });
  await run.goto(query);
  await page.waitForSelector('[aria-label^="Open file server.ts"]', { timeout: 10_000 });
  await page.locator('[aria-label^="Open file server.ts"]').first().click();
  await page.waitForSelector('.kt-fs-code');
  await settled(page);
};
const edit = async (page: Page): Promise<void> => {
  await page.locator('[data-fs-edit]').click();
  await page.waitForSelector('.cm-content');
  await page.waitForTimeout(600);
  await settled(page);
};
/** Type one comment line under the imports, the way a person would. */
const typeSomething = async (page: Page): Promise<void> => {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('// TODO: reject bodies above MAX_BODY\n');
  await page.waitForTimeout(300);
  await settled(page);
};

for (const width of WIDTHS)
  for (const scheme of SCHEMES) {
    const cell = { width, scheme } as const;
    const theme = `studio-${scheme}`;
    const tag = `${width}-${scheme}`;
    describe(`save editor ${tag}`, () => {
      it('read-ts and edit-ts', () =>
        scene.open(cell, async (page, run) => {
          await open(page, run, `/?theme=${theme}`);
          measures[`read ${tag}`] = await measure(page);
          await run.shot(page, `read-ts-${tag}`);
          await edit(page);
          await page.locator('.cm-content').click({ position: { x: 60, y: 40 } });
          measures[`edit ${tag}`] = await measure(page);
          measures[`audit-edit ${tag}`] = await audit(page);
          await run.shot(page, `edit-ts-${tag}`);
        }));
      it('unsaved', () =>
        scene.open(cell, async (page, run) => {
          await open(page, run, `/?theme=${theme}`);
          await edit(page);
          await typeSomething(page);
          measures[`audit-unsaved ${tag}`] = await audit(page);
          await run.shot(page, `unsaved-${tag}`);
          // The question before text is thrown away.
          await page.locator('[data-fs-discard]').click();
          await page.waitForSelector('[data-discard-words]');
          await page.waitForTimeout(400);
          measures[`audit-discard ${tag}`] = await audit(page);
          await run.shot(page, `close-question-discard-${tag}`);
        }));
      it('conflict', () =>
        scene.open(cell, async (page, run) => {
          await open(page, run, `/?theme=${theme}&conflict=1`);
          await edit(page);
          await typeSomething(page);
          await page.locator('[data-fs-save]').click();
          await page.waitForSelector('[data-conflict-mine]');
          await page.waitForSelector('.cm-mergeViewEditor');
          await page.waitForTimeout(600);
          await page.waitForTimeout(1200);
          measures[`mutations-2s ${tag}`] = await page.evaluate(
            () =>
              new Promise<number>(resolve => {
                let count = 0;
                const watch = new MutationObserver(list => {
                  count += list.length;
                });
                watch.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
                setTimeout(() => {
                  watch.disconnect();
                  resolve(count);
                }, 2000);
              }),
          );
          console.log('MUT', tag, measures[`mutations-2s ${tag}`]);
          measures[`audit-conflict ${tag}`] = await audit(page);
          await run.shot(page, `conflict-${tag}`);
          await page.locator('[data-conflict-merge]').click();
          await page.waitForSelector('[data-conflict-save-merged]');
          await page.waitForTimeout(600);
          await page.waitForTimeout(1200);
          measures[`audit-merge ${tag}`] = await audit(page);
          await run.shot(page, `conflict-merge-${tag}`);
        }));
      it('close many', () =>
        scene.open(cell, async (page, run) => {
          await run.goto(`/?theme=${theme}&scene=closemany`);
          await page.waitForSelector('[data-close-many="cancel"]');
          await page.waitForTimeout(500);
          await settled(page);
          measures[`audit-closemany ${tag}`] = await audit(page);
          await run.shot(page, `close-question-bulk-${tag}`);
        }));
    });
  }

describe('write measurements', () => {
  it('writes them', () => {
    if (dir === '') return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/measurements.json`, JSON.stringify(measures, null, 2));
  });
});
