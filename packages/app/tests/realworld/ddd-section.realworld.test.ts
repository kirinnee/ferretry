/**
 * THE CONTEXT SECTION IN THE SHIPPED APP, over a real daemon, at 390 and 1280, light and dark: the plugin starts off, so the pages of a task, a topic
 * and an item look as they always did and show no section; the owner switches it on in Settings, Plugins (and any other switch named in
 * FY_DDD_WALK_ALSO, comma apart); then the three pages show the section, a task with no mark shows none and takes no room, and on the item a
 * ferret asks for itself the section begins at the same left line as the facts above it.
 *
 * The request itself is not visible from outside (a page talks to its daemon through a sealed session): "no request while off" is proved by the unit
 * row and, here, by no slot, no section and no moved box on the page. Everything is made up (a shop).
 * Off unless `FY_DDD_WALK=1`. With `FY_DDD_WALK_OUT=<folder>` it saves JPEG pictures under 150 KB of the three pages, light and dark.
 *
 *   FY_DDD_WALK=1 [FY_DDD_WALK_OUT=<folder>] [FY_DDD_WALK_ALSO="Name,Name"] bun test --config=bunfig.realworld.toml --timeout 3000000 packages/app/tests/realworld/ddd-section.realworld.test.ts
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { type World, startWorld } from './bad-network/world.ts';

setDefaultTimeout(10 * 60_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const on = process.env.FY_DDD_WALK === '1';
const out = process.env.FY_DDD_WALK_OUT ?? join(tmpdir(), `ddd-walk-${process.pid}`);
const say = (line: string): void => void process.stderr.write(`[ddd-walk] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const CONTEXTS_FILE = [
  'contexts:',
  '  Orders:',
  '    desc: What a customer asked for, from the basket to the delivery day.',
  '    folders: [services/orders, web/checkout]',
  '    uses:',
  '      Stock: { for: the free amount of a thing, through: services/stock/api }',
  '  Stock:',
  '    desc: What lies in the warehouse.',
  '    folders: [services/stock]',
  '',
].join('\n');
const CROSSINGS = [{ context: 'Stock', why: 'needs the free amount' }];

let world: World;
/** The ferret of this machine that works in a folder the daemon may read (the lead's folder lies inside the daemon's home, which the work root fences off). */
const who = (): string => world.talk?.ferret ?? LEAD_FERRET;
const consoleLines: string[] = [];
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];

const call = async (method: string, path: string, body?: unknown, ferret?: string): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body, ferret);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
  return JSON.parse(answer.text);
};

/** One more window of the owner's, paired with the machine, at a width. */
const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { context, page } = await world.phone();
  await page.setViewportSize({ width, height: width < 700 ? 844 : 720 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  await page
    .getByRole('button', { name: 'Not now' })
    .click({ timeout: 10_000 })
    .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) consoleLines.push(message.text().slice(0, 240));
  });
  windows.push({ context, page });
  return page;
};

const base = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;

/** What the head of a page occupies, to see that nothing moves when the section is not drawn. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    return {
      task: Math.round(box('.fy-board-detail__content')?.height ?? -1),
      topic: Math.round(box('header.fy-topic__head, .fy-topic__head, header')?.height ?? -1),
      state: Math.round(box('.fy-ask-state')?.height ?? -1),
      bottom: Math.round(document.documentElement.scrollHeight),
    };
  });

/** A JPEG of the window under 150 KB: the quality goes down until it fits. */
const picture = async (page: Page, name: string): Promise<void> => {
  mkdirSync(out, { recursive: true });
  for (const quality of [80, 70, 60, 50, 40, 30, 22, 15]) {
    const bytes = await page.screenshot({ type: 'jpeg', quality, scale: 'css' });
    if (bytes.length <= 150 * 1024 || quality === 15) {
      writeFileSync(join(out, `${name}.jpg`), bytes);
      say(`picture ${name}.jpg ${bytes.length} bytes, quality ${quality}`);
      return;
    }
  }
};

let task = '';
let plain = '';
let topic = '';
let item = '';

const start = async (pluginOn: boolean): Promise<void> => {
  await world?.stop().catch(() => undefined);
  mkdirSync(out, { recursive: true });
  if (pluginOn) process.env.FY_DDD_PLUGIN_ON = '1';
  else delete process.env.FY_DDD_PLUGIN_ON;
  world = await startWorld({ seed: 31, relay: true, talk: true, board: false });
  const make = async (title: string): Promise<string> => {
    const made = (await call('POST', '/v1/board/tasks', {
      kind: 'feature',
      title,
      assignee: who(),
      ask: { text: `${title}, please`, source: 'owner' },
    })) as { task?: { id: string }; card?: { id: string } };
    const id = (made.task ?? made.card)?.id ?? '';
    expect(id).toMatch(/^[A-Z][0-9]+$/u);
    return id;
  };
  task = await make('Change the delivery day');
  plain = await make('Tidy stockroom shelves');
  topic = (
    (await call(
      'POST',
      '/v1/topics',
      {
        topic: { title: 'Delivery days', premise: 'When a basket may arrive.', context: '', tabs: [] },
      },
      who(),
    )) as { id: string }
  ).id;
  // An item the ferret asks for itself (the only kind that shows the section), about the marked task.
  item = (
    (await call(
      'POST',
      '/v1/agendas',
      {
        agenda: {
          title: 'Which day may a basket arrive?',
          topic,
          premise: `The delivery day of &${task} can be the next day or the day after.`,
          context: '',
          whereWeAre: 'Nothing is promised to a customer yet.',
          rounds: [{ action: { type: 'got-it' }, after: 'I write it down.' }],
          links: { tasks: [task], artifacts: [] },
        },
        urgency: 1,
      },
      who(),
    )) as { id: string }
  ).id;
  expect(item).toMatch(/^A[0-9]+$/u);
  if (!pluginOn) return;
  // The project names its contexts (a file of the ferret's own work folder), and the ferret names the context of a thing, as `fy ddd set` does.
  await Bun.write(join(world.daemon.home, '..', 'work-talk', 'CONTEXTS.yaml'), CONTEXTS_FILE);
  const mark = { contexts: ['Orders'], crossings: CROSSINGS };
  for (const id of [task, topic]) {
    const set = await world.adminCall('PUT', `/v1/ddd/marks/${id}`, mark, who());
    say(`the ferret names the context of ${id}: ${set.status} ${set.text.slice(0, 200)}`);
    expect(set.status, `the ferret names the context of ${id}`).toBeLessThan(300);
  }
  // Set-up first: none of the three may answer with no lines, else a page that draws nothing is no fault of the page.
  for (const id of [task, topic, item]) {
    const read = await world.adminCall('GET', `/v1/ddd/marks/${id}`);
    const lines = (JSON.parse(read.text) as { lines?: string[] }).lines ?? [];
    say(`set-up: ${id} answers ${read.status} with ${lines.length} lines`);
    expect(lines.length, `set-up: ${id} has a mark to draw`).toBeGreaterThan(0);
  }
};
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

const urls = () => ({
  task: `${base()}/task/${task}`,
  plain: `${base()}/task/${plain}`,
  topic: `${base()}/topic/${topic}`,
  item: `${base()}/agenda/${who()}/${item}`,
});
const waits = {
  task: '[data-section="ask"]',
  plain: '[data-section="ask"]',
  topic: 'header',
  item: '.fy-ask-head',
} as const;
type Where = keyof typeof waits;

describe.skipIf(!on)('the context section in the shipped app', () => {
  for (const width of (process.env.FY_DDD_WALK_WIDTHS ?? '390,1280').split(',').map(Number))
    test(`at ${width}: off shows nothing, on shows the section on a task, a topic and an item, light and dark`, async () => {
      await start(false);
      let page = await paired(width);
      const go = async (where: Where): Promise<void> => {
        await page.goto(urls()[where]);
        await page.waitForSelector(waits[where], { timeout: 90_000 });
        // A task with nothing written opens on History; the card's own part (and so the section) is under its Task tab.
        if (where === 'task' || where === 'plain')
          await page
            .getByRole('tab', { name: 'Task', exact: true })
            .click({ timeout: 15_000 })
            .catch(() => undefined);
        await sleep(2500);
      };

      // 1. OFF: the pages as they were.
      const dddCalls = (): string[] =>
        world
          .routeEntries()
          .map(entry => entry.route)
          .filter(route => route.includes('/v1/ddd'));
      world.resetCounters();
      const off: Partial<Record<Where, Awaited<ReturnType<typeof boxes>>>> = {};
      for (const where of ['task', 'topic', 'item', 'plain'] as const) {
        await go(where);
        expect(await page.$('[data-ddd]'), `no section while off, ${where}`).toBeNull();
        expect(await page.$('[data-panel^="ddd."]'), `no panel placed while off, ${where}`).toBeNull();
        off[where] = await boxes(page);
      }
      expect(
        (await world.adminCall('GET', `/v1/ddd/marks/${task}`)).status,
        'the route is not served while off',
      ).not.toBe(200);
      say(`${width}: off, requests to /v1/ddd: ${dddCalls().length}`);
      expect(dddCalls(), 'no request to /v1/ddd while off').toEqual([]);
      say(`${width}: off, boxes ${JSON.stringify(off)}`);

      // 2. SWITCHED ON: a plugin is picked at boot, so the owner's switch needs a restart of the daemon, which would move its port under the
      // relay: this rig starts a SECOND machine whose plugins.yaml (written as the owner at the machine) names ddd as on, and walks that one.
      await start(true);
      page = await paired(width);
      const served = (await world.adminCall('GET', `/v1/ddd/marks/${task}`)).status;
      say(`${width}: DDD on, the route /v1/ddd/marks answers ${served}`);
      expect(served, 'DDD is on: its route is served').toBe(200);
      await sleep(1500);

      // 3. ON: the three pages, light and dark.
      world.resetCounters();
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const where of ['task', 'topic', 'item'] as const) {
          await go(where);
          const drawn = await page.waitForSelector('[data-ddd]', { timeout: 25_000 }).catch(() => null);
          if (drawn === null) {
            const body = await world.adminCall(
              'GET',
              `/v1/ddd/marks/${where === 'item' ? item : where === 'topic' ? topic : task}`,
            );
            const seen = await page.evaluate(() => ({
              slots: [...document.querySelectorAll('[data-slot]')].map(each => each.getAttribute('data-slot')),
              panels: [...document.querySelectorAll('[data-panel]')].map(each => each.getAttribute('data-panel')),
              url: location.pathname,
              text: document.body.innerText.slice(0, 300).replace(/\s+/gu, ' '),
            }));
            say(
              `NO SECTION on ${where} at ${width} ${scheme}: route says ${body.status} ${body.text.slice(0, 700)}; page ${JSON.stringify(seen)}; console ${JSON.stringify(consoleLines.slice(-8))}`,
            );
            await picture(page, `ddd-${where}-real-${width}-${scheme}-MISSING`);
            throw new Error(`no section on ${where}`);
          }
          const section = page.locator('[data-ddd]');
          const text = (await section.innerText()).replace(/\s+/gu, ' ');
          expect(text).toContain('Orders');
          expect(text).toContain('What a customer asked for');
          expect(text).toContain('What belongs to it: services/orders, web/checkout');
          expect(await section.locator('button, a, input').count(), 'no control').toBe(0);
          // A task and a topic with its own mark name the crossing; an item shows the contexts of its task and no crossing (docs/ddd.md).
          if (where === 'item') expect(text).toContain('Stays in Orders.');
          else {
            expect(text).toContain('Crosses into Stock: needs the free amount');
            const crossing = await section
              .locator('li[data-crossing]')
              .evaluate(node => Number(getComputedStyle(node).fontWeight));
            const ordinary = await section
              .locator('li:not([data-crossing])')
              .first()
              .evaluate(node => Number(getComputedStyle(node).fontWeight));
            expect(crossing).toBeGreaterThan(ordinary);
          }
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            `no sideways scroll, ${where}`,
          ).toBe(true);
          // No word cut, no line sticking out: every line of the section stays inside the section.
          const sticks = await section.evaluate(node => {
            const box = node.getBoundingClientRect();
            return [...node.querySelectorAll('*')].filter(each => {
              const inner = each.getBoundingClientRect();
              return inner.width > 0 && (inner.right > box.right + 1 || inner.left < box.left - 1);
            }).length;
          });
          expect(sticks, `nothing sticks out of the section, ${where}`).toBe(0);
          const now = await boxes(page);
          say(
            `${width} ${scheme} ${where}: section ${JSON.stringify(await section.boundingBox())}, boxes ${JSON.stringify(now)}`,
          );
          if (where === 'item') {
            // The first part of the facts above it, against the section: the same left line. The facts line is drawn only when something stands
            // in it (a ferret name, a closed note): else it is display:none and the title of the item is the line above.
            const state = page.locator('.fy-ask-state');
            const stateShown = await state.isVisible();
            const first = stateShown ? await page.locator('.fy-ask-state > *').first().boundingBox() : null;
            const title = await page.locator('.fy-ask-page__title').first().boundingBox();
            const mine = await section.boundingBox();
            say(
              `${width} ${scheme} item left edges: facts line shown ${stateShown}, first part ${first?.x}, title ${title?.x}, section ${mine?.x}`,
            );
            if (first !== null)
              expect(
                Math.abs(first.x - (mine?.x ?? 9_999)),
                'the section begins at the left line of the facts',
              ).toBeLessThanOrEqual(1);
          }
          await picture(page, `ddd-${where}-real-${width}-${scheme}`);
        }
        if (scheme === 'light') {
          say(`${width}: on, requests to /v1/ddd: ${dddCalls().length}`);
          expect(dddCalls().length, 'the pages ask the daemon for the mark').toBeGreaterThan(0);
        }
        // 4. ON, no mark: nothing is drawn and the page keeps its measure.
        await go('plain');
        expect(await page.$('[data-ddd]'), 'a task with no mark shows no section').toBeNull();
        expect(await page.textContent('body')).not.toMatch(/Bounded context/u);
        expect((await boxes(page)).task, 'a task with no mark takes the room it took while off').toBe(off.plain?.task);
      }
    });
});
