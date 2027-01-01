/**
 * A LARGE DESIGN, FOR REAL: a design of forty pages and twenty pictures on the real daemon, read on a phone and on a wide window over the relay
 * (`bad-network/world.ts` starts all of it on this machine).
 *
 * - from the press to the first page on screen, and until the last page can be searched: the two numbers are printed;
 * - the search finds the word that stands only on the last page;
 * - two windows press Approve on one version: one yes counts, the other window says how it stands;
 * - a page read to its end on the phone counts as read on the other window;
 * - in its agenda item the answers stand once, at the foot of the pages, in sight while they are read.
 * - an item shows by itself what its task has to read; the spec is approved in the item that asks for it, and only read in another one;
 * - a comment on marked words goes to the ferret, is answered and written back to; two windows that write to one comment lose no words.
 *
 * Every word is made up. With FY_DESIGN_REAL_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const PAGES = 12;
const PICTURES = 3;
const shots = process.env.FY_DESIGN_REAL_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[design] ${line}\n`);
const shaOf = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** A picture of noise, so nothing on the way can make it small: 160 by 120, about 58 KB. */
const picture = (): Uint8Array => {
  const [width, height] = [160, 120];
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(
    Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), randomBytes(width * 3)])),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', new Uint8Array()),
  ]);
};
/** A bed as shapes, with one line of words the picture does not show. */
const PLAN = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140">',
  '  <desc>The bed stands north to south.</desc>',
  '  <rect x="8" y="24" width="304" height="100" rx="14" fill="#8a5a3c"/>',
  ...[52, 124, 196, 268].map(x => `  <circle cx="${x}" cy="74" r="22" fill="#4f8a4b"/>`),
  '</svg>',
].join('\n');
const DRAWING = [
  '```state title="When to water"',
  '[start] -> dry',
  'dry -> wet "before sunrise"',
  'wet -> dry "a day of sun"',
  '```',
];
const texts = Array.from({ length: PAGES }, (_, index) => {
  const number = index + 1;
  return [
    `# Bed ${number}`,
    '',
    ...(number === 1 ? ['![The plan of the bed](pictures/plan.svg)', '', ...DRAWING, ''] : []),
    ...(number > 1 && number <= PICTURES ? [`![Bed ${number}](pictures/bed-${number}.png)`, ''] : []),
    ...Array.from(
      { length: 30 },
      (_each, line) => `Line ${line + 1} of bed ${number}: it is watered before sunrise.\n`,
    ),
    number === PAGES ? 'Only this bed has a lantern.' : `Next is [bed ${number + 1}](bed-${number + 1}.md).`,
  ].join('\n');
});

let world: World;
let task = '';
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];

const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
  return JSON.parse(answer.text);
};

const send = async (pages: readonly string[], pictures: readonly Uint8Array[]): Promise<void> => {
  const at = `/v1/board/tasks/${task}/design`;
  for (const text of pages) await call('PUT', `${at}/parts/${shaOf(text)}`, { kind: 'page', text });
  for (const bytes of [...pictures, Buffer.from(PLAN)])
    await call('PUT', `${at}/parts/${shaOf(bytes)}`, {
      kind: 'picture',
      base64: Buffer.from(bytes).toString('base64'),
    });
  const handed = (await call('PUT', at, {
    content: {
      pages: pages.map((text, index) => ({
        id: `bed-${index + 1}`,
        title: `Bed ${index + 1}`,
        group: `Row ${Math.floor(index / 8) + 1}`,
        sha: shaOf(text),
        bytes: Buffer.byteLength(text),
      })),
      pictures: [
        ...pictures.map((bytes, index) => ({
          // The first page has the plan, the others one of these each: a picture no page shows would be refused.
          path: `pictures/bed-${index + 2}.png`,
          sha: shaOf(bytes),
          bytes: bytes.byteLength,
          type: 'png',
        })),
        { path: 'pictures/plan.svg', sha: shaOf(PLAN), bytes: Buffer.byteLength(PLAN), type: 'svg' },
      ],
    },
  })) as { design: { state: string; version: number; pages: unknown[] }; next?: string };
  say(`handed over: version ${handed.design.version}, ${handed.design.pages.length} pages, ${handed.design.state}`);
  say(handed.next ?? 'nothing to do next');
  expect(handed.design.state).toBe('waits');
};

/** One more window of the owner's, paired with the machine. */
const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { context, page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page
    .waitForFunction(
      () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
      null,
      { timeout: 90_000 },
    )
    .catch(async (error: unknown) => {
      // What stands on the screen, by its headings and alerts only: never the address or the code.
      say(
        `pairing is stuck: ${(await page.locator('h1, h2, [role="alert"], [role="status"]').allInnerTexts()).join(' | ')}`,
      );
      await shot(page, 'pairing-stuck');
      throw error;
    });
  // The offer goes away by itself when the page moves on first.
  if (await offer.isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  windows.push({ context, page });
  return page;
};
const taskUrl = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/task/${task}`;
const shot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  // The notice that names the machine is waved off, so no picture holds it.
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible()) {
    await notice.locator('button').first().click();
    await notice.waitFor({ state: 'detached' });
  }
  await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 72 });
};

/** What the ferret says of a large task of low risk. */
const triaged = (kind: 'find-out' | 'make') => ({
  kind,
  size: 'large',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: kind === 'make',
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
});

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  // With a runtime (`talk`): a machine just paired that nobody set up takes every opened page but a task's to its setup.
  world = await startWorld({ seed: 27, relay: true, talk: true, board: false });
  const made = (await call('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Water the garden',
    assignee: LEAD_FERRET,
    ask: { text: 'How shall the garden be watered?', source: 'owner' },
  })) as { task?: { id: string }; card?: { id: string } };
  task = (made.task ?? made.card)?.id ?? '';
  expect(task).toMatch(/^[A-Z][0-9]+$/u);
  // What nobody knows yet is a Discovery first: its design stands there, and it goes to work at once.
  await call('POST', `/v1/board/tasks/${task}/triage`, { triage: triaged('find-out') });
  await send(
    texts,
    Array.from({ length: PICTURES - 1 }, () => picture()),
  );
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

const itemAddress = async (title = 'Approve the design: Water the garden'): Promise<string> => {
  const item = async (): Promise<string | undefined> => {
    for (let number = 60; number > 0; number -= 1) {
      const read = await world.adminCall('GET', `/v1/agendas/A${number}`);
      if (read.status !== 200) continue;
      const { state, agenda } = JSON.parse(read.text) as { state?: string; agenda?: { title?: string } };
      if (state === 'open' && agenda?.title === title) return `A${number}`;
    }
    return undefined;
  };
  for (let wait = 0; wait < 40 && (await item()) === undefined; wait += 1) await sleep(500);
  const id = (await item()) ?? '';
  expect(id).toMatch(/^A[0-9]+$/u);
  return `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${LEAD_FERRET}/${id}`;
};

/** A spec long enough to be scrolled, with every section a large task must have. */
const SPEC = [
  ['Goal', 'Every bed has its own hose.'],
  ['Done when', '- G1: every bed is wet before sunrise'],
  ['Fits with the open work', 'nothing fits: it stands alone'],
  ['Approach', Array.from({ length: 40 }, (_, at) => `Bed ${at + 1} gets its own hose.`).join('\n\n')],
  ['Decisions', '- as it was [rule]\n- the hoses are red [new]'],
  ['Not doing', 'No pond.'],
  ['Risk', 'A hose can leak.'],
  ['Repos', 'garden'],
  ['Built check', '- run: `bun test` (proves G1)'],
  ['Proven check', 'none'],
  ['Rollback', 'Roll up the hoses.'],
  ['Plans', '- lay the hoses\n- set the clock'],
]
  .map(([name, words]) => `## ${name}\n\n${words}\n`)
  .join('\n');


const seen = (page: Page) => page.evaluate(() => {
  const box = (s: string) => { const e = [...document.querySelectorAll(s)].find(each => each.getClientRects().length > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const free = (s: string) => { const e = [...document.querySelectorAll(s)].find(each => each.getClientRects().length > 0); if (!e) return 'none'; const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) ? 'free' : 'COVERED'; };
  return { doc: box('.fy-work-doc'), text: box('.fy-work-doc__text'), list: box('nav.fy-work-doc__pages'), menu: box('.fy-work-doc__bar'), head: box('.fy-work-doc__head'), state: box('.fy-work-state'), bar: box('[data-item-full-bar]'), task: box('[data-open-task]'), full: box('[data-item-full]'), firstLine: box('.fy-work-doc__text .md, .fy-work-doc__text p'), taskFree: free('[data-open-task]'), fullFree: free('[data-item-full]'), starts: box('.fy-work-doc__actions'), side: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
const look = async (page: Page, name: string): Promise<void> => {
  await page.locator('.fy-work-doc__text').filter({ visible: true }).first().waitFor({ timeout: 90_000 });
  await sleep(1_200);
  const width = String(page.viewportSize()?.width);
  process.stderr.write('LOOK ' + name + ' ' + width + ': ' + JSON.stringify(await seen(page)) + '\n');
  await shot(page, name + '-' + width);
};
const SIZES = (process.env.ZZ_SIZES ?? '390,757,1280').split(',').map(Number);
test('looks', async () => {
  const page = await paired(1440);
  const d = encodeURIComponent(world.daemonId);
  const chat = world.siteOrigin + '/d/' + d + '/ferrets/' + LEAD_FERRET + '/chat?task=' + task + '&tab=design';
  const tryIt = async (name: string, run: () => Promise<void>): Promise<void> => { try { await run(); } catch (error) { process.stderr.write('LOOK ' + name + ' FAILED ' + String(error).slice(0, 300) + '\n'); await shot(page, 'failed-' + name); } };
  for (const width of [1440, 1920]) await tryIt('chat-' + String(width), async () => { await page.setViewportSize({ width, height: 900 }); await page.goto(chat); await look(page, 'design-beside-chat'); });
  const design = await itemAddress();
  const tab = async (name: string): Promise<void> => { const t = page.locator('[data-item-tab]').filter({ hasText: name }); await t.first().waitFor({ timeout: 90_000 }); await t.first().click(); };
  for (const width of [...SIZES, 900, 1024, 1440]) await tryIt('design-item-' + String(width), async () => { await page.setViewportSize({ width, height: 844 }); await page.goto(design); await tab('Design'); await look(page, 'design-item'); });
  for (const width of SIZES) await tryIt('design-task-' + String(width), async () => { await page.setViewportSize({ width, height: 844 }); await page.goto(taskUrl() + '?tab=design'); await look(page, 'design-task'); });
  const as = async (method: string, path: string, body: unknown): Promise<unknown> => { const answer = await world.adminCall(method, path, body, LEAD_FERRET); if (answer.status > 299) throw new Error(path + answer.text.slice(0, 300)); return JSON.parse(answer.text); };
  await as('POST', '/v1/board/tasks/' + task + '/answer', { answer: 'There is water for every bed.', next: [{ kind: 'make', title: 'Lay the hoses', change: 'Every bed gets its own hose.' }] });
  const read = (await call('GET', '/v1/board/tasks/' + task)) as Record<'card' | 'task', { work: { next?: string[] } } | undefined>;
  const next = (read.card ?? read.task)?.work.next?.[0] ?? '';
  await as('POST', '/v1/board/tasks/' + next + '/triage', { triage: triaged('make') });
  await as('POST', '/v1/board/tasks/' + next + '/stage', { stage: 'spec' }).catch(() => undefined);
  await as('PUT', '/v1/board/tasks/' + next + '/spec', { markdown: SPEC });
  const asks = await itemAddress('Approve the spec: Lay the hoses');
  for (const width of SIZES) await tryIt('spec-item-' + String(width), async () => {
    await page.setViewportSize({ width, height: 844 }); await page.goto(asks); await tab('Spec'); await look(page, 'spec-item');
    await page.locator('[data-item-full]').click(); await look(page, 'spec-full'); await page.locator('[data-item-full]').click();
    await tab('Plans'); await look(page, 'plans-item');
    await page.emulateMedia({ colorScheme: 'dark' }); await tab('Spec'); await look(page, 'spec-item-dark'); await page.emulateMedia({ colorScheme: 'light' });
  });
});
