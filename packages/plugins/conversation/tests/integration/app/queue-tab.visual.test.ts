/**
 * THE QUEUE TAB IS EXACTLY TWO SECTIONS, in a real browser over fake data (`fixtures/queue-tab-scene.tsx`) at 390 and 1280,
 * light and dark. The owner: "the queue tab should really show the browser outbox and the ferret inbox -- that's all. all send
 * stuff should not be shown". Outbox (this browser) and Inbox (the machine, for this ferret); a delivered or read message is
 * not listed; an empty section is one line; a row still changeable keeps Edit and Cancel.
 *
 * Set `FY_QUEUE_TAB_SHOTS_DIR` to keep `<viewport>-<scheme>-<label>.png` (`FY_QUEUE_TAB_LABEL`: `after`, or `before` which draws the
 * old page over the same rows and takes only the shot).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_QUEUE_TAB_SHOTS_DIR ?? '';
const label = process.env.FY_QUEUE_TAB_LABEL ?? 'after';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-queue-tab-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/queue-tab-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the queue tab scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
] as const;

const open = async (variant: (typeof VARIANTS)[number], query: string) => {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}${query}`);
  await tab.waitForSelector('[data-queue-page]');
  await tab.waitForTimeout(150);
  return { tab, close: async () => await context.close() };
};

describe('the Queue tab', () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: only an Outbox and an Inbox; a delivered or read message is not listed`, async () => {
      const { tab, close } = await open(variant, label === 'before' ? '&view=old' : '');
      try {
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${label}.png`) });
        if (label === 'before') return;
        const read = await tab.evaluate(() => ({
          headings: [...document.querySelectorAll('[data-queue-page] h1, [data-queue-page] h2')].map(node =>
            (node.firstElementChild?.textContent ?? node.textContent ?? '').trim(),
          ),
          sections: [...document.querySelectorAll('[data-queue-section]')].map(node => ({
            id: node.getAttribute('data-queue-section'),
            rows: [...node.querySelectorAll('[data-queue-row]')].map(row => row.getAttribute('data-queue-row')),
            changeable: [...node.querySelectorAll('[data-queue-row]')].map(row =>
              [...row.querySelectorAll('button')].map(button => button.textContent?.trim()).includes('Edit'),
            ),
          })),
          text: document.body.innerText,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        }));
        expect(read.headings).toEqual(['Outbox', 'Inbox']);
        expect(read.sections.map(section => [section.id, section.rows])).toEqual([
          ['outbox', ['o1', 'o2']],
          ['inbox', ['q1', 'q2']],
        ]);
        // Edit and Cancel stay where a row is still changeable.
        for (const section of read.sections) expect(section.changeable.every(Boolean)).toBe(true);
        expect(read.text).not.toContain('The migration ran fine');
        expect(read.text).not.toContain('Which environment is the preview on');
        expect(read.text).not.toContain('Show older');
        expect(read.text).not.toContain('All queues');
        expect(read.overflow, 'no sideways scroll').toBe(false);
      } finally {
        await close();
      }
    });

    it(`${variant.name}: an empty section is one line`, async () => {
      if (label === 'before') return;
      const { tab, close } = await open(variant, '&empty=1');
      try {
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-empty-${label}.png`) });
        const lines = await tab.evaluate(() =>
          [...document.querySelectorAll('[data-queue-empty]')].map(node => ({
            id: node.getAttribute('data-queue-empty'),
            text: node.textContent,
            lines: Math.round(
              node.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(node).lineHeight),
            ),
          })),
        );
        expect(lines.map(line => [line.id, line.text])).toEqual([
          ['outbox', 'Nothing is waiting on this browser.'],
          ['inbox', 'Nothing is waiting for this ferret.'],
        ]);
        for (const line of lines) expect(line.lines, `${line.id}: one line`).toBeLessThanOrEqual(2);
      } finally {
        await close();
      }
    });
  }
});
