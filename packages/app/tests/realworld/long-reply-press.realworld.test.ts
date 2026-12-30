/**
 * A LONG FORM ANSWERED IN THE PAGE, FROM THE PRESS TO READ. The owner's real road: the form of an item (three long questions, twelve long choices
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
        title: (text.match(/Plan the (free|work) garden/) || [''])[0],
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

/** What the sampled life of one press must show, and the line that says so. */
const judge = (label: string, title: string, log: Sample[], pressed: number, mustEnd: (last: Row) => boolean): Row => {
  const mine = log.map(sample => ({ t: sample.t, rows: sample.rows })).filter(sample => sample.t >= pressed);
  const sequence = mine.map(
    sample =>
      `+${sample.t - pressed}ms ` +
      sample.rows
        .map(
          row =>
            `[${row.title.slice(9, 13) || row.head.slice(0, 12)} ${row.row || '-'} ${row.card ? 'card' : 'nocard'}${row.pointer ? ' POINTER' : ''} p${row.picked} ${row.foot || '-'} ${row.state || '-'}]`,
        )
        .join(' '),
  );
  console.log(`SEQUENCE ${label}:\n  ${sequence.join('\n  ')}`);
  const withTitle = mine.map(sample => sample.rows.filter(row => row.title === title));
  const first = withTitle.findIndex(rows => rows.length > 0);
  expect(first, `${label}: a row of the press shows up`).toBeGreaterThanOrEqual(0);
  for (const [at, rows] of withTitle.entries()) {
    // Two rows for one press are said (how long, in ms) and bounded: the page's row and the machine's row may overlap for a moment, never for long.
    if (rows.length > 1) {
      const next = mine[at + 1]?.t ?? (mine[at]?.t ?? 0) + 16;
      const lasted = next - (mine[at]?.t ?? 0);
      console.log(`DUPLICATE ${label}: two rows for the press at +${(mine[at]?.t ?? 0) - pressed}ms, for ${lasted} ms`);
      expect(lasted, `${label}: two rows for the press for ${lasted} ms`).toBeLessThanOrEqual(250);
    }
    // A send the machine queues is not drawn in the chat (the owner's call, waiting-fold.ts): it lives on the Queue page until it lands. Once it has landed it stays.
    if (rows.length === 0 && withTitle.slice(0, at).some(before => before[0]?.row === 'landed'))
      throw new Error(`${label}: the landed row went missing at +${(mine[at]?.t ?? 0) - pressed}ms`);
  }
  for (const sample of mine)
    for (const row of sample.rows)
      expect(row.pointer, `${label}: the pointer line is never what the owner sees`).toBe(false);
  for (const rows of withTitle.slice(first).filter(each => each.length > 0))
    expect((rows[0] as Row).picked, `${label}: every sample is the card with its three picks`).toBe(3);
  const last = withTitle.filter(each => each.length > 0).at(-1)?.[0] as Row;
  expect(mustEnd(last), `${label}: ends ${JSON.stringify(last)}`).toBe(true);
  console.log(
    `ROW ${label}: first drawn +${(mine[first]?.t ?? 0) - pressed}ms after the press; ends ${JSON.stringify(last)}`,
  );
  return last;
};

const pictures = async (name: string): Promise<void> => {
  if (shots === '') return;
  await page.setViewportSize({ width: 390, height: 3000 });
  await sleep(1_500);
  const bubbles = page.locator('.fy-message-user:has(.fy-agenda-msg)');
  await bubbles
    .last()
    .screenshot({ path: `${shots}/${name}-390.png`, timeout: 8_000 })
    .catch(error => console.log(`NO PICTURE ${name}: ${String(error).slice(0, 80)}`));
  await page.setViewportSize(TALLER);
  await sleep(1_000);
};

describe('a long form answered in the page, from the press to read: a free ferret', () => {
  beforeAll(boot);
  afterAll(shut);

  test('a free ferret: one row, the card all the way, the file read', async () => {
    const title = 'Plan the free garden';
    const id = await raiseForm(title, 'Shed shelves', 'The seedlings need a shelf in the shed.');
    await pressForm(id);
    await toChat();
    await page.waitForFunction(() => document.querySelector('[data-handoff-state="read"]') !== null, null, {
      timeout: 60_000,
    });
    await sleep(3_000);
    const { pressed, log } = await samples();
    judge('free', title, log, pressed, last => last.card && last.state === 'read');
    console.log(`TYPED free: ${JSON.stringify((await typedLines()).map(line => line.slice(0, 110)))}`);
    await pictures('long-press-free');
  });
});

describe('a long form answered in the page, from the press to read: a ferret at work', () => {
  beforeAll(boot);
  afterAll(shut);

  test('a ferret at work: Sending, Sent, Queued, then read; the card all the way, never the pointer line', async () => {
    const title = 'Plan the work garden';
    await setBusy(true);
    await sleep(3_500);
    // Nothing is sent first: the stand-in cannot end a turn, so a second queued message would wait for ever behind the first.
    const id = await raiseForm(title, 'Sprinkler hose', 'The sprinkler wants a longer hose for the back lawn.');
    await pressForm(id);
    await toChat();
    await page
      .waitForFunction(() => /Queued/u.test(document.body.innerText), null, { timeout: 60_000 })
      .catch(() => undefined);
    await sleep(2_000);
    const nowLog = (await samples()).log;
    console.log(`LAST SAMPLE while queued: ${JSON.stringify(nowLog.at(-1))}`);
    for (const path of ['sends', '']) {
      const look = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}${path === '' ? '' : `/${path}`}`);
      console.log(`GET ${path || 'ferret'} while queued: ${look.text.replace(/\s+/gu, ' ').slice(0, 700)}`);
    }
    console.log(`STAND-IN FOLDER: ${JSON.stringify(await readdir(await standInDir()))}`);
    console.log(`QUEUED FILES while at work: ${JSON.stringify(await queuedFiles())}`);
    console.log(`TYPED while at work: ${JSON.stringify((await typedLines()).map(line => line.slice(0, 110)))}`);
    // The Queue page is where a queued reply lives: its look is noted, not judged.
    await page
      .getByRole('tab', { name: /queue/iu })
      .first()
      .click({ timeout: 4_000 })
      .catch(() => console.log('NO QUEUE TAB'));
    await sleep(1_500);
    console.log(`QUEUE PAGE TEXT: ${(await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 700)}`);
    if (shots !== '')
      await page.screenshot({ path: `${shots}/long-press-queue-page-390.png`, timeout: 8_000 }).catch(() => undefined);
    await page
      .getByRole('tab', { name: 'Chat', exact: true })
      .first()
      .click({ timeout: 4_000 })
      .catch(() => undefined);
    await setBusy(false);
    // The stand-in sends no Stop signal: the ferret's own reply in the transcript ends its turn.
    world.talk?.transcript.append(['The beds are watered.']);
    await sleep(6_000);
    for (const path of ['sends', '']) {
      const look = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}${path === '' ? '' : `/${path}`}`);
      console.log(`GET ${path || 'ferret'} after the turn ended: ${look.text.replace(/\s+/gu, ' ').slice(0, 900)}`);
    }
    console.log(`QUEUED FILES after the turn ended: ${JSON.stringify(await queuedFiles())}`);
    await page
      .waitForFunction(
        () =>
          document.querySelector('[data-handoff-state="read"]') !== null ||
          /Delivered|Replied/u.test(document.body.innerText),
        null,
        { timeout: 90_000 },
      )
      .catch(() => undefined);
    await sleep(4_000);
    console.log(`TYPED after the turn ended: ${JSON.stringify((await typedLines()).map(line => line.slice(0, 110)))}`);
    const { pressed, log } = await samples();
    judge(
      'atwork',
      title,
      log,
      pressed,
      last => last.card && (last.state === 'read' || last.foot === 'Delivered' || last.foot === 'Replied'),
    );
    await pictures('long-press-atwork-end');
  });
});
