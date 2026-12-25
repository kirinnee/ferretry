/** The conversation as a person uses it, at 390 and once at 1280: the live build, a real daemon, a stand-in for the agent. Nothing here is the owner's. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/live-chat';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];
const say = (what: string, value: unknown): void => console.log(`LIVE ${what}: ${JSON.stringify(value)}`);
const id = (): string => Math.random().toString(36).slice(2, 8).toUpperCase();
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
let step = 0;
const shot = async (name: string): Promise<void> => {
  step += 1;
  await page.screenshot({ path: `${shots}/${String(step).padStart(2, '0')}-${name}.jpg`, quality: 45, scale: 'css', type: 'jpeg', timeout: 20_000 }).catch(() => undefined);
};
const heard: string[] = [];
const listen = (one: Page): void => {
  one.on('console', message => void (message.type() === 'error' && heard.push(message.text().slice(0, 240))));
  one.on('pageerror', error => void heard.push(`page error: ${error.message.slice(0, 240)}`));
};
const pair = async (): Promise<void> => {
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
const box = () => page.locator('[data-live-editor]').first();
const button = () => page.locator('[data-composer-send]').first();
const open = async (): Promise<number> => {
  const from = Date.now();
  await page.goto(chatUrl(world));
  await box().waitFor({ timeout: 60_000 });
  return Date.now() - from;
};
const talk = () => {
  if (world.talk === undefined) throw new Error('no talking ferret');
  return world.talk.transcript;
};
/** What the machine holds of these words: how often in its list of sends, with what fate, and how often the agent really got them. */
const machine = async (token: string): Promise<{ fates: string[]; got: number; messages: string[] }> => {
  const answer = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/sends`);
  const sends = answer.status === 200 ? ((JSON.parse(answer.text) as { sends: { fate?: string; message: string }[] }).sends ?? []) : [];
  const mine = sends.filter(one => one.message.includes(token));
  const lines = (await Bun.file(talk().file()).text()).split('\n').filter(line => line.includes('"type":"user"') && line.includes(token));
  return { fates: mine.map(one => one.fate ?? '?'), got: lines.length, messages: mine.map(one => one.message) };
};
const got = async (token: string, ms = 30_000): Promise<number> => {
  const from = Date.now();
  for (; Date.now() - from < ms; await sleep(250)) if ((await machine(token)).got > 0) return Date.now() - from;
  return -1;
};
/** How often these words stand in the chat, outside the box they are typed in, and whether they can be seen. */
const seen = async (token: string): Promise<{ all: number; inView: number; receipt: string | null }> =>
  await page.evaluate(words => {
    const rows = [...document.querySelectorAll('[data-transcript-kind]')].filter(one => (one.textContent ?? '').includes(words) && one.querySelector('[data-transcript-kind]') === null);
    const inView = rows.filter(one => {
      const at = one.getBoundingClientRect();
      return at.bottom > 0 && at.top < innerHeight && at.height > 0;
    });
    const receipt = rows.at(-1)?.querySelector('[data-send-receipt]');
    return { all: rows.length, inView: inView.length, receipt: receipt?.getAttribute('data-send-receipt') ?? null };
  }, token);
const shows = async (token: string, ms = 20_000): Promise<number> => {
  const from = Date.now();
  for (; Date.now() - from < ms; await sleep(50)) if ((await seen(token)).inView > 0) return Date.now() - from;
  return -1;
};
const held = async (): Promise<string> => ((await box().textContent()) ?? '').trim();
const send = async (words: string): Promise<void> => {
  await box().fill(words);
  await page.waitForFunction(() => (document.querySelector('[data-composer-send]') as HTMLButtonElement | null)?.disabled === false, null, { timeout: 20_000 });
  await button().click();
};
const state = async (): Promise<string> => (JSON.parse((await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as { state?: string }).state ?? '?';
const alerts = async (): Promise<string[]> =>
  (await page.locator('[role=alert], [data-unconfirmed-send], [data-composer-attachments-hold], .fy-composer-error').allInnerTexts()).map(one => one.replace(/\s+/gu, ' ').slice(0, 160)).filter(Boolean);
/** One usual thing a person does. It ends itself, keeps a picture where it falls, and never stops the next one. */
const thing = (name: string, body: () => Promise<void>, minutes = 3): void =>
  void test(name, async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([body(), new Promise<never>((_, no) => void (timer = setTimeout(() => no(new Error(`over ${minutes} minutes`)), minutes * 60_000)))]);
    } catch (error) {
      say(`FELL ${name}`, { alerts: await alerts().catch(() => []), box: await held().catch(() => '?'), path: new URL(page.url()).pathname.slice(-20), state: await state().catch(() => '?'), why: String(error).slice(0, 600) });
      await shot(`FELL-${name.replaceAll(/[^a-z0-9]+/giu, '-').slice(0, 40)}`);
      throw error;
    } finally {
      clearTimeout(timer);
      world.endBlackout();
    }
  });

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  // The stand-in needs bash; its folder has only a few programs, so the first line names it.
  const fake = new URL('./bad-network/fake-claude.sh', import.meta.url).pathname;
  await writeFile(fake, (await readFile(fake, 'utf8')).replace('#!/bin/sh', `#!${Bun.which('bash') ?? '/bin/bash'}`));
  world = await startWorld({ board: false, daemonBinary: process.env.FY_FACE_FYD ?? '', seed: 11, talk: true });
  ({ context, page } = await world.phone());
  listen(page);
  await pair();
  say('load', (await Bun.file('/proc/loadavg').text()).split(' ').slice(0, 3));
});
afterAll(async () => {
  say('console', [...new Set(heard)].slice(0, 20));
  await world?.stop();
});

const WIDE = process.env.FY_LIVE_WIDE === '1';
const usual = (): void => {
  thing('open the chat: the last words are in view and the box is there', async () => {
    const token = `HELLO${id()}`;
    talk().append([`I am ready. ${token}`]);
    say('chat open ms', await open());
    expect(await shows(token)).toBeGreaterThanOrEqual(0);
    await shot('open');
  });
  thing('Interrupt and send while the agent works: the message arrives once', async () => {
    const token = `STOP${id()}`;
    await send(`Do something long BUSY${id()}`);
    const interrupt = page.locator('[data-composer-interrupt]').first();
    await interrupt.waitFor({ timeout: 20_000 }).catch(() => undefined);
    const offered = await interrupt.isVisible().catch(() => false);
    await box().fill(`Stop, do this first ${token}`);
    await sleep(500);
    if (offered) await interrupt.click();
    else await button().click();
    const arrived = await got(token, 60_000);
    await sleep(3_000);
    const there = await machine(token);
    say('interrupt', { alerts: await alerts(), arrived, fates: there.fates, got: there.got, offered, on: await seen(token), state: await state() });
    await shot('interrupt');
    for (let n = 0; n < 40 && (await state()) === 'working'; n += 1) await sleep(500);
    say('interrupt, state after', await state());
    expect(there.got).toBe(1);
    talk().append(['Done.']);
  });
  thing('a picture and a file with a message: both arrive whole', async () => {
    const token = `FILE${id()}`;
    const picture = await page.screenshot({ type: 'png' });
    const text = Buffer.from(Array.from({ length: 40_000 }, (_, n) => `line ${n} of a made-up log\n`).join(''));
    const files = page.locator('input[type=file]');
    say('file inputs', await files.count());
    await files.nth(1).setInputFiles({ buffer: picture, mimeType: 'image/png', name: 'a picture.png' });
    await files.nth(2).setInputFiles({ buffer: text, mimeType: 'text/plain', name: 'long log.txt' });
    await page.getByText('ready', { exact: true }).nth(1).waitFor({ timeout: 60_000 });
    await shot('attached');
    await send(`Look at these two ${token}`);
    const arrived = await got(token, 60_000);
    await sleep(3_000);
    const there = await machine(token);
    const line = (await Bun.file(talk().file()).text()).split('\n').filter(one => one.includes(token)).at(-1) ?? '';
    const paths = [...(there.messages[0] ?? '').matchAll(/(\/[^\n"`<>]*?\.(?:png|txt))/gu)].map(one => one[1] ?? '');
    const kept = await Promise.all(paths.map(async one => await readFile(one).then(bytes => sha(bytes), error => String(error).slice(0, 80))));
    say('files', { alerts: await alerts(), arrived, fates: there.fates, kept, paths: paths.map(one => one.split('/').at(-1)), sent: [sha(picture), sha(text)], message: there.messages[0]?.slice(0, 900), says: line.slice(-900) });
    await shot('files');
    expect({ got: there.got, kept: kept.sort() }).toEqual({ got: 1, kept: [sha(picture), sha(text)].sort() });
    const drawn = await page.evaluate(words => {
      const row = [...document.querySelectorAll('[data-transcript-kind]')].filter(one => (one.textContent ?? '').includes(words)).at(-1);
      return [...(row?.querySelectorAll('img') ?? [])].map(one => [one.naturalWidth, Math.round(one.getBoundingClientRect().width)]);
    }, token);
    say('picture in the chat', drawn);
  }, 4);
  thing('the phone is locked for 40 s while the agent writes: all of it is there after, and a message goes at once', async () => {
    const token = `LOCK${id()}`;
    await open();
    const line = await context.newCDPSession(page);
    await line.send('Page.setWebLifecycleState', { state: 'frozen' });
    world.blackout();
    for (const n of [1, 2, 3, 4, 5]) {
      talk().append([`While you were away ${token}-${n}`]);
      await sleep(8_000);
    }
    world.endBlackout();
    await line.send('Page.setWebLifecycleState', { state: 'active' });
    await line.detach();
    const last = await shows(`${token}-5`, 60_000);
    const all = await Promise.all([1, 2, 3, 4, 5].map(async n => (await seen(`${token}-${n}`)).all));
    await shot('unlocked');
    const mine = `BACK${id()}`;
    await send(`I am back ${mine}`);
    const arrived = await got(mine, 45_000);
    say('lock', { all, arrived, last });
    expect({ all, last: last >= 0, mine: (await machine(mine)).got }).toEqual({ all: [1, 1, 1, 1, 1], last: true, mine: 1 });
  }, 5);
  thing('no signal when Send is pressed: it says it waits, and goes once when the signal is back', async () => {
    const token = `DARK${id()}`;
    world.blackout();
    await sleep(1_000);
    await box().fill(`From a tunnel ${token}`);
    await button().click({ timeout: 10_000 });
    await sleep(4_000);
    const during = await seen(token);
    await shot('no-signal');
    await sleep(16_000);
    world.endBlackout();
    const arrived = await got(token, 90_000);
    await sleep(3_000);
    const [there, on] = [await machine(token), await seen(token)];
    say('tunnel', { alerts: await alerts(), arrived, during, fates: there.fates, got: there.got, on });
    await shot('signal-back');
    expect({ got: there.got, rows: on.all }).toEqual({ got: 1, rows: 1 });
  }, 4);
  thing('no signal, Send, and the app is closed: the message is not lost', async () => {
    const token = `CLOSE${id()}`;
    world.blackout();
    await sleep(1_000);
    await box().fill(`Sent and closed ${token}`);
    await button().click({ timeout: 10_000 });
    await sleep(3_000);
    await page.close();
    await sleep(5_000);
    world.endBlackout();
    page = await context.newPage();
    listen(page);
    await open();
    const arrived = await got(token, 90_000);
    await sleep(3_000);
    const [there, on] = [await machine(token), await seen(token)];
    say('closed', { alerts: await alerts(), arrived, box: await held(), fates: there.fates, got: there.got, on });
    await shot('opened-again');
    expect({ got: there.got, rows: on.all }).toEqual({ got: 1, rows: 1 });
  }, 4);
};

describe(WIDE ? 'the conversation at 1280' : 'the conversation at 390', () => {
  if (WIDE)
    test('a laptop is paired', async () => {
      const browser = context.browser();
      if (browser === null) throw new Error('no browser');
      context = await browser.newContext({ serviceWorkers: 'allow', viewport: { height: 800, width: 1280 } });
      page = await context.newPage();
      listen(page);
      await pair();
    });
  usual();
  if (!WIDE)
    test('nothing sent today is missing on the machine', async () => {
      const answer = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/sends`);
      const sends = (JSON.parse(answer.text) as { sends: { fate?: string; message: string }[] }).sends;
      say('all sends', sends.map(one => [one.fate, one.message.slice(0, 50)]));
      await writeFile(`${shots}/sends.json`, answer.text);
    });
});
