/**
 * WORDS THAT STAND UNSENT IN A FERRET'S OWN BOX HOLD EVERY MESSAGE BACK, for real: a real pane holds half a line, a message is sent from the
 * chat, and real Chrome shows those words under it with the two buttons. Each button lets the message go on: "Clear it" without the words,
 * "Send it" after them. The daemon, its queue, tmux and the app are real; only the program in the pane is a stand-in.
 *
 * Every word is made up. With FY_HELD_BOX_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_HELD_BOX_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[held-box] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

let world: World;
let phone: Page;

const tmux = (...args: string[]): string => {
  const ran = Bun.spawnSync(['tmux', '-S', `${world.daemon.home}/state/terminals/tmux.sock`, ...args]);
  if (ran.exitCode !== 0) throw new Error(`tmux ${args[0]}: ${ran.stderr.toString()}`);
  return ran.stdout.toString();
};
const pane = (): string => {
  const name = tmux('list-sessions', '-F', '#{session_name}')
    .split('\n')
    .find(each => each.includes(TALK_FERRET));
  if (name === undefined) throw new Error('the ferret has no terminal');
  return `=${name}:`;
};
/** What the program in the pane was given, line by line. */
const given = (): string[] =>
  readFileSync(world.talk!.transcript.file(), 'utf8')
    .split('\n')
    .filter(line => line.includes('"type":"user"'))
    .map(line => (JSON.parse(line) as { message: { content: { text: string }[] } }).message.content[0]?.text ?? '');
const arrives = async (words: string): Promise<void> => {
  for (let tries = 0; tries < 60; tries += 1) {
    if (given().includes(words)) return;
    await sleep(500);
  }
  throw new Error(`"${words}" never came to the ferret; it has ${JSON.stringify(given())}\n${tmux('capture-pane', '-p', '-t', pane())}`);
};

const pictures = async (name: string): Promise<void> => {
  if (shots === undefined) return;
  for (const width of [390, 1280]) {
    await phone.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    for (const colorScheme of ['dark', 'light'] as const) {
      await phone.emulateMedia({ colorScheme });
      await sleep(600);
      await phone.locator('[data-held-box]').scrollIntoViewIfNeeded();
      await phone.screenshot({ path: `${shots}/${name}-${width}-${colorScheme}.png` });
    }
  }
  await phone.setViewportSize({ width: 390, height: 844 });
  await sleep(600);
};
const send = async (words: string): Promise<void> => {
  await phone.locator('[data-live-editor]').first().fill(words);
  await phone.locator('[data-composer-send]').last().click();
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 48, relay: true, talk: true, board: false });
  const target = await world.pairTarget();
  phone = (await world.phone()).page;
  await phone.goto(target.url);
  await phone.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(phone);
  await phone.getByRole('button', { name: 'Connect' }).click();
  const offer = phone.locator('[data-first-passkey-offer]');
  await phone.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  if (await offer.isVisible())
    await phone
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await phone.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  await phone.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`);
  await phone.waitForSelector('[data-live-editor]', { timeout: 90_000 });
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

test.each([
  ['clear', 'half a line about tomatoes', 'and now the beans'],
  ['submit', 'half a line about onions', 'and now the peas'],
])('a message waits behind words in the box; %s lets it go on', async (action, inTheBox, message) => {
  tmux('send-keys', '-t', pane(), '-l', inTheBox);
  await sleep(1_000);
  await send(message);
  const panel = phone.locator('[data-held-box]');
  await panel.waitFor({ timeout: 40_000 });
  expect(await panel.count()).toBe(1);
  expect(await panel.innerText()).toContain(inTheBox);
  expect(given()).not.toContain(message);
  // It stands on the message's own row, and nothing lies over its buttons.
  expect(await phone.locator('[data-transcript-kind="ledger"]', { has: panel }).innerText()).toContain(message);
  await pictures(action);
  await panel.locator(`[data-occupied-action="${action}"]`).click();
  await arrives(message);
  await panel.waitFor({ state: 'detached', timeout: 20_000 });
  const got = given();
  say(`${action}: the ferret has ${JSON.stringify(got)}`);
  expect(got.filter(line => line === message)).toHaveLength(1);
  if (action === 'clear') expect(got.join('\n')).not.toContain(inTheBox);
  else expect(got.indexOf(inTheBox)).toBe(got.indexOf(message) - 1);
});
