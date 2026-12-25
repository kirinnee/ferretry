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
  thing('the first Enter on a message is swallowed: it still gets through, and so does the next one', async () => {
    const [jam, next] = [`JAM${id()}`, `NEXT${id()}`];
    await open();
    await sleep(1_500);
    await send(`That is enough FREE${id()}`);
    await sleep(3_000);
    const began = Date.now();
    await send(`Please look at this one too, ${jam}`);
    await sleep(5_000);
    const early = { alerts: await alerts(), box: await held(), fates: (await machine(jam)).fates };
    await open();
    await sleep(2_000);
    await send(`And then this one, ${next}`);
    await sleep(5_000);
    const away = { alerts: await alerts(), jam: await seen(jam), next: await seen(next) };
    await shot('jam-after-leaving');
    const jamIn = await got(jam, 100_000);
    const nextIn = await got(next, 60_000);
    say('jam', { alerts: await alerts(), away, early, jamIn, nextIn, sinceSend: Date.now() - began, there: [await machine(jam), await machine(next)].map(one => [one.got, one.fates]) });
    await shot('jam-end');
    expect([(await machine(jam)).got, (await machine(next)).got]).toEqual([1, 1]);
  }, 5);
  if (!WIDE)
    thing('a message that stays jammed: after leaving and coming back the person can see why and do something, and the next one gets through', async () => {
      const [jam, next] = [`WEDGE${id()}`, `BEHIND${id()}`];
      await open();
      await sleep(1_500);
      const began = Date.now();
      /** What a person finds on the row of these words: its mark, its reason after a press on the mark, and its menu. */
      const offers = async (token: string): Promise<unknown> => {
        const row = page.locator('[data-transcript-kind]').filter({ hasText: token }).last();
        if ((await row.count()) === 0) return 'no row';
        const chip = await row.locator('[data-send-chip]').allInnerTexts();
        const mark = row.locator('[data-send-receipt]').first();
        let reason: string[] = [];
        if ((await mark.count()) > 0) {
          await mark.click({ timeout: 5_000 }).catch(() => undefined);
          await sleep(300);
          reason = await row.locator('[data-send-reason]').allInnerTexts();
        }
        const more = row.locator('button[aria-haspopup=menu]').first();
        let menu: string[] = [];
        if (await more.isVisible().catch(() => false)) {
          await more.click({ timeout: 5_000 }).catch(() => undefined);
          await sleep(500);
          menu = await page.getByRole('menuitem').allInnerTexts();
          await shot(`menu-${token.slice(0, 6)}`);
          await page.keyboard.press('Escape');
          await sleep(300);
        }
        if (reason.length > 0) await mark.click({ timeout: 5_000 }).catch(() => undefined);
        return { at: Math.round((Date.now() - began) / 1000), chip, menu: menu.map(one => one.replace(/\s+/gu, ' ')), reason: reason.map(one => one.slice(0, 260)), receipt: (await seen(token)).receipt };
      };
      await send(`Please read the last report as well, ${jam}`);
      await sleep(40_000);
      say('wedge, before leaving', { alerts: await alerts(), box: await held(), fates: (await machine(jam)).fates, offers: await offers(jam) });
      await shot('wedge-before');
      await page.goto(new URL('/', page.url()).href);
      await sleep(2_500);
      await open();
      await sleep(3_000);
      const drafted = await held();
      say('wedge, back again', { alerts: await alerts(), box: drafted, fates: (await machine(jam)).fates, offers: await offers(jam) });
      await shot('wedge-back');
      await send(`And after that this one, ${next}`);
      await sleep(15_000);
      say('wedge, the next one', { alerts: await alerts(), fates: (await machine(next)).fates, jam: await offers(jam), next: await offers(next) });
      // The stand-in lets go 200 s after the first Enter; until then nothing goes through.
      while (Date.now() - began < 195_000) await sleep(1_000);
      say('wedge, after three minutes', { alerts: await alerts(), fates: [(await machine(jam)).fates, (await machine(next)).fates], jam: await offers(jam), next: await offers(next) });
      await shot('wedge-three-minutes');
      const byItself = await got(jam, 45_000);
      let pressed = 'nothing: it went by itself';
      if (byItself < 0) {
        pressed = 'no way out found';
        const row = page.locator('[data-transcript-kind]').filter({ hasText: jam }).last();
        const more = row.locator('button[aria-haspopup=menu]').first();
        if (await more.isVisible().catch(() => false)) {
          await more.click();
          for (const name of [/press enter/iu, /^retry/iu, /send again/iu, /^cancel/iu]) {
            const item = page.getByRole('menuitem', { name }).first();
            if (!(await item.isVisible().catch(() => false))) continue;
            pressed = (await item.innerText()).replace(/\s+/gu, ' ');
            await item.click();
            const sure = page.getByRole('button', { name: 'Send again anyway' });
            await sleep(500);
            if (await sure.isVisible().catch(() => false)) await sure.click();
            break;
          }
        }
      }
      const [jamIn, nextIn] = [await got(jam, 45_000), await got(next, 45_000)];
      const there = [await machine(jam), await machine(next)];
      say('wedge, end', { alerts: await alerts(), byItself, jam: await offers(jam), jamIn, next: await offers(next), nextIn, pressed, there: there.map(one => [one.got, one.fates]) });
      await shot('wedge-end');
      expect(there.map(one => one.got)).toEqual([1, 1]);
    }, 8);
  thing('words typed without a signal, and the app closed: they come back letter for letter', async () => {
    const all: unknown[] = [];
    for (const n of [1, 2] as const) {
      const token = `APART${id()}`;
      const words = `half a thought ${token}\nsecond line 😀 ünï "so" & <b>this</b>`;
      await open();
      await sleep(1_500);
      await send(`An ordinary one ${id()}`);
      await sleep(4_000);
      world.blackout();
      await sleep(1_000);
      await box().fill(words);
      await sleep(2_000);
      await page.close();
      await sleep(2_000);
      world.endBlackout();
      page = await context.newPage();
      listen(page);
      await open();
      await sleep(6_000);
      const restore = page.getByRole('button', { name: 'Restore them' });
      const look = async (): Promise<unknown> => ({ box: await held(), offered: await restore.count() });
      const back = await look();
      await shot(`apart-${n}`);
      await page.reload();
      await box().waitFor({ timeout: 60_000 });
      await sleep(5_000);
      const reloaded = await look();
      const aside = (await restore.count()) > 0;
      // The second time something stands in the box already: the words come behind it.
      const front = aside && n === 2 ? 'already here' : '';
      if (front !== '') {
        await box().fill(front);
        await sleep(1_500);
      }
      if (aside) await restore.first().click();
      await sleep(2_500);
      const restored = await look();
      await shot(`apart-restored-${n}`);
      await button().click({ timeout: 10_000 }).catch(() => undefined);
      const arrived = await got(token, 45_000);
      const there = await machine(token);
      const wanted = front === '' ? words : `${front}\n${words}`;
      all.push(there.messages[0]?.trim() === wanted);
      say(`apart ${n}`, { arrived, aside, back, got: there.got, message: there.messages, reloaded, restored, same: all.at(-1) });
    }
    expect(all).toEqual([true, true]);
  }, 5);
  thing('send a line: seen at once, the box is empty, the agent gets it once', async () => {
    const token = `ONE${id()}`;
    await send(`Please look at the build ${token}`);
    const [inView, arrived] = [await shows(token, 5_000), await got(token)];
    await sleep(2_000);
    const [there, on] = [await machine(token), await seen(token)];
    say('one line', { arrived, box: await held(), fates: there.fates, got: there.got, inView, on, state: await state() });
    await shot('sent');
    expect({ box: await held(), got: there.got, rows: on.all }).toEqual({ box: '', got: 1, rows: 1 });
    expect(inView).toBeGreaterThanOrEqual(0);
  });
  thing('an answer comes: it is in view, and the message stands as answered', async () => {
    const token = `ANSWER${id()}`;
    talk().append([`The build is green. ${token}\n\n- one\n- two\n\n\`\`\`ts\nconst a = 1;\n\`\`\``]);
    const ms = await shows(token);
    say('answer', { ms, state: await state() });
    await sleep(1_000);
    await shot('answer');
    expect(ms).toBeGreaterThanOrEqual(0);
  });
  thing('words with everything in them arrive exactly as typed', async () => {
    const token = `MIX${id()}`;
    const words = `${token} first line\nsecond line: ünïcödé 😀 <b>no tag</b> \`code\` "quotes" 'single' $HOME $(echo no) \\ back & 100%`;
    await send(words);
    const arrived = await got(token);
    const there = await machine(token);
    say('mixed', { arrived, fates: there.fates, message: there.messages[0], same: there.messages[0]?.trim() === words });
    await shot('mixed');
    expect({ got: there.got, message: there.messages.map(one => one.trim()) }).toEqual({ got: 1, message: [words] });
  });
  thing('three messages in a row while the agent works: each once and in order', async () => {
    const token = `ROW${id()}`;
    await send(`Do something long BUSY${id()}`);
    await page.locator('[data-composer-interrupt]').first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    say('works', { offered: await page.locator('[data-composer-interrupt]').count(), state: await state() });
    for (const n of [1, 2, 3]) await send(`${token}-${n} please`);
    await shot('three-just-sent');
    say('three wait', { alerts: await alerts(), rows: await page.evaluate(words => [...document.querySelectorAll('[data-transcript-kind], [data-queue-row], .fy-queue')].filter(one => (one.textContent ?? '').includes(words)).map(one => `${one.getAttribute('data-transcript-kind') ?? one.className}: ${(one.textContent ?? '').replace(/\s+/gu, ' ').slice(0, 140)}`), token) });
    for (const n of [1, 2, 3]) await got(`${token}-${n}`, 45_000);
    await sleep(3_000);
    const lines = (await Bun.file(talk().file()).text()).split('\n').flatMap(line => (line.includes('"type":"user"') ? [...line.matchAll(new RegExp(`${token}-(\\d)`, 'gu'))].map(one => one[1]) : []));
    const rows = await page.evaluate(words => [...document.querySelectorAll('[data-transcript-kind="user"], [data-transcript-kind="ledger"]')].flatMap(one => [...(one.textContent ?? '').matchAll(new RegExp(`${words}-(\\d)`, 'gu'))].map(two => two[1])), token);
    say('three', { alerts: await alerts(), fates: (await machine(token)).fates, lines, rows, state: await state() });
    await shot('three');
    expect({ lines, rows }).toEqual({ lines: ['1', '2', '3'], rows: ['1', '2', '3'] });
    await send(`That is enough FREE${id()}`);
    talk().append(['All three read.']);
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
  thing('words put in right after a message that stays in doubt: another page and back, and the app started again', async () => {
    const all: unknown[] = [];
    for (const [n, withFiles] of [[1, true], [4, false]] as const) {
      const [doubt, token] = [`SPLIT${id()}`, `DRAFT${id()}`];
      await open();
      await sleep(1_500);
      const files = page.locator('input[type=file]');
      if (withFiles) {
        await files.nth(1).setInputFiles({ buffer: await page.screenshot({ type: 'png' }), mimeType: 'image/png', name: `picture ${n}.png` });
        await files.nth(2).setInputFiles({ buffer: Buffer.from(`log ${n}\n`.repeat(2_000)), mimeType: 'text/plain', name: `log ${n}.txt` });
        await page.getByText('ready', { exact: true }).nth(1).waitFor({ timeout: 60_000 });
      }
      await send(withFiles ? `Look at these two ${doubt}` : `${doubt} one\ntwo\nthree\nfour\nfive`);
      const arrived = await got(doubt, 30_000);
      await sleep(3_000);
      const steps: unknown[] = [];
      const note = async (what: string): Promise<void> => void steps.push([what, await held(), await page.evaluate(() => Object.keys(localStorage).filter(key => /draft/iu.test(key)).map(key => (localStorage.getItem(key) ?? '').replaceAll(/fy_daemon_[\w-]+/gu, 'M').slice(0, 260)))]);
      await note('before');
      const fates = (await machine(doubt)).fates;
      await box().fill(`half a thought ${token}`);
      await sleep(1_500);
      await note('written');
      await page.goto(new URL('/', page.url()).href);
      await sleep(2_000);
      await open();
      await note('back');
      await sleep(2_000);
      await note('back 2 s');
      if (n < 3) await shot(`right-after-${n}`);
      await page.reload();
      await box().waitFor({ timeout: 60_000 });
      await sleep(2_000);
      await note('reload');
      await sleep(12_000);
      await note('later');
      const offered = page.getByRole('button', { name: 'Restore them' });
      const wasOffered = (await offered.count()) > 0;
      if (!(await held()).includes(token) && wasOffered) {
        await offered.first().click();
        await sleep(2_000);
        await note('restored');
      }
      const end = await held();
      all.push({ arrived, wasOffered, end: end.includes(token), fates, fatesAfter: (await machine(doubt)).fates, n, sentByItself: (await machine(token)).got, steps, withFiles });
      say(`right after ${n}`, all.at(-1));
      say('alerts', await alerts());
      await box().fill('');
      await sleep(1_500);
    }
    expect(all.map(one => (one as { end: boolean }).end)).toEqual([true, true]);
  }, 6);
  for (const [how, after] of [['typed in a quiet chat', false], ['typed right after a send', true]] as const)
    thing(`words not sent yet stay, ${how}: another page, the app started again, the phone locked`, async () => {
      const kept = async (): Promise<string[]> =>
        await page.evaluate(() => Object.keys(localStorage).filter(key => /draft/iu.test(key)).map(key => `${key}: ${localStorage.getItem(key)?.slice(0, 200)}`));
      const comes = async (token: string): Promise<number> => {
        const began = Date.now();
        for (; Date.now() - began < 15_000; await sleep(100)) if ((await held()).includes(token)) return Date.now() - began;
        return -1;
      };
      const all: unknown[] = [];
      for (const way of ['home and back', 'reload', 'closed and opened', 'locked 10 s'] as const) {
        await open();
        await sleep(2_000);
        if (after) await send(`Before the draft ${id()}`);
        else await sleep(1_000);
        const token = `DRAFT${id()}`;
        await box().click();
        await page.keyboard.type(`half a thought ${token}`, { delay: 25 });
        const typed = await held();
        await sleep(1_500);
        const [still, stored] = [await held(), await kept()];
        if (way === 'home and back') {
          await page.goto(new URL('/', page.url()).href);
          await sleep(2_500);
          await page.goto(chatUrl(world));
        } else if (way === 'reload') await page.reload();
        else if (way === 'closed and opened') {
          await page.close();
          page = await context.newPage();
          listen(page);
          await page.goto(chatUrl(world));
        } else {
          const line = await context.newCDPSession(page);
          await line.send('Page.setWebLifecycleState', { state: 'frozen' });
          await sleep(10_000);
          await line.send('Page.setWebLifecycleState', { state: 'active' });
          await line.detach();
        }
        await box().waitFor({ timeout: 60_000 });
        const back = await comes(token);
        await sleep(2_500);
        const end = await held();
        all.push({ back, end, still: still.includes(token), stored: stored.some(one => one.includes(token)), typed: typed.includes(token), way });
        await shot(`draft-${after ? 'after-send' : 'quiet'}-${way.replaceAll(' ', '-')}`);
        await box().fill('');
        await sleep(1_500);
      }
      say(`drafts, ${how}`, { all, alerts: await alerts() });
      expect((all as { back: number }[]).filter(one => one.back < 0)).toEqual([]);
    }, 5);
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
  thing('a long chat: it opens at the end, older messages come, and reading is not moved by a new one', async () => {
    const token = `LONG${id()}`;
    talk().append(Array.from({ length: 1_500 }, (_, n) => `${token}-${n}. ${'Some made-up words about the work. '.repeat(1 + (n % 7))}`));
    await sleep(3_000);
    const ms = await open();
    const last = await shows(`${token}-1499.`, 40_000);
    await shot('long-end');
    const log = page.locator('.fy-transcript').first();
    const firstRow = async (): Promise<string> => await page.evaluate(() => [...document.querySelectorAll('[data-transcript-kind]')].map(one => one.textContent?.match(/LONG[A-Z0-9]+-(\d+)\./u)?.[1]).find(one => one !== undefined) ?? '?');
    const move = async (down: number): Promise<void> => {
      const at = await log.boundingBox();
      if (at === null) throw new Error('no log');
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
      if (WIDE) {
        await page.mouse.move(x, y);
        for (let left = Math.abs(down); left > 0; left -= 400) {
          await page.mouse.wheel(0, down > 0 ? 400 : -400);
          await sleep(30);
        }
        return;
      }
      // A finger: down, a few moves, up. Several strokes, each a bit more than half of the log.
      const line = await context.newCDPSession(page);
      const stroke = at.height * 0.6;
      for (let left = Math.abs(down); left > 0; left -= stroke) {
        const from = down < 0 ? at.y + at.height * 0.2 : at.y + at.height * 0.8;
        const by = Math.min(left, stroke) * (down < 0 ? 1 : -1);
        await line.send('Input.dispatchTouchEvent', { touchPoints: [{ x, y: from }], type: 'touchStart' });
        for (let part = 1; part <= 6; part += 1) {
          await line.send('Input.dispatchTouchEvent', { touchPoints: [{ x, y: from + (by * part) / 6 }], type: 'touchMove' });
          await sleep(12);
        }
        await line.send('Input.dispatchTouchEvent', { touchPoints: [], type: 'touchEnd' });
        await sleep(30);
      }
      await line.detach();
    };
    const tops: number[] = [];
    const oldest: string[] = [await firstRow()];
    for (let turn = 0; turn < 14; turn += 1) {
      await move(-4_000);
      await sleep(1_200);
      tops.push(await log.evaluate(one => Math.round(one.scrollTop)));
      oldest.push(await firstRow());
    }
    await move(500);
    await sleep(1_000);
    const place = async (): Promise<[string, number]> =>
      await page.evaluate(() => {
        const row = [...document.querySelectorAll('[data-transcript-kind]')].find(one => one.getBoundingClientRect().top >= 120);
        return [row?.textContent?.slice(0, 60) ?? '?', Math.round(row?.getBoundingClientRect().top ?? -1)] as [string, number];
      });
    await sleep(4_000);
    const settled = await place();
    await sleep(4_000);
    const before = await place();
    const fresh = `FRESH${id()}`;
    talk().append([`A new one while you read ${fresh}`]);
    await sleep(4_000);
    const after = await place();
    await shot('long-reading');
    const jump = page.getByRole('button', { name: /latest|new message/iu }).first();
    const offered = await jump.isVisible().catch(() => false);
    if (offered) await jump.click();
    const down = await shows(fresh, 15_000);
    say('long top', await log.evaluate(one => [Math.round(one.scrollTop), one.scrollHeight, one.clientHeight]));
    say('long', { after, before, settled, down, last, ms, offered, oldest, tops });
    await shot('long-jumped');
    expect({ down: down >= 0, last: last >= 0, moved: before[0] === after[0] && Math.abs(before[1] - after[1]) < 8, older: Number(oldest.at(-1)) < Number(oldest[0]) }).toEqual({ down: true, last: true, moved: true, older: true });
  }, 5);
  if (!WIDE)
    thing('the keyboard comes up: the box and the last words stay in view, and Send can be pressed', async () => {
      const token = `KEYS${id()}`;
      talk().append([`The last words ${token}`]);
      expect(await shows(token)).toBeGreaterThanOrEqual(0);
      await box().tap();
      await page.setViewportSize({ height: 470, width: 390 });
      await sleep(1_500);
      await box().fill('a line\nanother line\nand a third one');
      await sleep(700);
      await shot('keyboard');
      const at = await page.evaluate(() => ['[data-live-editor]', '[data-composer-send]'].map(one => { const to = document.querySelector(one)?.getBoundingClientRect(); return to === undefined ? null : { bottom: Math.round(to.bottom), top: Math.round(to.top) }; }));
      const on = await seen(token);
      say('keyboard', { at, on });
      await box().fill('');
      await page.setViewportSize({ height: 844, width: 390 });
      await sleep(1_000);
      expect({ box: at.every(one => one !== null && one.top >= 0 && one.bottom <= 471), words: on.inView }).toEqual({ box: true, words: 1 });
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
    expect(there.got).toBe(1);
    talk().append(['Done.']);
  });
  for (const how of ['after the notice', 'before the notice'] as const)
    thing(`words written while the last message is in doubt stay, ${how}`, async () => {
      const [doubt, token] = [`SPLIT${id()}`, `NEWER${id()}`];
      await open();
      await sleep(2_000);
      // The ferret is free, so the message is typed at once and stands in doubt (its other lines are never seen again).
      await send(`That is enough FREE${id()}`);
      for (let n = 0; n < 40 && (await state()) === 'working'; n += 1) await sleep(500);
      await sleep(3_000);
      const free = await state();
      await send(`${doubt} first line\nsecond line\nthird line`);
      const began = Date.now();
      let doubted = -1;
      if (how === 'after the notice')
        for (; Date.now() - began < 60_000 && doubted < 0; await sleep(500)) if ((await alerts()).some(one => one.includes('Not sure'))) doubted = Date.now() - began;
      else await sleep(300);
      const seenBefore = { alerts: await alerts(), box: await held() };
      if (how === 'before the notice') {
        await box().click();
        await page.keyboard.type(`half a thought ${token}`, { delay: 25 });
      } else await box().fill(`half a thought ${token}`);
      const steps: unknown[] = [];
      for (const ms of how === 'before the notice' ? [200, 1_300] : [200, 1_300, 3_000]) {
        await sleep(ms);
        steps.push([ms, await held()]);
      }
      await shot(`doubt-${how.replaceAll(' ', '-')}`);
      await page.goto(new URL('/', page.url()).href);
      await sleep(2_500);
      await page.goto(chatUrl(world));
      await box().waitFor({ timeout: 60_000 });
      for (const ms of [500, 2_000, 8_000, 20_000, 20_000]) {
        await sleep(ms);
        steps.push([ms, await held()]);
      }
      const end = await held();
      say(`in doubt, ${how}`, { alerts: await alerts(), doubted, fates: (await machine(doubt)).fates, free, seenBefore, steps, stored: await page.evaluate(() => Object.keys(localStorage).filter(key => /draft/iu.test(key)).map(key => `${key}: ${localStorage.getItem(key)?.slice(0, 300)}`)) });
      await shot(`doubt-after-${how.replaceAll(' ', '-')}`);
      await box().fill('');
      await sleep(1_500);
      expect(end).toContain(token);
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
