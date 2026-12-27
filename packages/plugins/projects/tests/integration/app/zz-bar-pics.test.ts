/** THROWAWAY (never in the PR): old beside new pictures of the folder bar, Paint light and dark, 390x844 and 1280x720. */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(600_000);
const NEW_ROOT = import.meta.dir;
const OLD_ROOT = process.env.FY_OLD_ROOT ?? '';
const OUT = process.env.FY_PICS_DIR ?? '/tmp/fy-pics';
const HOME = '/home/sam';
const DEEP = `${HOME}/work/international-client-programmes/northern-region-timetable-service/quarterly-planning-archive/scheduling-engine-rewrite/passenger-information-displays/accessibility-review-2026/final-reports`;
const LOOKS = ['watercolour-light', 'watercolour-dark'] as const;
const SIZES = { '390': { width: 390, height: 844 }, '1280': { width: 1280, height: 720 } } as const;

interface Built { readonly origin: string; stop: () => void; readonly dir: string }
const build = async (root: string): Promise<Built> => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-bar-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', dir, '--entry', 'fixtures/zz-bar-scene.tsx'], { cwd: root, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene build failed in ${root}:\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(html, { headers: { 'content-type': 'text/html' } }) });
  return { origin: server.url.origin, stop: () => server.stop(true), dir };
};

let browser: Browser;
const builds: Record<string, Built> = {};
beforeAll(async () => {
  browser = await sharedChromium();
  builds.new = await build(NEW_ROOT);
  if (OLD_ROOT !== '') builds.old = await build(OLD_ROOT);
  await mkdir(OUT, { recursive: true });
}, 600_000);
afterAll(async () => {
  for (const b of Object.values(builds)) { b.stop(); await rm(b.dir, { force: true, recursive: true }); }
});

const STATES = ['rest', 'typing', 'refused', 'long', 'nf-window', 'project', 'project-window', 'ferret', 'ferret-window', 'clone'] as const;
type State = (typeof STATES)[number];

const toText = async (tab: Page): Promise<void> => {
  const pencil = tab.locator('[data-explorer-bar-switch]');
  if ((await pencil.count()) > 0) await pencil.first().click();
};
const openWindow = async (tab: Page): Promise<void> => {
  await tab.getByRole('button', { name: 'New folder', exact: true }).first().click();
  await tab.waitForSelector('[role="dialog"][aria-label="New folder"], [role="dialog"] [data-explorer-new-folder], [data-explorer-new-folder]', { timeout: 5000 });
  await tab.waitForTimeout(400);
};

const drive = async (tab: Page, origin: string, look: string, state: State): Promise<void> => {
  const q = (extra: string) => `${origin}/?theme=${look}&view=list&${extra}`;
  const ready = async (): Promise<void> => {
    await tab.waitForSelector('[data-scene-ready] > *', { timeout: 15_000 });
    await tab.waitForSelector('[data-explorer-state="ready"]', { timeout: 15_000 });
  };
  const field = () => tab.locator('[data-explorer-path-box] input, [data-explorer-bar] input').first();
  switch (state) {
    case 'rest': await tab.goto(q(`stage=explorer&at=${HOME}/work`)); await ready(); break;
    case 'typing': await tab.goto(q(`stage=explorer&at=${HOME}/work`)); await ready(); await toText(tab); await field().focus(); break;
    case 'refused': await tab.goto(q(`stage=explorer&at=${HOME}/work`)); await ready(); await toText(tab); await field().fill('/etc'); await field().press('Enter'); await tab.waitForSelector('[data-explorer-path-error]'); break;
    case 'long': await tab.goto(q(`stage=explorer&at=${DEEP}`)); await ready(); break;
    case 'nf-window': await tab.goto(q(`stage=explorer&at=${HOME}/work`)); await ready(); await openWindow(tab); await tab.locator('[data-explorer-new-folder] input, [role="dialog"] input').first().fill('timetable'); break;
    case 'project': await tab.goto(q('stage=flow')); await ready(); break;
    case 'project-window': await tab.goto(q('stage=flow')); await ready(); await openWindow(tab); break;
    case 'ferret': await tab.goto(q('stage=where')); await tab.waitForSelector('[data-where-browse]'); await tab.locator('[data-where-browse]').click(); await ready(); break;
    case 'ferret-window': await tab.goto(q('stage=where')); await tab.waitForSelector('[data-where-browse]'); await tab.locator('[data-where-browse]').click(); await ready(); await openWindow(tab); break;
    case 'clone': await tab.goto(q('stage=flow&source=clone')); await ready(); break;
  }
  await tab.waitForTimeout(500);
};

const LOOKS_BIG: readonly [string, string][] = [['390', 'watercolour-light'], ['390', 'watercolour-dark'], ['1280', 'watercolour-light'], ['1280', 'watercolour-dark']];
describe('folder bar looks (new build only)', () => {
  it('big shots, and the measures: 344 with eight long folders, 40 folders on 390, a coarse pointer', async () => {
    await mkdir(join(OUT, 'big'), { recursive: true });
    const measure = async (tab: Page, label: string) => {
      const m = await tab.evaluate(() => {
        const box = document.querySelector('[data-explorer-bar-mode]') as HTMLElement | null;
        const r = box?.getBoundingClientRect();
        const crumbs = [...document.querySelectorAll('[data-explorer-crumb]')] as HTMLElement[];
        const buttons = [...(box?.querySelectorAll('button') ?? [])].map(b => Math.round(b.getBoundingClientRect().height));
        const foot = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? '').startsWith('Use this folder'));
        const f = foot?.getBoundingClientRect();
        return { barH: r === undefined ? null : Math.round(r.height), barW: r === undefined ? null : Math.round(r.width), buttons, crumbTops: [...new Set(crumbs.map(c => Math.round(c.getBoundingClientRect().top)))], sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, footTop: f === undefined ? null : Math.round(f.top), footBottom: f === undefined ? null : Math.round(f.bottom), vh: window.innerHeight };
      });
      console.log('METRIC ' + label + ' ' + JSON.stringify(m));
    };
    for (const [sizeName, look] of LOOKS_BIG) {
      const size = (SIZES as Record<string, { width: number; height: number }>)[sizeName] as { width: number; height: number };
      const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, colorScheme: look.endsWith('dark') ? 'dark' : 'light', hasTouch: sizeName === '390', isMobile: sizeName === '390' });
      const origin = (builds.new as Built).origin;
      await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const tab = await context.newPage();
      for (const state of ['rest', 'typing', 'refused', 'long', 'nf-window', 'ferret'] as const) {
        try {
          await drive(tab, origin, look, state);
          await measure(tab, sizeName + ' ' + look + ' ' + state);
          await tab.screenshot({ path: join(OUT, 'big', sizeName + '-' + look + '-' + state + '.jpg'), type: 'jpeg', quality: 92 });
        } catch (error) { console.log('BIG-SKIP ' + sizeName + ' ' + state + ' ' + (error as Error).message.split('\n')[0]); }
      }
      await context.close();
    }
    // 344 wide, eight long folders
    {
      const context = await browser.newContext({ viewport: { width: 344, height: 700 }, hasTouch: true, isMobile: true });
      const origin = (builds.new as Built).origin;
      await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const tab = await context.newPage();
      await drive(tab, origin, 'watercolour-light', 'long');
      await measure(tab, '344 long');
      await tab.screenshot({ path: join(OUT, 'big', '344-watercolour-light-long.jpg'), type: 'jpeg', quality: 92 });
      // 40 folders on 390 in New ferret
      const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await c2.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const t2 = await c2.newPage();
      await t2.goto(origin + '/?theme=watercolour-light&view=list&stage=where&at=' + HOME + '/many');
      await t2.waitForSelector('[data-where-browse]'); await t2.locator('[data-where-browse]').click();
      await t2.waitForSelector('[data-explorer-state="ready"]'); await t2.waitForTimeout(600);
      await measure(t2, '390 many-in-new-ferret');
      await t2.screenshot({ path: join(OUT, 'big', '390-watercolour-light-many.jpg'), type: 'jpeg', quality: 92 });
      await c2.close(); await context.close();
    }
    // A refused typed path with Next pressed (New project, phone), both looks
    for (const look of ['watercolour-light', 'watercolour-dark']) {
      const origin = (builds.new as Built).origin;
      const c4 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: look.endsWith('dark') ? 'dark' : 'light' });
      await c4.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const t4 = await c4.newPage();
      await t4.goto(origin + '/?theme=' + look + '&view=list&stage=flow');
      await t4.waitForSelector('[data-explorer-state="ready"]'); await t4.waitForTimeout(500);
      await t4.locator('[data-explorer-bar-switch]').first().click();
      await t4.locator('[data-explorer-bar] input').fill('/etc');
      await t4.getByRole('button', { name: 'Next', exact: true }).click();
      await t4.waitForSelector('[data-explorer-path-error]'); await t4.waitForTimeout(500);
      await measure(t4, '390 ' + look + ' refused-after-next');
      await t4.screenshot({ path: join(OUT, 'big', '390-' + look + '-refused-after-next.jpg'), type: 'jpeg', quality: 92 });
      await c4.close();
    }
    // A slow list: tap a folder, the button waits (wait mark after 300 ms), 390, both looks
    for (const look of ['watercolour-light', 'watercolour-dark']) {
      const origin = (builds.new as Built).origin;
      const c5 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: look.endsWith('dark') ? 'dark' : 'light' });
      await c5.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const t5 = await c5.newPage();
      await t5.addInitScript(() => { (globalThis as { __slowList?: Promise<void> }).__slowList = new Promise(() => {}); });
      await t5.goto(origin + '/?theme=' + look + '&view=list&stage=where&at=' + HOME);
      await t5.waitForSelector('[data-where-browse]'); await t5.locator('[data-where-browse]').click();
      await t5.waitForSelector('[data-explorer-state="ready"]');
      // the first read (HOME) is not slow; the tapped folder is
      await t5.locator('[data-explorer-entry="work"]').first().click();
      await t5.waitForTimeout(900);
      await measure(t5, '390 ' + look + ' slow-list');
      await t5.screenshot({ path: join(OUT, 'big', '390-' + look + '-slow-list.jpg'), type: 'jpeg', quality: 92 });
      await c5.close();
    }
    // New folder sheet in New ferret on a low phone window (keyboard open): 390 x 450 and 390 x 844
    for (const h of [450, 844]) {
      const origin = (builds.new as Built).origin;
      const c3 = await browser.newContext({ viewport: { width: 390, height: h }, hasTouch: true, isMobile: true });
      await c3.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
      const t3 = await c3.newPage();
      await t3.goto(origin + '/?theme=watercolour-light&view=list&stage=where&at=' + HOME + '/many');
      await t3.waitForSelector('[data-where-browse]'); await t3.locator('[data-where-browse]').click();
      await t3.waitForSelector('[data-explorer-state="ready"]'); await t3.waitForTimeout(600);
      await t3.getByRole('button', { name: 'New folder', exact: true }).first().click();
      await t3.waitForSelector('[data-explorer-new-folder] input'); await t3.waitForTimeout(600);
      const m = await t3.evaluate(() => {
        const input = document.querySelector('[data-explorer-new-folder] input') as HTMLElement;
        const create = [...document.querySelectorAll('[data-explorer-new-folder] button')].find(b => b.textContent?.trim() === 'Create') as HTMLElement;
        const sheet = input.closest('[role="dialog"], .kt-sheet') as HTMLElement | null;
        const r = (e: Element | null) => (e === null ? null : { top: Math.round(e.getBoundingClientRect().top), bottom: Math.round(e.getBoundingClientRect().bottom) });
        const inBody = sheet === null ? null : sheet.parentElement === document.body || sheet.parentElement?.parentElement === document.body;
        return { vh: window.innerHeight, input: r(input), create: r(create), sheet: r(sheet), sheetInBodyDirectly: inBody, active: document.activeElement === input };
      });
      console.log('METRIC nf-sheet-' + h + ' ' + JSON.stringify(m));
      await t3.screenshot({ path: join(OUT, 'big', '390x' + h + '-watercolour-light-ferret-newfolder.jpg'), type: 'jpeg', quality: 92 });
      await c3.close();
    }
    expect(true).toBe(true);
  });
});

describe('folder bar pictures', () => {
  it('takes every state, old and new, in both looks and sizes, and makes one sheet per size', async () => {
    const files: Record<string, string> = {};
    for (const [sizeName, size] of Object.entries(SIZES)) {
      for (const look of LOOKS) {
        for (const which of Object.keys(builds)) {
          const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, colorScheme: look.endsWith('dark') ? 'dark' : 'light', hasTouch: sizeName === '390', isMobile: sizeName === '390' });
          const origin = (builds[which] as Built).origin;
          await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
          const tab = await context.newPage();
          const errors: string[] = [];
          tab.on('pageerror', e => errors.push(e.message));
          for (const state of STATES) {
            const name = `${sizeName}-${look}-${which}-${state}.png`;
            try {
              await drive(tab, origin, look, state);
              await tab.screenshot({ path: join(OUT, name) });
              files[name] = join(OUT, name);
            } catch (error) {
              console.log(`PIC-SKIP ${name}: ${(error as Error).message.split('\n')[0]}`);
            }
          }
          if (errors.length > 0) console.log(`PAGE-ERRORS ${sizeName} ${look} ${which}: ${errors.slice(0, 3).join(' | ')}`);
          await context.close();
        }
      }
    }
    // One sheet per size: a row per state, columns old|new for light then old|new for dark.
    for (const sizeName of Object.keys(SIZES)) {
      const scale = sizeName === '390' ? 0.5 : 0.42;
      const cell = (look: string, which: string, state: string): string => {
        const f = files[`${sizeName}-${look}-${which}-${state}.png`];
        return f === undefined ? '<div class="miss">not drawn</div>' : `<img src="data:image/png;base64,${Buffer.from(Bun.file(f).size > 0 ? '' : '').toString('base64')}">`;
      };
      void cell;
      const rows: string[] = [];
      for (const state of STATES) {
        const cols: string[] = [];
        for (const look of LOOKS) for (const which of ['old', 'new']) {
          const f = files[`${sizeName}-${look}-${which}-${state}.png`];
          cols.push(f === undefined ? '<td class="miss">not drawn</td>' : `<td><img src="data:image/png;base64,${(await readFile(f)).toString('base64')}"></td>`);
        }
        rows.push(`<tr><th>${state}</th>${cols.join('')}</tr>`);
      }
      const w = Math.round((SIZES as Record<string, { width: number }>)[sizeName]!.width * scale);
      const html = `<!doctype html><body style="margin:0;background:#888;font:12px sans-serif"><table style="border-spacing:6px"><tr><th></th>${LOOKS.flatMap(l => ['old', 'new'].map(c => `<th>${l.replace('watercolour', 'Paint')} ${c}</th>`)).join('')}</tr>${rows.join('')}</table><style>img{width:${w}px;display:block;border:1px solid #444}th{color:#fff;text-align:left;vertical-align:top}.miss{color:#fff}</style></body>`;
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const tab = await context.newPage();
      await tab.setContent(html);
      await tab.waitForTimeout(500);
      await tab.screenshot({ path: join(OUT, `bar-${sizeName}.jpg`), type: 'jpeg', quality: 82, fullPage: true });
      await context.close();
    }
    await writeFile(join(OUT, 'DONE.txt'), Object.keys(files).join('\n'));
    expect(Object.keys(files).length).toBeGreaterThan(0);
  });
});
