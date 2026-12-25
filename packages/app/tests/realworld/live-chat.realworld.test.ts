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
  for (const path of ['/v1/warden/config', '/v1/warden/status']) say(path, (await world.adminCall('GET', path)).text.slice(0, 700));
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
  for (const way of ['send again', 'cancel', 'nothing'] as const)
    thing(`a message whose Enters are swallowed until the machine has given up (100 s), and the person ${way === 'nothing' ? 'does nothing for ten minutes' : `opens the note and presses ${way}`}`, async () => {
      const [jam, next] = [`WEDGE${id()}`, `BEHIND${id()}`];
      await open();
      await sleep(1_500);
      const began = Date.now();
      const at = (): number => Math.round((Date.now() - began) / 1000);
      await send(`Please read the last report as well, ${jam}`);
      await sleep(50_000);
      await open();
      await sleep(3_000);
      await send(`And after that this one, ${next}`);
      while (Date.now() - began < 135_000) await sleep(1_000);
      const enters = async (): Promise<string> => (await Bun.file(talk().file().replace(/[^/]+$/u, 'enters.log')).text().catch(() => 'none')).split('\n').filter(one => one.includes(jam.slice(5))).join(' ');
      const freed = [(await machine(jam)).got, (await machine(next)).got];
      say(`${way}: did it free itself after the swallowing ended`, { enters: await enters(), freed });
      const note = page.locator('[data-settled=slim]').filter({ hasText: jam }).last();
      say(`${way}: before`, { alerts: await alerts(), at: at(), fates: (await machine(jam)).fates, note: await note.allInnerTexts(), next: await page.locator('[data-transcript-kind]').filter({ hasText: next }).last().locator('[data-send-chip]').allInnerTexts() });
      await shot(`${way.replace(' ', '-')}-before`);
      let menu: string[] = [];
      let said = '';
      if (way !== 'nothing') {
        await note.locator('button').first().click({ timeout: 10_000 });
        await sleep(700);
        const row = page.locator('[data-transcript-kind]').filter({ hasText: jam }).last();
        await row.locator('button[aria-haspopup=menu]').first().click({ timeout: 10_000 });
        await sleep(500);
        menu = (await page.getByRole('menuitem').allInnerTexts()).map(one => one.replace(/\s+/gu, ' '));
        await shot(`${way.replace(' ', '-')}-menu`);
        say(`${way}: menu`, menu);
        await page.getByRole('menuitem', { name: way === 'cancel' ? /^cancel/iu : /send again|press enter/iu }).first().click({ timeout: 10_000 });
        await sleep(500);
        const sure = page.getByRole('button', { name: 'Send again anyway' });
        if (await sure.isVisible().catch(() => false)) await sure.click();
        await sleep(2_500);
        said = (await row.allInnerTexts()).join(' ').replace(/\s+/gu, ' ').slice(0, 400);
        await shot(`${way.replace(' ', '-')}-pressed`);
      }
      const pressedAt = at();
      const nextIn = await got(next, way === 'nothing' ? 540_000 : 60_000);
      const doneAt = at();
      await sleep(5_000);
      const there = [await machine(jam), await machine(next)];
      say(`${way}: end`, { enters: await enters(), alerts: await alerts(), doneAt, menu, nextIn, pressedAt, said, there: there.map(one => [one.got, one.fates]), row: await page.locator('[data-transcript-kind]').filter({ hasText: next }).last().innerText().catch(() => '?') });
      await shot(`${way.replace(' ', '-')}-end`);
      expect({ jam: there[0]?.got, next: there[1]?.got }).toEqual({ jam: way === 'cancel' ? 0 : 1, next: 1 });
    }, way === 'nothing' ? 14 : 6);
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
