/** THROWAWAY (never in the PR): the folder finder's foot in the REAL "Choose a folder" window at 1280x720, middle and end of a long list. */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(600_000);
const ROOT = import.meta.dir;
const OUT = process.env.FY_PICS_DIR ?? '/tmp/fy-pics';
const HOME = '/home/sam';

let browser: Browser;
let origin = '';
let stop = (): void => {};
let dir = '';
beforeAll(async () => {
  browser = await sharedChromium();
  dir = await mkdtemp(join(tmpdir(), 'fy-foot-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', dir, '--entry', 'fixtures/zz-bar-scene.tsx'], { cwd: ROOT, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene build failed:\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => (new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(html, { headers: { 'content-type': 'text/html' } })) });
  origin = server.url.origin;
  stop = () => server.stop(true);
  await mkdir(OUT, { recursive: true });
}, 600_000);
afterAll(async () => {
  stop();
  if (dir !== '') await rm(dir, { force: true, recursive: true });
});

describe('the foot in the window', () => {
  it('measures and takes pictures at 1280: new, and the old numbers by taking the host variables off', async () => {
    for (const look of ['watercolour-light', 'watercolour-dark'] as const) {
      for (const mode of ['new', 'old'] as const) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
        await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=${look}&view=card&stage=where&at=${HOME}/many`);
        await tab.waitForSelector('[data-where-browse]');
        await tab.locator('[data-where-browse]').click();
        await tab.waitForSelector('[data-explorer-state="ready"]');
        await tab.waitForTimeout(600);
        if (mode === 'old') {
          await tab.evaluate(() => {
            const host = document.querySelector('[data-where-surface="dialog"]') as HTMLElement;
            host.style.setProperty('--explorer-foot-room', '0px');
            host.style.setProperty('--explorer-foot-bleed', 'var(--pad-panel)');
          });
        }
        const measure = async (at: 'top' | 'middle' | 'end') => {
          await tab.evaluate(
            where => {
              const foot = document.querySelector('[data-explorer-foot]') as HTMLElement;
              let scroller: HTMLElement | null = foot.parentElement;
              while (scroller !== null && getComputedStyle(scroller).overflowY !== 'auto' && getComputedStyle(scroller).overflowY !== 'scroll') scroller = scroller.parentElement;
              const s = scroller as HTMLElement;
              s.scrollTop = where === 'top' ? 0 : where === 'end' ? s.scrollHeight : (s.scrollHeight - s.clientHeight) / 2;
            },
            at,
          );
          await tab.waitForTimeout(250);
          const m = await tab.evaluate(() => {
            const r = (e: Element | null) => (e === null ? null : { left: Math.round(e.getBoundingClientRect().left * 10) / 10, right: Math.round(e.getBoundingClientRect().right * 10) / 10, top: Math.round(e.getBoundingClientRect().top * 10) / 10, bottom: Math.round(e.getBoundingClientRect().bottom * 10) / 10 });
            const foot = document.querySelector('[data-explorer-foot]') as HTMLElement;
            const panel = foot.closest('.fy-dialog__panel') as HTMLElement;
            const entries = [...document.querySelectorAll('[data-explorer-entry]')];
            const last = entries.at(-1) ?? null;
            // The next row under the foot: any entry that overlaps the foot's box, or shows between the foot and the panel's bottom.
            const f = foot.getBoundingClientRect();
            const p = panel.getBoundingClientRect();
            const under = entries.filter(e => { const b = e.getBoundingClientRect(); return b.bottom > f.bottom && b.top < p.bottom && b.right > f.left && b.left < f.right; }).length;
            const over = entries.filter(e => { const b = e.getBoundingClientRect(); return b.bottom > f.top + 0.5 && b.top < f.top && b.right > f.left && b.left < f.right; }).length;
            return { foot: r(foot), panel: r(panel), lastTile: r(last), padPanel: getComputedStyle(foot).paddingLeft, rowsUnderFoot: under, tilesCutByFootTop: over, gapFootToPanelBottom: Math.round((p.bottom - f.bottom) * 10) / 10, sideGapLeft: Math.round((f.left - p.left) * 10) / 10, sideGapRight: Math.round((p.right - f.right) * 10) / 10 };
          });
          console.log('METRIC ' + look + ' ' + mode + ' ' + at + ' ' + JSON.stringify(m));
          await tab.screenshot({ path: join(OUT, `bar-${look}-${mode}-${at}.jpg`), type: 'jpeg', quality: 90 });
        };
        await measure('middle');
        await measure('end');
        await context.close();
      }
    }
  });
});
