import { describe, it, setDefaultTimeout } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { CardViewSchema } from '../../../plugins/board/contract/index.ts';
import { settled, visualScene } from '../support/browser/index.ts';
import { ROWS } from './fixtures/task-data.ts';
setDefaultTimeout(200_000);
const DIR = process.env.FY_TASK_SHOTS_DIR ?? '/tmp/none';
mkdirSync(DIR, { recursive: true });
const scene = visualScene({ entry: 'fixtures/task-scene.tsx', from: import.meta.dir, shots: 'TASK' });
const look = (mode: string) => `style=paint&palette=watercolour&mode=${mode}`;
const say = (name: string, value: unknown) => { console.log(name, JSON.stringify(value)); };
const wrong = ROWS.flatMap(row => { const read = CardViewSchema.safeParse(row); return read.success ? [] : [`${row.id}: ${JSON.stringify(read.error.issues)}`]; });
if (wrong.length > 0) throw new Error(`BADROWS ${wrong.slice(0, 6).join(' ## ')}`);
describe('pictures', () => {
  for (const width of [1280, 390] as const)
    for (const mode of ['light', 'dark'] as const)
      it(`${width} ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          const at = `${width}-${mode}`;
          page.setDefaultTimeout(6_000);
          const shot = (name: string, target: any = page) => target.screenshot({ path: `${DIR}/${at}-${name}.jpg`, type: 'jpeg', quality: 72 }).catch((e: unknown) => say(`noshot-${at}-${name}`, String(e).slice(0, 200)));
          const plain = () => page.addStyleTag({ content: '.h-anchor{display:none}' }).catch(() => undefined);
          const step = async (name: string, act: () => Promise<unknown>) => {
            try { await act(); } catch (error) { say(`miss-${at}-${name}`, { error: String(error).slice(0, 300), url: page.url(), text: (await page.locator('body').innerText()).slice(-500), errors: run.errors }); }
            await plain(); await settled(page).catch(() => undefined);
            await shot(name);
          };
          const title = () => page.locator('.fy-board-detail__title').first().waitFor();
          await run.goto(`/d/ws/ferrets/zoe/chat?${look(mode)}`);
          await step('0-chat', () => page.getByText('I start with the poster').waitFor({ timeout: 60_000 }));
          await step('1-reference', async () => { await page.locator('a[data-fy-reference]', { hasText: 'F21' }).first().click(); await title(); await page.waitForTimeout(600); });
          say(`${at}-after-reference`, { url: page.url(), tabs: await page.locator('[data-phone-chip]').allInnerTexts(), mode: await page.locator('.fy-board-detail').first().getAttribute('data-mode').catch(() => null) });
          if (width === 390) await step('2-back', async () => { await page.locator('.fy-board-detail__close').first().click(); await page.getByText('I start with the poster').waitFor(); });
          await run.goto(`/d/ws/ferrets/zoe/chat?${look(mode)}`);
          await page.getByText('I start with the poster').waitFor({ timeout: 30_000 }).catch(() => undefined);
          await step('3-tasks', async () => {
            if (width === 1280 && (await page.locator('[data-side-toggle], [aria-controls*="side"]').count()) > 0 && (await page.locator('[data-ferret-side]').count()) === 0) await page.locator('[data-side-toggle], [aria-controls*="side"]').first().click();
            await page.locator('[data-new-tab], [aria-label^="New tab"], [aria-label^="Open a"]').first().click();
            await page.getByText('Tasks', { exact: true }).last().click();
            await page.locator('[data-task="F23"]').first().waitFor();
          });
          say(`${at}-row`, await page.evaluate(() => [...document.querySelectorAll('[data-task="F23"] .fy-board-card__meta')].map(meta => { const m = meta.getBoundingClientRect(); const pill = meta.querySelector('[data-seg="kind"]')?.getBoundingClientRect(); return { meta: [m.top, m.bottom], pill: pill && [pill.top, pill.bottom] }; })));
          await shot('4-row', page.locator('[data-task="F23"]').first());
          await step('5-from-tasks', async () => { await page.locator('[data-task="F22"] a').first().click(); await title(); await page.waitForTimeout(600); });
          say(`${at}-after-tasks`, { url: page.url(), tabs: await page.locator('[data-phone-chip]').allInnerTexts() });
          await run.goto(`/d/ws/board?scroll=real&view=list&${look(mode)}`);
          await step('6-board', () => page.locator('[data-task="F120"]').first().waitFor({ timeout: 20_000 }));
          const top = () => page.evaluate(() => { let n: any = document.querySelector('[data-task="F120"]'); while (n && !(n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement; return n ? n.scrollTop : -1; });
          await step('7-board-press', async () => { await page.locator('[data-task="F120"]').first().evaluate(n => n.scrollIntoView({ block: 'center' })); await page.waitForTimeout(400); say(`${at}-scroll-before`, await top()); await page.locator('[data-task="F120"] a').first().click(); await title(); await page.waitForTimeout(600); });
          say(`${at}-board-pressed`, { url: page.url() });
          await page.goBack(); await page.waitForTimeout(1200);
          await step('8-board-back', () => page.locator('[data-task="F120"]').first().waitFor());
          say(`${at}-scroll-after`, { top: await top(), url: page.url() });
          for (const [id, tabs] of [['F21', ['task', 'spec', 'plans', 'discovery', 'triage', 'related', 'history', 'fields']], ['F22', ['spec']], ['F24', ['result']]] as const) {
            await run.goto(`/d/ws/task/${id}?${look(mode)}`);
            await step(`page-${id}`, title);
            say(`${at}-${id}-tabs`, { tabs: await page.locator('.fy-board-detail .kt-page-tabs__list .kt-page-tab').allInnerTexts(), open: await page.locator('[data-task-page]').getAttribute('data-task-page').catch(() => null), wide: await page.evaluate(() => document.documentElement.scrollWidth) });
            for (const tab of id === 'F21' ? tabs : []) await step(`page-${id}-${tab}`, async () => {
              const direct = page.locator(`.kt-page-tabs__list [data-task-tab="${tab}"]`);
              if ((await direct.count()) > 0) await direct.click();
              else { await page.locator('[data-page-tabs-more]').click(); await shot(`page-${id}-more`); await page.locator('[role="menuitem"]', { hasText: new RegExp(tab === 'fields' ? 'All fields' : tab, 'i') }).first().click(); }
              await page.locator(`[data-task-page="${tab}"]`).waitFor(); await page.waitForTimeout(300);
              await page.locator('.kt-page-tabs').first().evaluate(n => n.scrollIntoView({ block: 'start' }));
            });
          }
          say(`${at}-errors`, run.errors);
          await run.goto(`/d/ws/task/F22?${look(mode)}`); await title(); await page.locator('[data-kind="ask-origin"]').first().evaluate(n => { const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT); while (walk.nextNode()) { const t = walk.currentNode as Text; t.data = t.data.replace('Zoe', 'Maximiliana-of-the-Garden'); } }); await page.waitForTimeout(300); await shot('long-name'); say(`${at}-long`, await page.locator('[data-kind="ask-origin"] button').first().evaluate(n => { const b = n.getBoundingClientRect(); const c = n.closest('.kt-seg-card')!.getBoundingClientRect(); return { right: b.right, card: c.right, width: b.width }; }));
          const sheets: Record<string, string[]> = width === 1280
            ? { a: ['1-reference', '3-tasks', '5-from-tasks', '7-board-press'], b: ['page-F21', 'page-F22', 'page-F24', 'page-F21-task'], c: ['page-F21-spec', 'page-F21-discovery', 'page-F21-triage', 'page-F21-history'] }
            : { a: ['1-reference', '2-back', '3-tasks', '5-from-tasks', '8-board-back'], b: ['page-F22', 'page-F24', 'page-F21-spec', 'page-F21-more', 'page-F21-task'], c: ['long-name', 'page-F21-triage', 'page-F21-related', 'page-F21-history', 'page-F21-fields'] };
          await page.setViewportSize({ width: width === 1280 ? 1560 : 1500, height: 900 });
          for (const [key, names] of Object.entries(sheets)) {
            const files = names.map(n => `${DIR}/${at}-${n}.jpg`).filter(existsSync);
            await page.goto('about:blank').catch(() => undefined);
            await page.setContent(`<body style="margin:0;display:flex;flex-wrap:wrap;gap:8px;background:#888">${files.map(n => `<img style="width:${width === 1280 ? 772 : 292}px" src="data:image/jpeg;base64,${readFileSync(n).toString('base64')}">`).join('')}</body>`);
            await page.waitForTimeout(500);
            await page.screenshot({ path: `${DIR}/sheet-${at}-${key}.jpg`, type: 'jpeg', quality: 62, fullPage: true });
          }
          if (false) { await run.goto(`/d/ws/task/F21?${look(mode)}`); await title(); await page.waitForTimeout(500); say('dom-card', await page.locator('.kt-seg-card').nth(1).evaluate(n => n.outerHTML.slice(0, 1500))); say('dom-doc', await page.locator('.fy-work-doc__text').evaluate(n => n.outerHTML.slice(0, 1800))); }
        }));
});
