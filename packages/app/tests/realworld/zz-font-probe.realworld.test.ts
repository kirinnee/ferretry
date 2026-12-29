/** THROWAWAY probe (not for a round): the computed font of a table cell, its header and the controls of a terminal part, and one press on each, in the real app on a real daemon, in the chat and on an agenda item. */
import { setDefaultTimeout, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld } from './bad-network/world.ts';
import { TALK_FERRET } from './bad-network/talk.ts';

setDefaultTimeout(600_000);
const F = '`'.repeat(3);
const TABLE = `## The week in numbers\n\n| Day | Builds | Passed | Failed | Median seconds | Slowest file | Machine | Notes |\n|---|--:|--:|--:|--:|---|---|---|\n| Monday | 41 | 39 | 2 | 212 | conversation-parts.test.ts | test-2 | two timeouts under load |\n| Tuesday | 38 | 38 | 0 | 198 | chat-history.visual.test.ts | test-3 | clean |\n\nThe table scrolls sideways on a phone.`;
const TERMINAL = `## Terminal\n\nA made-up session.\n\n${F}terminal\n$ scaffold create acme/hello ./hello-app\n? Project name? hello-app\n? License? MIT\n$ cd hello-app\n$ scaffold build\n✔ Built hello-app\n${F}`;
const CODE = `## Code\n\n${F}ts\nexport const expired = (savedAt: number, now: number): boolean =>\n  now - savedAt > EIGHT_HOURS_IN_MILLISECONDS;\n${F}`;
const EDITOR =
  "## Editor\n\nA small IDE: the file tree on the left and one file pane. Files come from a repo at the page's pin, or are made up right here with `@file`. Each `@step` is an edit: `+` adds a line, `-` removes one, a space keeps one; `@@ <file>` picks the file.\n\n```editor\n@file src/index.ts (open)\nimport { greet } from './greet';\n\nconsole.log(greet('hello-app'));\n@file src/greet.ts\nexport function greet(name: string) {\n  return 'Hi ' + name;\n}\n@step Greet with an exclamation mark\n@@ src/greet.ts\n export function greet(name: string) {\n-  return 'Hi ' + name;\n+  return 'Hi ' + name + '!';\n }\n@step Pass the license too\n@@ src/index.ts\n-console.log(greet('hello-app'));\n+console.log(greet('hello-app'), 'MIT');\n```\n";
const TIER =
  '## Tier list\n\nA tier list ranks items in rows, best first. Write one line per tier: its name, a colon, then its items with commas between them. A short note goes in brackets after an item; the page shows it when a reader taps or hovers the item. An LLM reads the same lines.\n\n```tierlist title="Databases for a small team"\nS: Postgres (does almost everything), SQLite (no server to run)\nA: MySQL, "Redis, as a cache" (fast, but memory is dear)\nB: MongoDB, DynamoDB\nC: Cassandra (great at scale, hard to run small)\nD: A spreadsheet\n```\n';
const SOURCES = `## Sources\n\nThe garden page is read by everybody [@smith2020] and the week is long [@lee2021].\n\n${F}references title="Sources"\n- id: smith2020\n  title: "A paper about gardens: one"\n  author: Smith, J.\n  year: 2020\n  url: https://example.com/a\n- id: lee2021\n  title: "Weeks"\n  author: Lee, K.\n  year: 2021\n  url: https://example.com/b\n${F}`;
const ALL = `${TABLE}\n\n${TERMINAL}\n\n${CODE}\n\n${EDITOR}\n\n${TIER}\n\n${SOURCES}`;
const say = (value: unknown): void => console.log(`PROBE ${process.env.WHO} ${JSON.stringify(value)}`);

const read = (page: Page): Promise<unknown> =>
  page.evaluate(() => {
    const short = (el: Element | null): unknown => {
      if (el === null) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        h: Math.round(r.height * 10) / 10,
        w: Math.round(r.width),
        fam: s.fontFamily.slice(0, 12),
        wt: s.fontWeight,
        fs: s.fontSize,
      };
    };
    const button = (label: RegExp): Element | null =>
      [...document.querySelectorAll('.dh-doc button')].find(b => label.test((b.textContent ?? '').trim())) ?? null;
    const ctx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
    const rgb = (value: string, over?: string): [number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = over ?? '#fff';
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
    };
    const lum = (c: [number, number, number]): number => {
      const f = (v: number): number => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const ratio = (a: [number, number, number], b: [number, number, number]): number => {
      const x = lum(a);
      const y = lum(b);
      return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100;
    };
    const surface = getComputedStyle(document.body).backgroundColor;
    const tiers = [...document.querySelectorAll('.dh-doc .tl-label')].map(el => {
      const s = getComputedStyle(el);
      const bg = rgb(s.backgroundColor, surface);
      const fg = rgb(s.color, s.backgroundColor);
      return {
        t: (el.textContent ?? '').trim().slice(0, 2),
        bg: bg.join(','),
        fg: fg.join(','),
        contrast: ratio(fg, bg),
      };
    });
    const tr = document.querySelector('.dh-doc tbody tr');
    return {
      cell: short(document.querySelector('.dh-doc td')),
      head: short(document.querySelector('.dh-doc th')),
      back: short(button(/Back/)),
      play: short(button(/Play/)),
      next: short(button(/Next/)),
      speed: short(button(/^1.$/)),
      copy: short(document.querySelector('.fy-code-copy')),
      pills: [...document.querySelectorAll('.dh-doc .dh-pill > button, .dh-doc .seg button')].map(b => short(b)),
      sliders: [...document.querySelectorAll('.dh-doc input[type=range]')].map(i => short(i)),
      tiers,
      cells:
        tr === null
          ? []
          : [...tr.children].map(
              td =>
                `${(td.textContent ?? '').slice(0, 10)}:${Math.round(td.getBoundingClientRect().width)}x${Math.round(td.getBoundingClientRect().height)}`,
            ),
      table: (() => {
        const t = document.querySelector('.dh-doc table');
        return t === null
          ? null
          : {
              w: Math.round(t.getBoundingClientRect().width),
              box: Math.round((t.parentElement as Element).getBoundingClientRect().width),
            };
      })(),
    };
  });

const drawAll = async (page: Page): Promise<void> => {
  const count = await page.locator('.dh-doc').first().locator('figure, .table-wrap, .tl, .code-block').count();
  for (let i = 0; i < count; i += 1) {
    await page
      .locator('.dh-doc')
      .first()
      .locator('figure, .table-wrap, .tl, .code-block')
      .nth(i)
      .scrollIntoViewIfNeeded()
      .catch(() => undefined);
    await page.waitForTimeout(250);
  }
  await page
    .locator('.dh-doc')
    .first()
    .scrollIntoViewIfNeeded()
    .catch(() => undefined);
  await page.waitForTimeout(600);
};

const shootAll = async (page: Page, shots: string, tag: string): Promise<void> => {
  const out = (name: string): string => join(shots, `${process.env.WHO}--V-${tag}-${name}.png`);
  const centre = async (loc: ReturnType<Page['locator']>): Promise<boolean> => {
    if ((await loc.count()) === 0) return false;
    await loc
      .first()
      .evaluate(e => e.scrollIntoView({ block: 'center' }))
      .catch(() => undefined);
    await page.waitForTimeout(900);
    return true;
  };
  const nexts = page.locator('.dh-doc button', { hasText: /Next/ });
  if (await centre(nexts.nth(0))) await page.screenshot({ path: out('1-terminal') });
  if (await centre(nexts.nth(1))) await page.screenshot({ path: out('2-editor') });
  if (await centre(page.locator('.dh-doc .table-wrap'))) await page.screenshot({ path: out('3-table') });
  if (await centre(page.locator('.dh-doc .tl-label'))) await page.screenshot({ path: out('4-tierlist') });
  if (await centre(page.getByRole('heading', { name: 'Sources' }))) {
    await page.screenshot({ path: out('5-sources') });
    const mark = page
      .locator('.dh-doc')
      .getByRole('button', { name: /^\[?1\]?$/ })
      .first();
    if ((await mark.count()) > 0) {
      await mark.click().catch(() => undefined);
      await page.waitForTimeout(900);
      await page.screenshot({ path: out('6-source-card-open') });
      await page.keyboard.press('Escape').catch(() => undefined);
    }
  }
};

const presses = async (page: Page): Promise<unknown> => {
  const out: Record<string, unknown> = {};
  const row = (): Promise<string> =>
    page.evaluate(() => {
      const c = document.querySelector('.dh-doc .st-count, .dh-doc [class*="count"]');
      return (c?.textContent ?? '').trim();
    });
  const btn = (name: RegExp) => page.locator('.dh-doc button', { hasText: name }).first();
  const next = btn(/Next/);
  out.countAtStart = await row();
  if ((await next.count()) > 0) {
    await next.scrollIntoViewIfNeeded();
    await next.click();
    await page.waitForTimeout(600);
    out.afterNext = await row();
  }
  const back = btn(/Back/);
  if ((await back.count()) > 0) {
    await back.click();
    await page.waitForTimeout(600);
    out.afterBack = await row();
  }
  const play = btn(/Play/);
  if ((await play.count()) > 0) {
    await play.click();
    await page.waitForTimeout(1800);
    out.afterPlay = {
      count: await row(),
      label: (
        (await page
          .locator('.dh-doc button', { hasText: /Pause|Play|Replay/ })
          .first()
          .textContent()) ?? ''
      ).trim(),
    };
  }
  const copy = page.locator('.fy-code-copy').first();
  if ((await copy.count()) > 0) {
    await copy.scrollIntoViewIfNeeded();
    await copy.click();
    await page.waitForTimeout(500);
    out.copied = (await page.evaluate(() => navigator.clipboard.readText().catch(() => 'READ-FAILED'))).slice(0, 60);
    out.copyState = await copy.getAttribute('data-code-copy');
  }
  return out;
};

test('the font of a table and the controls, in the real app', async () => {
  const world = await startWorld({ board: false, daemonBinary: process.env.FY_FACE_FYD ?? '', seed: 11, talk: true });
  const shots = process.env.PIC_OUT ?? '/tmp/probe-out';
  mkdirSync(shots, { recursive: true });
  try {
    world.talk!.transcript.append([ALL]);
    const call = async (method: string, path: string, body?: unknown): Promise<unknown> =>
      JSON.parse((await world.adminCall(method, path, body, TALK_FERRET)).text);
    const topic = (
      (await call('POST', '/v1/topics', {
        topic: { title: 'Garden page', premise: 'Everybody can read the garden page.', context: '', tabs: [] },
      })) as { id: string }
    ).id;
    const item = (
      (await call('POST', '/v1/agendas', {
        item: {
          topic,
          title: 'The week',
          type: 'got-it',
          overview: [{ label: 'You wanted', text: 'A look' }],
          now: ALL,
          after: 'Then it is out.',
          tabs: [],
        },
      })) as { id: string }
    ).id;
    const phone = await world.phone();
    for (const wide of [1280, 390]) {
      const context =
        wide === 390
          ? phone.context
          : await phone.context.browser()!.newContext({
              serviceWorkers: 'allow',
              viewport: { height: 900, width: 1280 },
              permissions: ['clipboard-read', 'clipboard-write'],
            });
      if (wide === 390) await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
      const page: Page = wide === 390 ? phone.page : await context.newPage();
      const target = await world.pairTarget();
      await page.goto(target.url);
      await page.evaluate(fragment => {
        window.location.hash = fragment;
      }, target.fragment);
      await pageSettled(page, 60_000);
      await page.getByRole('button', { name: 'Connect' }).click();
      const offer = page.locator('[data-first-passkey-offer]');
      await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
      await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
      for (const [place, url] of [
        ['chat', chatUrl(world)],
        ['agenda', `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${item}`],
      ] as const) {
        await page.goto(url);
        await page
          .locator('.dh-doc')
          .first()
          .waitFor({ timeout: 90_000 })
          .catch(() => undefined);
        await page.waitForTimeout(2500);
        const edNext = page.locator('.dh-doc button', { hasText: /Next/ }).nth(1);
        if ((await edNext.count()) > 0) {
          await edNext.scrollIntoViewIfNeeded().catch(() => undefined);
          await edNext.click().catch(() => undefined);
          await page.waitForTimeout(800);
        }
        await page
          .locator('.dh-doc .seg')
          .first()
          .scrollIntoViewIfNeeded()
          .catch(() => undefined);
        await page
          .locator('.dh-doc .tl-label')
          .first()
          .scrollIntoViewIfNeeded()
          .catch(() => undefined);
        await page.waitForTimeout(1500);
        if (place === 'chat') {
          await page
            .locator('.dh-doc .table-wrap')
            .first()
            .scrollIntoViewIfNeeded()
            .catch(() => undefined);
          await page.waitForTimeout(500);
          await page
            .locator('.dh-doc .table-wrap')
            .first()
            .screenshot({ path: join(shots, `${process.env.WHO}--table-${wide}-light.png`) })
            .catch(() => undefined);
        }
        await shootAll(page, shots, `${place}-${wide}-light`);
        say({ place, wide, mode: 'light', found: await page.locator('.dh-doc').count(), read: await read(page) });
        if (place === 'chat') {
          await page.emulateMedia({ colorScheme: 'dark' });
          await page.waitForTimeout(800);
          const dark = (await read(page)) as { tiers: unknown };
          say({ place, wide, mode: 'dark', tiers: dark.tiers });
          await shootAll(page, shots, `${place}-${wide}-dark`);
          await page
            .locator('.dh-doc .table-wrap')
            .first()
            .scrollIntoViewIfNeeded()
            .catch(() => undefined);
          await page.waitForTimeout(1200);
          await page
            .locator('.dh-doc .table-wrap')
            .first()
            .screenshot({ path: join(shots, `${process.env.WHO}--table-${wide}-dark.png`) })
            .catch(() => undefined);
          await page.emulateMedia({ colorScheme: 'light' });
          await page.waitForTimeout(500);
        }
        await page.screenshot({ path: join(shots, `${process.env.WHO}--${place}-${wide}.png`), fullPage: false });
        if (wide === 390) say({ place, wide, presses: await presses(page) });
      }
    }
    await phone.context.close();
  } finally {
    await world.stop();
  }
});
