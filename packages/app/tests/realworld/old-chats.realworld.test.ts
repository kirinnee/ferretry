/** Old chats, all made up, opened as a person opens them: 390 and 1280, light and dark. One picture and one line of numbers per message, so two builds can be laid side by side. */
import { afterAll, describe, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { FIELD_GUIDE, OLD_CHATS, png, recordsOf } from './old-chats.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/old-chats';
const wanted = (process.env.FY_OLD ?? 'C1').split(',');
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const say = (what: string, value: unknown): void => {
  const line = `OLD ${what}: ${JSON.stringify(value)}`;
  console.log(line.slice(0, 700));
  appendFileSync(`${shots}/facts.jsonl`, `${JSON.stringify({ value, what })}\n`);
};
mkdirSync(shots, { recursive: true });
const TALL = 5200;

const pair = async (world: World, page: Page): Promise<void> => {
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => void (window.location.hash = fragment), target.fragment);
  await pageSettled(page, 60_000);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
};

/** Marks the row that starts with these words, and says how big it is; null when it is not on the page. */
const rowOf = async (page: Page, mark: string): Promise<{ h: number; w: number; x: number; y: number } | null> =>
  await page.evaluate(words => {
    for (const one of document.querySelectorAll('[data-old-row]')) one.removeAttribute('data-old-row');
    const rows = [...document.querySelectorAll('[data-transcript-kind]')].filter(one => (one.textContent ?? '').includes(words));
    const row = rows.filter(one => ![...one.querySelectorAll('[data-transcript-kind]')].some(inner => (inner.textContent ?? '').includes(words))).at(-1);
    if (row === undefined) return null;
    row.setAttribute('data-old-row', '1');
    row.scrollIntoView({ block: 'start' });
    const at = row.getBoundingClientRect();
    return { h: Math.round(at.height), w: Math.round(at.width), x: Math.round(at.x), y: Math.round(at.y) };
  }, mark);

/** Waits until a row keeps its height, and its pictures and frames have stood still for a second (at most 12 s). */
/** The row's place once the page has stopped moving it (the chat may follow its end); the picture is taken only then. */
const still = async (page: Page, mark: string): ReturnType<typeof rowOf> => {
  let last = '';
  let at: Awaited<ReturnType<typeof rowOf>> = null;
  for (let n = 0; n < 12; n += 1) {
    at = await rowOf(page, mark);
    await sleep(250);
    const now = await page.evaluate(() => { const b = document.querySelector('[data-old-row]')?.getBoundingClientRect(); return b === undefined ? '' : JSON.stringify([Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]); });
    if (at !== null && now === JSON.stringify([at.x, at.y, at.w, at.h]) && now === last) return at;
    last = now;
  }
  say('never still', mark);
  return at;
};

const steady = async (page: Page, where: string): Promise<number> => {
  const from = Date.now();
  let last = '';
  let same = 0;
  while (Date.now() - from < 12_000 && same < 4) {
    const now = await page.evaluate(at => {
      const row = document.querySelector(at);
      return row === null ? '' : `${Math.round(row.getBoundingClientRect().height)} ${row.querySelectorAll('img,svg,iframe,canvas').length} ${[...row.querySelectorAll('img')].every(one => one.complete)}`;
    }, where);
    same = now === last && now.endsWith('true') ? same + 1 : 0;
    last = now;
    await sleep(250);
  }
  return Date.now() - from;
};

const facts = async (page: Page, where: string): Promise<Record<string, unknown>> =>
  await page.evaluate(at => {
    const row = document.querySelector(at);
    if (row === null) return { gone: true };
    const box = row.getBoundingClientRect();
    const all = [...row.querySelectorAll<HTMLElement>('*')];
    const count = (what: string): number => row.querySelectorAll(what).length;
    const scrolls = (one: Element): boolean => {
      for (let up = one.parentElement; up !== null && up !== row; up = up.parentElement) if (/auto|scroll|hidden|clip/u.test(getComputedStyle(up).overflowX)) return true;
      return false;
    };
    const out = all.filter(one => one.getBoundingClientRect().right > box.right + 2 && one.getBoundingClientRect().width > 0 && !scrolls(one));
    const text = (row as HTMLElement).innerText.replace(/\s+/gu, ' ').trim();
    const pres = [...row.querySelectorAll('pre')].filter(one => one.checkVisibility() && one.getBoundingClientRect().height > 8 && one.getBoundingClientRect().width > 8).map(one => (one.textContent ?? '').trim());
    const frames = [...row.querySelectorAll('img')].filter(one => one.src.startsWith('data:image/svg')).map(one => `${one.naturalWidth}x${one.naturalHeight}`);
    const small = all.filter(one => one.childElementCount === 0 && (one.textContent ?? '').trim() !== '' && Number.parseFloat(getComputedStyle(one).fontSize) < 11).length;
    return {
      button: count('button'), canvas: count('canvas'), code: count('pre'), drawn: frames, heading: count('h1,h2,h3,h4,h5,h6'), height: Math.round(box.height), iframe: count('iframe'), img: count('img'), link: count('a'),
      mermaidAsSource: pres.filter(one => /^(?:%%|---|flowchart|graph |sequenceDiagram|stateDiagram|classDiagram|erDiagram|gantt|pie|mindmap)/u.test(one)).length,
      outOfRow: out.slice(0, 3).map(one => `${one.tagName.toLowerCase()}.${String(one.className).slice(0, 40)}`), pageSideways: document.documentElement.scrollWidth - innerWidth, small, svg: count('svg'), table: count('table'),
      tags: [...new Set(all.map(one => String(one.className)).filter(one => /dh-|part-|fy-hm/u.test(one)))].slice(0, 12), text: text.slice(0, 500), words: text.length,
    };
  }, where);

const shoot = async (page: Page, name: string, clip?: { height: number; width: number; x: number; y: number }): Promise<void> =>
  void (await page.screenshot({ ...(clip === undefined ? {} : { clip }), animations: 'disabled', path: `${shots}/${name}.jpg`, quality: 60, scale: 'css', timeout: 40_000, type: 'jpeg' }).catch(error => say('no picture', { name, why: String(error).slice(0, 160) })));

const clipOf = (at: { h: number; w: number; x: number; y: number }, wide: number) => ({ height: Math.max(8, Math.min(at.h, TALL - Math.max(0, at.y) - 4)), width: Math.min(at.w + 16, wide), x: Math.max(0, at.x - 8), y: Math.max(0, at.y) });

/** Every message of a chat, in one width and one colour scheme. */
const messages = async (page: Page, marks: readonly string[], wide: number, scheme: 'dark' | 'light'): Promise<void> => {
  for (const mark of marks) {
    const name = `${mark.slice(0, 5)}-${wide}-${scheme}`;
    if ((await rowOf(page, mark)) === null) {
      say(`MISSING ${name}`, mark);
      continue;
    }
    // A part that waits for a tap is opened, as a person would.
    const tap = page.locator('[data-old-row] button', { hasText: /^(?:show|load|open)\b/iu }).first();
    if (await tap.isVisible().catch(() => false)) await tap.click({ timeout: 3000 }).catch(() => undefined);
    const waited = await steady(page, '[data-old-row]');
    const at = await still(page, mark);
    if (at === null) continue;
    say(name, { ...(await facts(page, '[data-old-row]')), waited });
    await shoot(page, name, clipOf(at, wide));
    const next = page.locator('[data-old-row] button').filter({ hasText: /^next/iu }).or(page.locator('[data-old-row] button[aria-label^="Next" i]')).first();
    if (scheme === 'light' && (await next.isVisible().catch(() => false))) {
      await next.click({ timeout: 3000 }).catch(() => undefined);
      await steady(page, '[data-old-row]');
      const again = await still(page, mark);
      if (again !== null) await shoot(page, `${name}-next`, clipOf(again, wide));
    }
  }
};

const run = async (id: string): Promise<void> => {
  const chat = OLD_CHATS.find(one => one.id === id);
  const guide = id === 'GUIDE';
  if (chat === undefined && !guide) throw new Error(`no chat ${id}`);
  const world = await startWorld({ board: false, daemonBinary: process.env.FY_FACE_FYD ?? '', seed: 11, talk: true });
  const heard: string[] = [];
  const contexts: BrowserContext[] = [];
  try {
    if (world.talk === undefined) throw new Error('no talking ferret');
    const file = world.talk.transcript.file();
    const conversation = basename(file, '.jsonl');
    const place = JSON.parse(await Bun.file(join(dirname(file), '..', '..', 'conversation.json')).text().catch(() => '{}')) as { cwd?: string };
    if (chat !== undefined) appendFileSync(file, recordsOf(chat, conversation));
    if (place.cwd === undefined) say('no work folder', dirname(file).slice(-60));
    else {
      await mkdir(join(place.cwd, 'docs'), { recursive: true });
      await writeFile(join(place.cwd, 'docs/field-guide.md'), FIELD_GUIDE);
      await writeFile(join(place.cwd, 'docs/stripes.png'), png(160, 90));
      // Its own small repository, so Files does not ask the folders above it.
      say('git', Bun.spawnSync(['git', 'init', '-q', place.cwd]).exitCode);
    }
    const marks = (chat?.lines ?? []).filter(line => line.by !== 'raw').map(line => line.text.split('\n')[0] ?? '').filter(line => /^C\d-\d+/u.test(line)).map(line => /^C\d-\d+/u.exec(line)?.[0] ?? '');
    const phone = await world.phone();
    contexts.push(phone.context);
    const browser = phone.context.browser() as Browser;
    for (const wide of [390, 1280]) {
      const context = wide === 390 ? phone.context : await browser.newContext({ serviceWorkers: 'allow', viewport: { height: 800, width: 1280 } });
      if (wide !== 390) contexts.push(context);
      const page = wide === 390 ? phone.page : await context.newPage();
      page.on('pageerror', error => void heard.push(`page error: ${error.message.slice(0, 200)}`));
      page.on('console', message => void (message.type() === 'error' && heard.push(message.text().slice(0, 260))));
      await page.emulateMedia({ colorScheme: 'light' });
      await pair(world, page);
      await page.evaluate(() => {
        const store = window as unknown as { long: number[] };
        store.long = [];
      });
      await page.addInitScript(() => {
        const store = window as unknown as { long: number[] };
        store.long = [];
        new PerformanceObserver(list => void store.long.push(...list.getEntries().map(one => Math.round(one.duration)))).observe({ buffered: true, type: 'longtask' });
      });
      const low = wide === 390 ? 844 : 800;
      const from = Date.now();
      await page.goto(guide ? `${chatUrl(world)}?file=docs%2Ffield-guide.md` : chatUrl(world));
      if (guide) await page.getByText('Chapter:').first().waitFor({ timeout: 60_000 }).catch(async () => say('guide not open', { path: page.url().slice(-60), text: (await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 500) }));
      else {
        await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 });
        const last = id === 'C9' ? 'C9-1200' : (marks.at(-1) ?? '');
        await page.locator('[data-transcript-kind]', { hasText: last }).first().waitFor({ timeout: 60_000 }).catch(() => say('last message not shown', last));
      }
      const open = Date.now() - from;
      await sleep(2500);
      say(`OPEN ${id}-${wide}`, { long: await page.evaluate(() => (window as unknown as { long: number[] }).long), ms: open });
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ height: low, width: wide });
        await sleep(700);
        await shoot(page, `${id}-open-${wide}-${scheme}`);
        if (id === 'C9') {
          // The long one: up as a person goes, looking at what is under the finger.
          for (let turn = 0; turn < 12; turn += 1) {
            await page.mouse.move(wide / 2, low / 2);
            await page.mouse.wheel(0, -2400);
            await sleep(350);
            if (turn % 4 === 3) await shoot(page, `C9-up${turn}-${wide}-${scheme}`);
          }
          say(`C9 up ${wide} ${scheme}`, { long: await page.evaluate(() => (window as unknown as { long: number[] }).long), rows: await page.locator('[data-transcript-kind]').count() });
          await page.reload();
          await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 });
          continue;
        }
        await page.setViewportSize({ height: TALL, width: wide });
        await sleep(1200);
        if (!guide) {
          await messages(page, marks, wide, scheme);
          continue;
        }
        const heads = await page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4')].map(one => (one.textContent ?? '').trim()));
        say(`guide ${wide} ${scheme} heads`, heads.length);
        for (let part = 0; part < 14; part += 1) {
          const more = await page.evaluate(
            ([n, tall]) => {
              const tallest = [...document.querySelectorAll<HTMLElement>('*')].filter(one => /auto|scroll/u.test(getComputedStyle(one).overflowY) && one.scrollHeight > one.clientHeight + 40).sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
              if (tallest === undefined) return n === 0;
              tallest.setAttribute('data-old-row', '1');
              tallest.scrollTop = n * (tall - 300);
              return n === 0 || tallest.scrollTop > (n - 1) * (tall - 300) + 10;
            },
            [part, TALL] as const,
          );
          if (!more) break;
          await sleep(3500);
          await shoot(page, `GUIDE-${String(part).padStart(2, '0')}-${wide}-${scheme}`);
          say(`guide ${part} ${wide} ${scheme}`, await facts(page, '[data-old-row]'));
        }
      }
    }
  } finally {
    say(`console ${id}`, [...new Set(heard)].slice(0, 20));
    for (const one of contexts) await one.close().catch(() => undefined);
    await world.stop();
  }
};

describe('old chats', () => {
  for (const id of wanted) test(`${id} opens and every message is drawn`, async () => await run(id));
  afterAll(() => say('done', wanted));
});
