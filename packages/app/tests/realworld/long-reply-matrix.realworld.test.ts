/**
 * THE MATRIX OF THE VANISHING ROW: short item, long form, long typed text and short typed text, each pressed while the ferret is AT WORK (the first thing queued). Observation only: every case prints its row timeline and the answers of the sends and queue routes every 250 ms from the press.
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
  window.__lr = { log, mark: () => { window.__lr.pressed = Date.now(); }, pressed: 0 };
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

const pick = (object: Record<string, unknown>, keys: readonly string[]): string =>
  keys
    .map(key => {
      const value = object[key];
      const shown =
        typeof value === 'string'
          ? key.toLowerCase().includes('id')
            ? value.slice(-8)
            : value.slice(11, 23)
          : JSON.stringify(value);
      return `${key}=${shown ?? '-'}`;
    })
    .join(' ');
const firstArray = (json: unknown): Record<string, unknown>[] => {
  if (Array.isArray(json)) return json as Record<string, unknown>[];
  if (typeof json === 'object' && json !== null)
    for (const value of Object.values(json)) if (Array.isArray(value)) return value as Record<string, unknown>[];
  return [];
};
const brief = (text: string, keys: readonly string[]): string => {
  try {
    return `[${firstArray(JSON.parse(text))
      .map(each => pick(each, keys))
      .join(' | ')}]`;
  } catch {
    return text.replace(/\s+/gu, ' ').slice(0, 200);
  }
};
const SEND_KEYS = ['sendId', 'fate', 'withdrawn', 'acceptedAt', 'attempt', 'path', 'turn'] as const;
const QUEUE_KEYS = ['id', 'state', 'waitReason', 'stateAt'] as const;
/** The machine's own answers about the ferret's sends and its queue, every 500 ms, as clock times; with what the stand-in has typed. */
const poll = async (ms: number): Promise<{ at: number; sends: string; queue: string; typed: number }[]> => {
  const out: { at: number; sends: string; queue: string; typed: number }[] = [];
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    const sends = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/sends`);
    const queue = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/queue`);
    out.push({
      at: Date.now(),
      sends: brief(sends.text, SEND_KEYS),
      queue: brief(queue.text, QUEUE_KEYS),
      typed: (await typedLines()).length,
    });
    await sleep(500);
  }
  return out;
};

const rowOfCase = (name: string): ((row: Row) => boolean) => {
  if (name === 'short item') return row => row.title.startsWith('Which shed');
  if (name === 'form') return row => row.title.startsWith('Plan the');
  return row => row.title.startsWith('ZQ');
};

const LONG_TYPED = (token: string): string[] =>
  Array.from({ length: 11 }, (_, at) =>
    at === 0
      ? `${token} first the fern bed, then the rose bed, then the tulip bed, and last of all the herb bed near the shed door`
      : `Line ${at + 1}: the can is half full, so water the ${WORDS[at]} bed first and let the ${WORDS[(at + 3) % 12]} bed wait until the evening round, then rest`.padEnd(
          262,
          ' and so on',
        ),
  );
const textOf = (name: string, token: string): string[] => {
  if (name === 'typed long') return LONG_TYPED(token);
  if (name === 'typed one line')
    return [`${token} ${'water the fern bed first and let the rose bed wait, '.repeat(60)}`.slice(0, 2946)];
  if (name === 'typed 11 short lines')
    return Array.from({ length: 11 }, (_, at) => `${at === 0 ? token : 'Line'} ${at + 1}: water the fern bed`);
  return [`${token} a short word about the shelves`];
};

const press = async (name: string): Promise<void> => {
  if (name === 'short item') {
    const topic = await asTalk('POST', '/v1/topics', {
      topic: { title: 'Shed door', premise: 'The shed door wants a new coat of paint.', context: '', tabs: [] },
    });
    const made = await asTalk('POST', '/v1/agendas', {
      agenda: {
        title: 'Which shed colour',
        topic: (JSON.parse(topic.text) as { id: string }).id,
        premise: 'The door is old.',
        context: '',
        whereWeAre: 'Waiting on you.',
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'green', label: 'Green' },
                { id: 'blue', label: 'Blue' },
              ],
              recommended: 'green',
              why: 'It is the colour of the garden.',
            },
            after: 'Then I paint.',
          },
        ],
        links: { tasks: [], artifacts: [] },
      },
      urgency: 1,
    });
    expect(made.status, made.text.slice(0, 300)).toBe(200);
    await page.setViewportSize(TALLER);
    await page.goto(itemUrl((JSON.parse(made.text) as { id: string }).id));
    await page.locator('button:has-text("Green")').first().waitFor({ timeout: 60_000 });
    await sleep(1_000);
    await page.evaluate('window.__lr.mark()');
    await page.locator('button:has-text("Green")').first().click();
    return;
  }
  if (name === 'form') {
    await pressForm(
      await raiseForm('Plan the work garden', 'Sprinkler hose', 'The sprinkler wants a longer hose for the back lawn.'),
    );
    return;
  }
  // Typed in the chat's own box.
  await page.setViewportSize(TALLER);
  await page.goto(chatUrl());
  await page
    .getByText('Write to the chat', { exact: true })
    .first()
    .click({ timeout: 4_000 })
    .catch(() => undefined);
  await sleep(1_500);
  const editor = page.locator('[data-live-editor]:visible').last();
  await editor.click({ timeout: 8_000 });
  const token = `ZQ${Math.random().toString(36).slice(2, 7)}`;
  const lines = textOf(name, token);
  for (const [at, line] of lines.entries()) {
    if (at > 0) await page.keyboard.press('Shift+Enter');
    await page.keyboard.insertText(line);
  }
  console.log(`TYPED TEXT ${name}: ${lines.join('\n').length} letters, ${lines.length} lines`);
  await sleep(500);
  await page.evaluate('window.__lr.mark()');
  await editor
    .locator('xpath=ancestor::*[.//*[@data-composer-send]][1]')
    .locator('[data-composer-send]')
    .first()
    .click({ timeout: 8_000 });
};

for (const name of [
  'short item',
  'form',
  'typed long',
  'typed short',
  'typed one line',
  'typed 11 short lines',
] as const)
  describe(`matrix at work: ${name}`, () => {
    beforeAll(boot);
    afterAll(shut);
    test('what the chat and the machine say from the press on', async () => {
      await setBusy(true);
      await sleep(3_500);
      const polling = poll(75_000);
      // The press starts the polling clock too: the first looks are a little before it.
      await press(name);
      if (name !== 'short item' && name !== 'form')
        await page
          .getByRole('tab', { name: 'Chat', exact: true })
          .first()
          .click({ timeout: 2_000 })
          .catch(() => undefined);
      else await toChat();
      const looks = await polling;
      await sleep(1_000);
      const { pressed, log } = await samples();
      const mine = rowOfCase(name);
      const lines = log
        .filter(sample => sample.t >= pressed - 1_000)
        .map(
          sample =>
            `  +${sample.t - pressed}ms ${sample.rows.length} row(s): ` +
            sample.rows
              .map(
                row =>
                  `[${mine(row) ? 'THE-PRESS' : row.head.slice(0, 10)} ${row.row || '-'} ${row.foot.split('/')[0] || '-'} ${row.len}ch]`,
              )
              .join(' '),
        );
      console.log(`MATRIX ${name} CHAT:\n${lines.join('\n')}`);
      const changes = looks.filter(
        (look, at) =>
          at === 0 ||
          `${look.sends}${look.queue}${look.typed}` !==
            `${looks[at - 1]?.sends}${looks[at - 1]?.queue}${looks[at - 1]?.typed}`,
      );
      console.log(
        `MATRIX ${name} MACHINE (every change of the answers):\n${changes.map(look => `  +${look.at - pressed}ms sends=${look.sends} queue=${look.queue} typed.log lines=${look.typed}`).join('\n')}`,
      );
      for (const mark of [1_000, 3_000, 10_000, 65_000]) {
        const near = looks.reduce(
          (best, look) => (Math.abs(look.at - pressed - mark) < Math.abs(best.at - pressed - mark) ? look : best),
          looks[0] as (typeof looks)[number],
        );
        console.log(
          `MATRIX ${name} AT +${mark / 1000}s (look at +${near.at - pressed}ms): sends=${near.sends} queue=${near.queue} typed.log lines=${near.typed}`,
        );
      }
      console.log(`MATRIX ${name} TYPED.LOG: ${JSON.stringify((await typedLines()).map(line => line.slice(0, 90)))}`);
      console.log(`MATRIX ${name} QUEUED FILES: ${JSON.stringify(await queuedFiles())}`);
      const seen = log.filter(sample => sample.t >= pressed).flatMap(sample => sample.rows.filter(mine));
      const lastRows = log.at(-1)?.rows.filter(mine) ?? [];
      console.log(`MATRIX ${name} RESULT: row drawn ${seen.length > 0}, still drawn at the end ${lastRows.length > 0}`);
    });
  });
