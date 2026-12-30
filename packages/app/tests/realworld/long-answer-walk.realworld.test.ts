/**
 * THE WALK OF A LONG ANSWER AT A FERRET AT WORK: the answer is typed at once, read once, drawn all the way, and nothing comes a second time when the ferret rests. Compiled daemon, real Chrome, the talking ferret (a stand-in that can be put at work by a file named busy). Every word is made up.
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
/** The whole walk (five cases, 75 s of rest each) is for a person or a manual run: FY_LONG_WALKS=1. The night runs only the case below. */
const full = process.env.FY_LONG_WALKS === '1';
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
  await editor.waitFor({ state: 'visible', timeout: 45_000 });
  await editor.click({ timeout: 30_000 });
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
    .click({ timeout: 30_000 });
};

/** One message typed into the chat's own box and sent, while the page is already on the chat. */
const typeAndSend = async (text: string): Promise<void> => {
  const editor = page.locator('[data-live-editor]:visible').last();
  await editor.click({ timeout: 30_000 });
  await page.keyboard.insertText(text);
  await sleep(400);
  await editor
    .locator('xpath=ancestor::*[.//*[@data-composer-send]][1]')
    .locator('[data-composer-send]')
    .first()
    .click({ timeout: 30_000 });
};

const machineSays = async (label: string): Promise<void> => {
  for (const path of ['', '/sends', '/queue']) {
    const look = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}${path}`);
    console.log(
      `MACHINE ${label} GET${path || ' ferret'}: ${look.text.replace(/\s+/gu, ' ').slice(0, path === '' ? 260 : 900)}`,
    );
  }
  // The ledger file's LAST line per send (the fate, whether it was typed, how the queue proved it), without the words.
  const ledger = await readFile(
    join(world.daemon.home, 'state', 'conversation', TALK_FERRET, 'sends.jsonl'),
    'utf8',
  ).catch(() => '');
  const lastOf = new Map<string, Record<string, unknown>>();
  for (const line of ledger.split('\n')) {
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (typeof row.sendId === 'string') lastOf.set(row.sendId, row);
    } catch {
      /* a line that is not JSON */
    }
  }
  for (const [id, row] of lastOf) {
    const { message: _words, ...rest } = row;
    console.log(`MACHINE ${label} LEDGER LAST LINE of ${id.slice(-10)}: ${JSON.stringify(rest).slice(0, 700)}`);
  }
  // The pane itself: what the stand-in's screen shows now.
  const socket = join(world.daemon.home, 'state', 'terminals', 'tmux.sock');
  const panes = Bun.spawnSync(['tmux', '-S', socket, 'list-panes', '-a', '-F', '#{pane_id}'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  for (const pane of new TextDecoder()
    .decode(panes.stdout)
    .split('\n')
    .filter(each => each !== '')) {
    const shot = Bun.spawnSync(['tmux', '-S', socket, 'capture-pane', '-p', '-t', pane], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    console.log(
      `MACHINE ${label} PANE ${pane}: ${JSON.stringify(
        new TextDecoder()
          .decode(shot.stdout)
          .split('\n')
          .filter(each => each.trim() !== '')
          .slice(-8),
      )}`,
    );
  }
  const lines: string[] = [];
  for (const entry of await readdir(world.daemon.home, { recursive: true })) {
    if (!/\.(log|jsonl)$/u.test(String(entry)) || /projects|transcript/u.test(String(entry))) continue;
    const text = await readFile(join(world.daemon.home, String(entry)), 'utf8').catch(() => '');
    for (const line of text.split('\n'))
      if (/queue|refus|withdr|typed|busy|working|pane/iu.test(line))
        lines.push(`${String(entry)}: ${line.slice(0, 220)}`);
  }
  console.log(`MACHINE ${label} LOG (${lines.length} lines, last 14):\n  ${lines.slice(-14).join('\n  ')}`);
};

interface SendFacts {
  sendId: string;
  acceptedAt: string;
  path?: string;
  withdrawn?: boolean;
  attempt?: number;
}
/** What the machine holds for the ferret's sends, without their words. */
const sendRows = async (): Promise<SendFacts[]> => {
  const look = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/sends`);
  const sends = (JSON.parse(look.text) as { sends: (SendFacts & { message?: string })[] }).sends;
  return sends.map(({ sendId, acceptedAt, path, withdrawn, attempt }) => ({
    sendId,
    acceptedAt,
    path,
    withdrawn,
    attempt,
  }));
};

/** The daemon has seen the ferret at work (a wait that follows the machine, not a clock that a loaded server can outrun). */
const untilWorking = async (): Promise<void> => {
  for (let tries = 0; tries < 60; tries += 1) {
    const look = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`);
    if ((JSON.parse(look.text) as { state?: string }).state === 'working') break;
    await sleep(500);
  }
  await sleep(1_000);
};

const rowsNow = async (): Promise<Row[]> => (await samples()).log.at(-1)?.rows ?? [];

/** Everything the walk holds for ONE press at work: typed at once, read once, the card (or the words) all the way, nothing a second time when the ferret rests. */
const walkCase = (name: 'form' | 'short item' | 'typed long' | 'typed short', fileWay: boolean) =>
  describe.skipIf(!full)(`walk at work: ${name}`, () => {
    beforeAll(boot);
    afterAll(shut);
    test('typed at once, read once, drawn all the way, nothing twice when it rests', async () => {
      await setBusy(true);
      await untilWorking();
      await press(name);
      if (name === 'typed long' || name === 'typed short')
        await page
          .getByRole('tab', { name: 'Chat', exact: true })
          .first()
          .click({ timeout: 2_000 })
          .catch(() => undefined);
      else await toChat();
      const mine = rowOfCase(name);
      // 1. While the ferret works: the answer is typed at once, one line, and (for the long ones) its file stands.
      await page.waitForFunction(
        () =>
          document.querySelector('[data-handoff-state="read"]') !== null ||
          document.querySelectorAll('.fy-message-user').length > 0,
        null,
        { timeout: 30_000 },
      );
      await sleep(12_000);
      await machineSays(`${name} at work`);
      const pressedAt = (await samples()).pressed;
      const sendsAtWork = await sendRows();
      const filesAtWork = await queuedFiles();
      console.log(
        `WALK ${name}: at work, sends ${JSON.stringify(sendsAtWork)}; queue files ${JSON.stringify(filesAtWork)}; typed.log ${JSON.stringify((await typedLines()).map(line => line.slice(0, 90)))}`,
      );
      // The answer is handed over AT ONCE (accepted within seconds of the press, never taken back), by the file for the long ones.
      expect(sendsAtWork.length, `${name}: the machine holds one row for the press`).toBe(1);
      const own = sendsAtWork[0] as SendFacts;
      expect(own.withdrawn, `${name}: never taken back`).not.toBe(true);
      expect(Date.parse(own.acceptedAt) - pressedAt, `${name}: handed over at once`).toBeLessThan(8_000);
      if (fileWay) {
        expect(own.path, `${name}: by the file`).toBe('native-file');
        expect(filesAtWork.length, `${name}: one queue file`).toBe(1);
      }
      // 2. The ferret rests; the queue would try again after a minute: nothing may come a second time.
      await setBusy(false);
      await sleep(75_000);
      await machineSays(`${name} after rest`);
      const sendsAfter = await sendRows();
      const filesAfter = await queuedFiles();
      console.log(
        `WALK ${name}: after it rested, sends ${JSON.stringify(sendsAfter)}; queue files ${JSON.stringify(filesAfter)}; typed.log ${JSON.stringify((await typedLines()).map(line => line.slice(0, 90)))}`,
      );
      expect(sendsAfter.length, `${name}: still one row`).toBe(1);
      expect((sendsAfter[0] as SendFacts).acceptedAt, `${name}: not accepted anew`).toBe(own.acceptedAt);
      expect(filesAfter, `${name}: no second file`).toEqual(filesAtWork);
      // 3. The chat: one row from the first sight to the end, never the pointer line, the card for answers.
      const { pressed, log } = await samples();
      const after = log.filter(sample => sample.t >= pressed);
      const first = after.findIndex(sample => sample.rows.some(mine));
      expect(first, `${name}: the press shows up`).toBeGreaterThanOrEqual(0);
      const timeline = after.slice(first).map(
        sample =>
          `+${sample.t - pressed}ms ${
            sample.rows
              .filter(mine)
              .map(
                row =>
                  `${row.row || '-'} ${row.card ? 'card' : 'words'} ${row.foot.split('/')[0] || '-'} ${row.state || '-'}`,
              )
              .join(' & ') || 'NONE'
          }`,
      );
      console.log(`WALK ${name} CHAT:\n  ${timeline.join('\n  ')}`);
      for (const sample of after.slice(first)) {
        const own = sample.rows.filter(mine);
        expect(own.length, `${name}: one row at +${sample.t - pressed}ms`).toBe(1);
        expect((own[0] as Row).pointer, `${name}: never the pointer line`).toBe(false);
        if (name === 'form') expect((own[0] as Row).card, `${name}: the card all the way`).toBe(true);
      }
      expect((await rowsNow()).filter(mine).length, `${name}: one row at the end`).toBe(1);
    });
  });

walkCase('form', true);
walkCase('short item', false);
walkCase('typed long', true);
walkCase('typed short', false);

describe.skipIf(!full)('walk at work: a flurry with a long answer in front', () => {
  beforeAll(boot);
  afterAll(shut);
  test('the answer, then two typed words: each its own row, the turn not twice', async () => {
    await setBusy(true);
    await untilWorking();
    await press('form');
    await toChat();
    await sleep(6_000);
    await typeAndSend('ZQaaaa first word about the shelves');
    await sleep(800);
    await typeAndSend('ZQbbbb second word about the ladders');
    await sleep(6_000);
    console.log(
      `WALK flurry: typed while at work ${JSON.stringify((await typedLines()).map(line => line.slice(0, 100)))}; queue files ${JSON.stringify(await queuedFiles())}`,
    );
    await setBusy(false);
    await sleep(75_000);
    const typed = await typedLines();
    console.log(
      `WALK flurry: typed after it rested ${JSON.stringify(typed.map(line => line.slice(0, 120)))}; queue files ${JSON.stringify(await queuedFiles())}`,
    );
    const rows = await rowsNow();
    console.log(
      `WALK flurry ROWS at the end: ${JSON.stringify(rows.map(row => ({ head: row.head.slice(0, 24), row: row.row, card: row.card, pointer: row.pointer, len: row.len })))}`,
    );
    const text = (await page.locator('.fy-message-user').allInnerTexts()).join(' | ');
    expect(rows.filter(row => row.pointer).length, 'no pointer line').toBe(0);
    expect(rows.filter(row => row.card).length, 'the answer: one card').toBe(1);
    expect((text.match(/ZQaaaa/gu) ?? []).length, 'first word: once').toBe(1);
    expect((text.match(/ZQbbbb/gu) ?? []).length, 'second word: once').toBe(1);
  });
});

/** The night's share, one world and about two minutes: the form of three questions, then a long typed message, each at a ferret at work. */
describe('at work: the form and a long typed message, in one world', () => {
  beforeAll(boot);
  afterAll(shut);
  test('each is handed over at once, typed once, and is one row from the press to the end', async () => {
    for (const name of ['form', 'typed long'] as const) {
      await setBusy(true);
      await untilWorking();
      const typedBefore = (await typedLines()).length;
      const sendsBefore = (await sendRows()).length;
      const filesBefore = (await queuedFiles()).length;
      await press(name);
      if (name === 'typed long')
        await page
          .getByRole('tab', { name: 'Chat', exact: true })
          .first()
          .click({ timeout: 10_000 })
          .catch(() => undefined);
      else await toChat();
      await sleep(10_000);
      const { pressed, log } = await samples();
      const sends = await sendRows();
      expect(sends.length, `${name}: the machine holds one row more`).toBe(sendsBefore + 1);
      const own = sends.at(-1) as SendFacts;
      expect(own.withdrawn, `${name}: never taken back`).not.toBe(true);
      expect(own.path, `${name}: by the file`).toBe('native-file');
      expect(Date.parse(own.acceptedAt) - pressed, `${name}: handed over at once`).toBeLessThan(8_000);
      expect((await queuedFiles()).length, `${name}: one queue file more`).toBe(filesBefore + 1);
      expect((await typedLines()).length, `${name}: typed once, at work`).toBe(typedBefore + 1);
      const mine = rowOfCase(name);
      const after = log.filter(sample => sample.t >= pressed);
      const first = after.findIndex(sample => sample.rows.some(mine));
      expect(first, `${name}: the press shows up`).toBeGreaterThanOrEqual(0);
      for (const sample of after.slice(first)) {
        const rows = sample.rows.filter(mine);
        expect(rows.length, `${name}: one row at +${sample.t - pressed}ms`).toBe(1);
        expect((rows[0] as Row).pointer, `${name}: never the pointer line`).toBe(false);
        if (name === 'form') expect((rows[0] as Row).card, `${name}: the card all the way`).toBe(true);
      }
      // The ferret rests: nothing is typed a second time (the one-minute try again is the full walk's).
      await setBusy(false);
      await sleep(5_000);
      expect((await typedLines()).length, `${name}: nothing a second time`).toBe(typedBefore + 1);
      world.talk?.transcript.append(['Noted, thank you.']);
      await sleep(2_000);
    }
  });
});
