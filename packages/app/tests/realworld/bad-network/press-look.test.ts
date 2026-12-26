/**
 * THROWAWAY (never merged): the Board's "Commit it" press, as a real chat shows it. A real sandbox daemon with Board and Agenda on, the real signed
 * app, a phone-sized Chromium, a talking ferret. The Board's own adapter sends the press the way the Board does (`kind: board`); one ordinary Board
 * line and one very long press (which travels through a file) beside it. It PRINTS what the page holds, as text lines, and shoots JPEGs.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { COMMIT_ORDER } from '../../../../core/asks/contract/v2/index.ts';
import { openChat, sleep } from './chat.ts';
import { pairPhone } from './phone.ts';
import { startWorld } from './world.ts';
import { TALK_FERRET } from './talk.ts';

setDefaultTimeout(30 * 60_000);
const OUT = process.env.FY_PRESS_OUT ?? '/tmp/press-look';
const say = (line: string): void => void process.stderr.write(`PRESS ${line}\n`);

const press = (words: string | undefined): string =>
  `The owner pressed "Commit it" on the result of &F7${words === undefined ? '' : ` and wrote: ${words}`}. ${COMMIT_ORDER} Then tell the owner here what you committed.`;
const GREY = 'The owner asked you to take over &F7 and keep going.';
const LONG = `${'Only the outside of the door, and ask Mia about the stones before the first frost. '.repeat(40)}`.trim();

test('the press as a real chat shows it', async () => {
  await mkdir(OUT, { recursive: true });
  const world = await startWorld({ seed: 20261226, talk: true, board: false });
  try {
    await world.raiseQuestion('Which colour for the garden door of the old shed?');
    const { context } = await pairPhone(world);
    const { page, opened } = await openChat(world, context, 'Tal', 120_000, false);
    say(`chat opened ${JSON.stringify(opened)}`);
    const rig = (globalThis as { __rigBoard?: { send(ferret: string, text: string, key: string): Promise<unknown> } }).__rigBoard;
    if (rig === undefined) throw new Error('the rig line is not in the Board wiring');
    const count = async () =>
      await page.evaluate(() => ({
        cards: document.querySelectorAll('[data-board-press] .fy-agenda-msg').length,
        framed: document.querySelectorAll('[data-board-press]').length,
        grey: [...document.querySelectorAll('[data-board-nudge]')].map(node => (node.textContent ?? '').slice(0, 70)),
        user: document.querySelectorAll('[data-transcript-kind="user"]').length,
        text: [...document.querySelectorAll('.fy-agenda-msg')].map(node => (node.textContent ?? '').slice(0, 140)),
      }));
    await rig.send(TALK_FERRET, press('Only the outside, please.'), 'press-look-1');
    await sleep(6000);
    say(`after the short press ${JSON.stringify(await count())}`);
    await rig.send(TALK_FERRET, GREY, 'press-look-2');
    await sleep(6000);
    say(`after the ordinary Board line ${JSON.stringify(await count())}`);
    await page.screenshot({ path: `${OUT}/press-390-light.jpg`, type: 'jpeg', quality: 78 });
    await rig.send(TALK_FERRET, press(LONG), 'press-look-3');
    await sleep(9000);
    say(`after the long press (a file) ${JSON.stringify(await count())}`);
    await page.screenshot({ path: `${OUT}/press-long-390-light.jpg`, type: 'jpeg', quality: 78 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(1500);
    await page.screenshot({ path: `${OUT}/press-long-390-dark.jpg`, type: 'jpeg', quality: 78 });
    await page.reload();
    await sleep(6000);
    say(`after a reload ${JSON.stringify(await count())}`);
    expect(true).toBe(true);
  } finally {
    await world.stop();
  }
});
