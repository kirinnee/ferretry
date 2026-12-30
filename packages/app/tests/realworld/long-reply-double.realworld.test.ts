/**
 * HOW OFTEN, AND HOW LONG, TWO ROWS (OR NONE) STAND FOR ONE PRESS when a long form is answered in the page and the ferret is FREE: every frame is sampled, ten presses in one world. Observation only: one line per press. Every word is made up.
 * each) is answered on the item page at 390 px and sent with the arrow of the message box. The reply is 2,900 letters over eleven lines, so the
 * daemon hands it to the ferret as a FILE (a turn document for a free ferret, `channel/queued-<id>.md` for one at work). Compiled daemon, real
 * Chrome, the talking ferret; a sampler in the page writes down every 100 ms what the chat shows of the reply, and the row of the person must:
 *   - be ONE row for the press (never two, never none once it has appeared),
 *   - be the CARD all the way (the picks marked), the same card whether the page's own row or the machine's row stands there,
 *   - never be the pointer line ("Read the file ..."), and end read from the file (`data-handoff-state="read"`) or, for a queued one, delivered.
 * Case two puts the ferret at work first (a `busy` file beside the stand-in's config: it shows a working line and no prompt) and lets it go later.
 * Set `FY_LONG_PRESS_SHOTS_DIR` to keep the pictures. Every word is made up.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_LONG_PRESS_SHOTS_DIR ?? '';
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];

const WORDS = ['fern', 'rose', 'tulip', 'herb', 'moss', 'ivy', 'lily', 'sage', 'mint', 'basil', 'thyme', 'poppy'];
const choiceLabel = (q: number, k: number): string =>
  `Water the ${WORDS[k]} bed ${q + 1} first, then the next one`.slice(0, 58);
const questionOf = (q: number): string =>
  `Question ${q + 1}: which of the garden beds shall I water first when the can is only half full, and which may wait until the evening round? `
    .repeat(2)
    .slice(0, 280);
const formAction = {
  type: 'form',
  fields: [0, 1, 2].map(q => ({
    id: `f${q}`,
    type: 'one',
    label: questionOf(q),
    options: Array.from({ length: 12 }, (_, k) => ({ label: choiceLabel(q, k) })),
  })),
};
const PICKS = [1, 4, 7] as const;

type Call = (
  method: string,
  path: string,
  body?: unknown,
  ferret?: string,
) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);

const raiseForm = async (title: string, topicTitle: string, premise: string): Promise<string> => {
  const topic = await asTalk('POST', '/v1/topics', {
    topic: { title: topicTitle, premise, context: '', tabs: [] },
  });
  expect(topic.status, topic.text.slice(0, 300)).toBe(200);
  const made = await asTalk('POST', '/v1/agendas', {
    agenda: {
      title,
      topic: (JSON.parse(topic.text) as { id: string }).id,
      premise: 'The garden is almost planned.',
      context: '',
      whereWeAre: 'Waiting on you.',
      rounds: [{ action: formAction, after: 'The watering goes on.' }],
      links: { tasks: [], artifacts: [] },
    },
    urgency: 1,
  });
  expect(made.status, made.text.slice(0, 300)).toBe(200);
  return (JSON.parse(made.text) as { id: string }).id;
};

const base = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
const itemUrl = (id: string): string => `${base()}/agenda/${TALK_FERRET}/${id}`;
const chatUrl = (): string => `${base()}/ferrets/${TALK_FERRET}/chat`;

/** The stand-in's own folder: where the daemon left its credential, and where its typed.log and the busy file stand. */
const standInDir = async (): Promise<string> => {
  for (const path of await readdir(world.daemon.home, { recursive: true }))
    if (String(path).endsWith('talk-token')) return join(world.daemon.home, dirname(String(path)));
  throw new Error('the talking ferret left no folder');
};
const setBusy = async (on: boolean): Promise<void> => {
  const file = join(await standInDir(), 'busy');
  if (on) await writeFile(file, '1');
  else await rm(file, { force: true });
};
const typedLines = async (): Promise<string[]> =>
  (await readFile(join(await standInDir(), 'typed.log'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(line => line !== '');
const queuedFiles = async (): Promise<string[]> =>
  (await readdir(world.daemon.home, { recursive: true }))
    .map(String)
    .filter(path => /channel[\\/]queued-[^\\/]+\.md$/u.test(path));

const SAMPLER = `(() => {
  if (window.__lr) return;
  const log = [];
  let last = '';
  const tick = () => {
    const rows = [...document.querySelectorAll('.fy-message-user')].map(el => {
      const text = el.textContent || '';
      return {
        sid: (el.getAttribute('data-send-id') || ''),
        row: (el.getAttribute('data-send-row') || ''),
        card: el.querySelector('.fy-agenda-msg') !== null,
        pointer: /Read the (queued message )?file/.test(text),
        state: (el.querySelector('[data-handoff-state]') || {getAttribute: () => ''}).getAttribute('data-handoff-state') || '',
        picked: (text.match(/Picked/g) || []).length,
        foot: (text.match(/Sending|Queued|Held|Delivered|Replied|Not delivered/) || [''])[0] + '/' + [...el.querySelectorAll('[class*="receipt"]')].map(r => (r.getAttribute('aria-label') || r.getAttribute('data-receipt') || r.className)).join('+').slice(0, 60),
        title: (text.match(/Plan the (free|work) garden|ZQ[a-z0-9]+|Which shed colour/) || [''])[0],
        len: text.length,
        head: text.slice(0, 40),
      };
    });
    const key = JSON.stringify(rows);
    if (key !== last) { last = key; log.push({ t: Date.now(), rows }); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__lr = { log, mark: () => { window.__lr.pressed = Date.now(); window.__lr.baseline = document.querySelectorAll('.fy-message-user').length; }, pressed: 0, baseline: 0 };
})()`;

const boot = async (): Promise<void> => {
  if (shots !== '') await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 12, talk: true, board: false, daemonBinary: process.env.FY_FACE_FYD ?? '' });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.addInitScript({ content: SAMPLER });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
};

const shut = async (): Promise<void> => {
  await world?.stop();
};

const ARROW = '[data-composer-send]';
const TALLER = { width: 390, height: 844 };

/** Answer the form of `title` on its item page and press the one arrow; then go to the chat inside the same page and watch. */
const pressForm = async (id: string): Promise<void> => {
  await page.setViewportSize(TALLER);
  await page.goto(itemUrl(id));
  await page.locator('[data-agenda-form]').first().waitFor({ timeout: 60_000 });
  await sleep(1_000);
  for (const [q, pick] of PICKS.entries()) {
    // Twelve choices make a drop-down: open it with a press, then press the option.
    await page.locator(`[data-form-field="f${q}"] [role="combobox"]`).first().click();
    await page
      .getByRole('option', { name: choiceLabel(q, pick), exact: true })
      .first()
      .click();
    await sleep(300);
  }
  await sleep(300);
  expect(await page.locator('[data-form-count]').innerText()).toContain('3 of 3');
  await page.evaluate('window.__lr.mark()');
  console.log(
    `ARROWS: ${await page.locator(ARROW).count()} visible ${await page.locator(ARROW).locator('visible=true').count()}`,
  );
  await page.locator(ARROW).locator('visible=true').first().click();
};

const toChat = async (): Promise<void> => {
  await page
    .locator('button[aria-label="Close the agenda"], button[aria-label="Close"]')
    .first()
    .click({ timeout: 4_000 })
    .catch(() => page.keyboard.press('Escape'));
  await sleep(500);
  await page
    .getByRole('tab', { name: 'Chat', exact: true })
    .first()
    .click({ timeout: 4_000 })
    .catch(() => undefined);
};

interface Row {
  sid: string;
  row: string;
  card: boolean;
  pointer: boolean;
  state: string;
  picked: number;
  foot: string;
  title: string;
  len: number;
  head: string;
}
interface Sample {
  t: number;
  rows: Row[];
}
const samples = async (): Promise<{ pressed: number; log: Sample[] }> =>
  await page.evaluate(() => {
    const lr = (window as unknown as { __lr: { log: Sample[]; pressed: number } }).__lr;
    return { pressed: lr.pressed, log: lr.log };
  });

const PRESSES = Number(process.env.FY_DOUBLE_PRESSES ?? '10');

describe('the hand-over of a row: how often two rows, or none, stand for one press (a free ferret)', () => {
  beforeAll(boot);
  afterAll(shut);
  test(`${PRESSES} presses, every frame`, async () => {
    const summary: string[] = [];
    for (let n = 1; n <= PRESSES; n += 1) {
      const title = `Plan the free garden ${WORDS[n % 12]} ${n}`;
      const id = await raiseForm(
        title,
        `${WORDS[n % 12]} corner ${n}`,
        `The ${WORDS[(n + 3) % 12]} patch number ${n} wants a plan for the ${WORDS[(n + 7) % 12]} side.`,
      );
      await pressForm(id);
      await toChat();
      await page
        .waitForFunction(count => document.querySelectorAll('[data-handoff-state="read"]').length >= count, n, {
          timeout: 60_000,
        })
        .catch(() => undefined);
      await sleep(3_000);
      const lr = await page.evaluate(() => {
        const w = (window as unknown as { __lr: { log: Sample[]; pressed: number; baseline: number } }).__lr;
        return { log: w.log, pressed: w.pressed, baseline: w.baseline };
      });
      const after = lr.log.filter(sample => sample.t >= lr.pressed);
      const firstAt = after.findIndex(sample => sample.rows.length > lr.baseline);
      let doubleMs = 0;
      let gapMs = 0;
      const doubles: string[] = [];
      for (const [at, sample] of after.entries()) {
        if (firstAt < 0 || at < firstAt) continue;
        const next = after[at + 1]?.t ?? sample.t + 16;
        const lasted = next - sample.t;
        const delta = sample.rows.length - lr.baseline;
        if (delta > 1) {
          doubleMs += lasted;
          doubles.push(
            `+${sample.t - lr.pressed}ms ${lasted}ms [${sample.rows
              .slice(lr.baseline)
              .map(
                row =>
                  `${row.row || '-'}/${row.foot.split('/')[0] || '-'}/${row.state || '-'}/${row.card ? 'card' : 'words'}`,
              )
              .join(' & ')}]`,
          );
        }
        if (delta < 1) gapMs += lasted;
      }
      const line = `PRESS ${n} (rows before the press: ${lr.baseline}): first row +${firstAt < 0 ? 'NEVER' : `${(after[firstAt]?.t ?? 0) - lr.pressed}ms`}; two rows for ${doubleMs} ms${doubles.length > 0 ? ` (${doubles.join('; ')})` : ''}; no row for ${gapMs} ms; typed.log lines ${(await typedLines()).length}`;
      console.log(line);
      summary.push(line);
      // The turn ends with the ferret's own reply, so the next press meets a ferret that is free again.
      world.talk?.transcript.append(['Noted, thank you.']);
      await sleep(2_500);
    }
    const doubled = summary.filter(line => !line.includes('two rows for 0 ms')).length;
    const gapped = summary.filter(line => !line.includes('no row for 0 ms')).length;
    console.log(`DOUBLE SUMMARY: ${PRESSES} presses; with two rows ${doubled}; with no row ${gapped}`);
  });
});
