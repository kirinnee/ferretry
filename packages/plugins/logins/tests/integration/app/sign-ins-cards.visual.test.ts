/**
 * THE LOGINS LIST, CARD BY CARD, in a real browser over fake data (`fixtures/sign-ins-cards-scene.tsx`): each card keeps
 * v4's on/off switch beside its name and a Remove button under it, on a phone (390) and a desktop (1280), light and dark.
 * Pressing Remove shows the daemon's consequences under the card before anything is removed.
 *
 * Set `FY_LOGIN_CARDS_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_LOGIN_CARDS_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-login-cards-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/sign-ins-cards-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the login cards scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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

const VIEWPORTS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;
/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs every width x theme. */
const SAMPLED = cells(
  VIEWPORTS.flatMap(viewport =>
    THEMES.map(value => ({
      viewport,
      value,
      width: viewport.width,
      scheme: value.endsWith('dark') ? 'dark' : 'light',
    })),
  ),
);
const VIEWPORTS_RUN = VIEWPORTS.filter(viewport => SAMPLED.some(cell => cell.viewport === viewport));
const valuesFor = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.value);

describe('the Logins list: a long login name never runs under the switch', () => {
  for (const viewport of VIEWPORTS_RUN) {
    for (const theme of valuesFor(viewport)) {
      it.concurrent(`keeps the name clear of the switch and Open (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}&long=1`);
          await tab.locator('[data-login-card-wrap]').first().waitFor({ state: 'visible' });
          await settled(tab);
          expect(await tab.locator('[data-login-card-wrap]').count()).toBe(5);
          // The name's text, measured line by line, never meets the card's controls (switch, On and Open).
          const overlaps = await tab.evaluate(() =>
            Array.from(document.querySelectorAll('[data-login-card-wrap]')).flatMap(card => {
              const controls = card.querySelector('[data-login-card-controls]')?.getBoundingClientRect();
              const name = card.querySelector('[data-login-name]');
              if (controls === undefined || name === null) return ['missing'];
              const range = document.createRange();
              range.selectNodeContents(name);
              return Array.from(range.getClientRects())
                .filter(
                  rect =>
                    rect.width > 0 &&
                    rect.left < controls.right &&
                    rect.right > controls.left &&
                    rect.top < controls.bottom &&
                    rect.bottom > controls.top,
                )
                .map(() => card.getAttribute('data-login-card-wrap') ?? '');
            }),
          );
          expect(overlaps).toEqual([]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-long-names.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});

const RENEWAL_VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const RENEWAL_SAMPLED = cells(
  RENEWAL_VIEWPORTS.flatMap(viewport =>
    THEMES.map(value => ({
      viewport,
      value,
      width: viewport.width,
      scheme: value.endsWith('dark') ? 'dark' : 'light',
    })),
  ),
);
const RENEWAL_VIEWPORTS_RUN = RENEWAL_VIEWPORTS.filter(viewport =>
  RENEWAL_SAMPLED.some(cell => cell.viewport === viewport),
);
const renewalThemesFor = (viewport: (typeof RENEWAL_VIEWPORTS)[number]) =>
  RENEWAL_SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.value);

describe('the refresher’s renewal line on a card', () => {
  for (const viewport of RENEWAL_VIEWPORTS_RUN) {
    for (const theme of renewalThemesFor(viewport)) {
      it.concurrent(`shows the next renewal and the last result inside its card, nothing clipped or overflowing (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}&renewal=1`);
          await tab.locator('[data-login-renewal]').first().waitFor({ state: 'visible' });
          const facts = await tab.evaluate(() =>
            Array.from(document.querySelectorAll('[data-login-renewal]')).map(line => {
              const card = (line.closest('[data-login-card-wrap]') as HTMLElement).getBoundingClientRect();
              const box = line.getBoundingClientRect();
              return {
                result: line.getAttribute('data-login-renewal'),
                text: line.textContent ?? '',
                insideCard: box.left >= card.left - 0.5 && box.right <= card.right + 0.5,
                clipped: line.scrollWidth > line.clientWidth + 1 && getComputedStyle(line).overflow !== 'visible',
              };
            }),
          );
          expect(facts.map(fact => fact.result).toSorted()).toEqual(['failed', 'needs_you', 'renewed']);
          expect(facts.find(fact => fact.result === 'needs_you')?.text).toContain('Needs you to sign in again');
          expect(facts.find(fact => fact.result === 'renewed')?.text).toContain('Next renewal in 30 min');
          expect(facts.every(fact => fact.insideCard && !fact.clipped)).toBe(true);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-renewal.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});

describe('L277: a login name reads in the body font and breaks only at a word break', () => {
  for (const viewport of VIEWPORTS_RUN) {
    for (const theme of valuesFor(viewport)) {
      it.concurrent(`names are not monospace and no line breaks inside a word (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}&long=1`);
          await tab.locator('[data-login-card-wrap]').first().waitFor({ state: 'visible' });
          await settled(tab);
          const facts = await tab.evaluate(() => {
            const body = getComputedStyle(document.body).fontFamily;
            return Array.from(document.querySelectorAll('[data-login-card-wrap]')).map(card => {
              const name = card.querySelector('[data-login-name]') as HTMLElement;
              // The text split into the lines it is drawn on (a character's top says which line it sits on).
              const lines: string[] = [];
              let lastTop = Number.NaN;
              const range = document.createRange();
              const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
                const text = node as Text;
                for (let i = 0; i < text.length; i++) {
                  range.setStart(text, i);
                  range.setEnd(text, i + 1);
                  const rect = range.getClientRects()[0];
                  if (rect === undefined) continue;
                  const top = Math.round(rect.top);
                  if (top !== lastTop) lines.push('');
                  lastTop = top;
                  lines[lines.length - 1] = (lines[lines.length - 1] ?? '') + (text.data[i] ?? '');
                }
              }
              // A break is at a word when the line it ends follows a space, a hyphen, an @ or a dot.
              const mid = lines.slice(0, -1).filter(line => !/[\s\-@.]$/u.test(line));
              return {
                id: card.getAttribute('data-login-card-wrap') ?? '',
                family: getComputedStyle(name).fontFamily,
                body,
                lines,
                mid,
              };
            });
          });
          for (const fact of facts) expect(fact.family, fact.id).toBe(fact.body);
          expect(facts.flatMap(fact => fact.mid.map(line => `${fact.id}: ${line}`))).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});

describe('the Logins list: each card has its switch and its Remove', () => {
  for (const viewport of VIEWPORTS_RUN) {
    for (const theme of valuesFor(viewport)) {
      it.concurrent(`shows them, inside the card and clear of the text (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab.locator('[data-login-card-wrap]').first().waitFor({ state: 'visible' });
          await settled(tab);
          const cards = await tab.locator('[data-login-card-wrap]').count();
          expect(cards).toBe(3);
          expect(await tab.locator('[data-login-switch]').count()).toBe(3);
          expect(await tab.locator('[data-login-card-remove]').count()).toBe(3);
          const states = await tab
            .locator('[data-login-switch]')
            .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-login-switch-state')));
          expect(states).toEqual(['on', 'off', 'on']);
          // Switch and Remove sit inside their card, and the page does not scroll sideways.
          const inside = await tab.evaluate(() =>
            Array.from(document.querySelectorAll('[data-login-card-wrap]')).map(card => {
              const box = card.getBoundingClientRect();
              return ['[data-login-switch] button', '[data-login-card-remove]'].every(selector => {
                const part = card.querySelector(selector)?.getBoundingClientRect();
                return part !== undefined && part.left >= box.left && part.right <= box.right + 1;
              });
            }),
          );
          expect(inside).toEqual([true, true, true]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-list.png`) });

          await tab.locator('[data-login-card-remove="claude-personal"]').click();
          await tab.locator('[data-login-remove]').waitFor({ state: 'visible' });
          await settled(tab);
          expect(await tab.locator('[data-login-remove]').textContent()).toContain('saved sign-in stays');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-remove.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});

describe('the Logins list names every login in words, never by its stored id (Q8a)', () => {
  for (const viewport of VIEWPORTS_RUN) {
    for (const theme of valuesFor(viewport)) {
      it.concurrent(`shows plain names and keeps ids off the cards (${viewport.name}, ${theme})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}/?theme=${theme}&names=1`);
          await tab.locator('[data-login-card-wrap]').first().waitFor({ state: 'visible' });
          await settled(tab);
          const cards = await tab.locator('[data-login-card-wrap]').allInnerTexts();
          expect(cards).toHaveLength(3);
          expect(cards[0]).toContain('Claude · Anthropic API key (qa-fake-key)');
          expect(cards[1]).toContain('Claude · signed in on this machine (qaclaude)');
          expect(cards[2]).toContain('Codex · signed in on this machine');
          // No card says a stored id, and a label is part of the name, not a separate tag.
          for (const card of cards)
            for (const slug of ['claude-qa-fake-key', 'claude-code-login', 'codex-login'])
              expect(card).not.toContain(slug);
          expect(await tab.locator('[data-login-label-badge]').count()).toBe(0);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-names-list.png`) });
          await tab.locator('[data-login-row="claude-qa-fake-key"]').click();
          await tab.locator('[data-login-page]').waitFor({ state: 'visible' });
          await settled(tab);
          expect(await tab.locator('[data-login-page] h3').textContent()).toBe(
            'Claude · Anthropic API key (qa-fake-key)',
          );
          expect(await tab.locator('[data-login-id]').textContent()).toBe('id claude-qa-fake-key');
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-names-page.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});
