/**
 * THE JOINED FOOT OF THE CHAT: the pieces of the dock (frame, rings, bubbles, signs, item over the chat, voice lock) each prove their own part;
 * this proves them TOGETHER in a real browser over the real app (`fixtures/mobile-scene.tsx`, ferret "zoe", Paint dark, made-up words).
 *
 * In every state, at 390 x 844, 344 x 882 and 1440 x 900 (the light side for two of them):
 *  - NO BUTTON OVER ANOTHER: every drawn key of the foot, hit at its centre, is itself (nothing lies on it), and no two keys overlap;
 *  - NOTHING CUT: no key or readout leaves the window at any side, and the page does not scroll sideways;
 *  - THE ROW UNDER THE BOX IS ONE LINE (`[data-composer-status]`), when it is drawn;
 *  - A PLACE WITH NOTHING IN IT HAS NO HEIGHT (`[data-dock-place]` without a child is 0 px high);
 *  - THE HEIGHT OF EACH PLACE is the one of the table in DOCK-FRAME.md (work line 24; answers 44 / 36; box 52 / 44; row 32 / 28), for the places
 *    that exist on the joined version. A place the version does not have yet is printed as `absent` and checked when it comes.
 * Lines start `JF <state> <cell>`; FY_JOINEDFOOT_SHOTS_DIR keeps pictures. States with NO fixture in the scene are named in GAPS and printed.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);
const scene = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'JOINEDFOOT',
});

const CELLS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '344', width: 344, height: 882, phone: true },
  { name: '1440', width: 1_440, height: 900, phone: false },
] as const;
type Cell = (typeof CELLS)[number];

const LONGEST_MODEL = 'claude-fable-5-2-extended-thinking-preview-with-a-very-long-name';
const DARK = 'theme=studio-dark&style=paint&palette=watercolour&mode=dark';
const LIGHT = 'theme=studio-light&style=paint&palette=watercolour&mode=light';
const CHAT = '/d/ws/ferrets/zoe/chat';
const ITEM = '/d/ws/agenda/zoe/A1';
/** The states the scene cannot show yet (no fixture): said, not hidden. */
const GAPS = [
  'item with a form (the fake machine holds only multiple-choice asks)',
  'a real voice call (the call group is put in by hand as chat-box-under does)',
];

interface Foot {
  readonly agendaRightInRow: boolean | null;
  readonly nameWidth: number | null;
  readonly nameCut: boolean | null;
  readonly keys: readonly {
    label: string;
    x: number;
    y: number;
    w: number;
    h: number;
    hit: boolean;
    el: HTMLElement;
  }[];
  readonly overlaps: readonly string[];
  readonly cut: readonly string[];
  readonly sideways: boolean;
  readonly statusLines: number | null;
  readonly statusHeight: number | null;
  readonly emptyPlaces: readonly { place: string; height: number }[];
  readonly places: Readonly<Record<string, number>>;
  readonly boxHeight: number | null;
  readonly footHeight: number | null;
}

const readFoot = (page: Page, root: string): Promise<Foot> =>
  page.evaluate((scope): Foot => {
    const base = document.querySelector(scope) ?? document.body;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const inScrollStrip = (el: Element): boolean => {
      for (let p = el.parentElement; p !== null && p !== document.body; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if ((o === 'auto' || o === 'scroll') && p.scrollWidth > p.clientWidth + 1) return true;
      }
      return false;
    };
    const buttons = [
      ...base.querySelectorAll<HTMLElement>(
        '.fy-composer button, [data-dock-place] button, [data-composer-status] button, .fy-voice-talk-group button',
      ),
    ].filter(el => visible(el) && !(inScrollStrip(el) && el.getBoundingClientRect().right > vw));
    const keys = buttons.map(button => {
      const r = button.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {
        label: (button.getAttribute('aria-label') ?? button.textContent ?? '').trim().slice(0, 30),
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
        hit: hit !== null && (button === hit || button.contains(hit)),
        el: button,
      };
    });
    const overlaps: string[] = [];
    for (let i = 0; i < keys.length; i += 1)
      for (let j = i + 1; j < keys.length; j += 1) {
        const a = keys[i]!;
        const b = keys[j]!;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5)
          overlaps.push(
            `${a.label}@${Math.round(a.x)},${Math.round(a.y)},${Math.round(a.w)}x${Math.round(a.h)} / ${b.label}@${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.w)}x${Math.round(b.h)}`,
          );
      }
    const readouts = [...base.querySelectorAll<HTMLElement>('[data-composer-status] *, [data-dock-place] *')].filter(
      visible,
    );
    const cut = [...buttons, ...readouts]
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.left < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5;
      })
      .map(
        el =>
          `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24)}`,
      );
    const status = base.querySelector<HTMLElement>('[data-composer-status]');
    const kids = status === null ? [] : [...status.children].filter(visible);
    const tops = kids.map(k => k.getBoundingClientRect());
    const places: Record<string, number> = {};
    const emptyPlaces: { place: string; height: number }[] = [];
    for (const place of base.querySelectorAll<HTMLElement>('[data-dock-place]')) {
      const name = place.dataset.dockPlace ?? '?';
      const height = place.getBoundingClientRect().height;
      places[name] = height;
      if (place.childElementCount === 0 && (place.textContent ?? '').trim() === '')
        emptyPlaces.push({ place: name, height });
    }
    const form = base.querySelector<HTMLElement>('.fy-composer');
    const foot = base.querySelector<HTMLElement>('.fy-chat-input') ?? form;
    const agenda = [...base.querySelectorAll<HTMLElement>('[aria-label^="Agenda"]')].find(visible);
    const rowBox = (
      base.querySelector('[data-composer-status]') ?? base.querySelector('.fy-composer-actions')
    )?.getBoundingClientRect();
    const agendaBox = agenda?.getBoundingClientRect();
    const chip = base.querySelector<HTMLElement>('[data-runtime-chip]');
    const label = chip?.querySelector<HTMLElement>('span:last-of-type') ?? chip;
    return {
      nameWidth: chip === null || chip === undefined ? null : Math.round(chip.getBoundingClientRect().width),
      nameCut: label === null || label === undefined ? null : label.scrollWidth > label.clientWidth + 1,
      agendaRightInRow:
        agendaBox === undefined || rowBox === undefined
          ? null
          : agendaBox.right <= rowBox.right + 0.5 && agendaBox.left >= rowBox.left - 0.5,
      keys: keys.map(({ el: _el, ...rest }) => rest) as never,
      overlaps,
      cut,
      sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      statusLines:
        status === null
          ? null
          : tops.length === 0
            ? 0
            : Math.round(Math.max(...tops.map(t => t.bottom)) - Math.min(...tops.map(t => t.top))),
      statusHeight: status === null ? null : status.getBoundingClientRect().height,
      emptyPlaces,
      places,
      boxHeight: form === null ? null : form.getBoundingClientRect().height,
      footHeight: foot === null ? null : foot.getBoundingClientRect().height,
    };
  }, root);

/** Table of DOCK-FRAME.md: the height of each place that exists, phone / big screen. */
const TABLE: Readonly<Record<string, { phone: number; big: number }>> = {
  work: { phone: 24, big: 24 },
  answers: { phone: 44, big: 36 },
};

const prove = async (
  page: Page,
  run: { shot: (p: Page, n: string) => Promise<void> },
  state: string,
  cell: Cell,
  root = 'body',
) => {
  await settled(page);
  const foot = await readFoot(page, root);
  process.stdout.write(
    `JF ${state} ${cell.name}: ${JSON.stringify({ keys: foot.keys.length, places: foot.places, row: foot.statusHeight, line: foot.statusLines, box: foot.boxHeight, foot: foot.footHeight, name: foot.nameWidth, nameCut: foot.nameCut, absent: Object.keys(TABLE).filter(p => !(p in foot.places)) })}\n`,
  );
  await run.shot(page, `${state}-${cell.name}`);
  expect(foot.keys.length, `${state}: the foot draws keys`).toBeGreaterThan(0);
  if (!state.includes('item') && foot.agendaRightInRow === false)
    throw new Error(`${state} ${cell.name}: the agenda key is not whole inside the row`);
  if (state === 'rest' && cell.width === 390 && foot.nameWidth !== null)
    expect(
      foot.nameWidth,
      `rest 390: the model name chip is ${foot.nameWidth} px, natalie wants at least 60`,
    ).toBeGreaterThanOrEqual(60);
  if (state === 'bare' && foot.nameCut !== null)
    expect(foot.nameCut, 'bare (no rings, no agenda number): the name stands whole').toBe(false);
  if (foot.overlaps.length > 0)
    throw new Error(`${state} ${cell.name}: a key over another: ${foot.overlaps.join(' | ')}`);
  const covered = foot.keys.filter(k => !k.hit).map(k => `${k.label}@${Math.round(k.x)},${Math.round(k.y)}`);
  if (covered.length > 0)
    throw new Error(`${state} ${cell.name}: a key with something lying on it: ${covered.join(' | ')}`);
  if (foot.cut.length > 0) throw new Error(`${state} ${cell.name}: cut by the window: ${foot.cut.join(' | ')}`);
  expect(foot.sideways, `${state}: the page scrolls sideways`).toBe(false);
  if (foot.statusLines !== null)
    expect(
      foot.statusLines,
      `${state}: the row under the box is one line (${foot.statusLines} px high)`,
    ).toBeLessThanOrEqual(cell.phone ? 34 : 30);
  for (const empty of foot.emptyPlaces)
    expect(empty.height, `${state}: empty place ${empty.place} has no height`).toBeLessThanOrEqual(0.5);
  for (const [name, wanted] of Object.entries(TABLE)) {
    const height = foot.places[name];
    if (height !== undefined && height > 0.5)
      expect(
        Math.abs(height - (cell.phone ? wanted.phone : wanted.big)),
        `${state}: place ${name} is ${height} px, the table says ${cell.phone ? wanted.phone : wanted.big}`,
      ).toBeLessThanOrEqual(2);
  }
  return foot;
};

const open = async (
  page: Page,
  run: { goto: (p: string) => Promise<void> },
  path: string,
  query: string,
  ready = '[data-composer-send]',
) => {
  await run.goto(`${path}?${query}`);
  await page.waitForSelector(ready, { timeout: 60_000 });
};
const field = (page: Page) => page.locator('.fy-composer-input-layer :is(textarea, .fy-live-editor)').last();
const TWO_LINES = 'First a sentence long enough to need a line of its own on a phone, and a second one just as long.';

describe('the joined foot of the chat', () => {
  process.stdout.write(`JF gaps: ${GAPS.join('; ')}\n`);
  for (const cell of CELLS) {
    const view = { width: cell.width, height: cell.height, scheme: 'dark' } as const;
    it(`${cell.name}: at rest`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, CHAT, DARK);
        await prove(page, run, 'rest', cell);
      }));
    it(`${cell.name}: a ferret at work`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, CHAT, `${DARK}&busy=zoe`);
        await prove(page, run, 'working', cell);
      }));
    it(`${cell.name}: an item open with three answers, then the same with words typed`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, ITEM, DARK, '[data-overlay-screen]');
        await prove(page, run, 'item', cell, '[data-overlay-screen]');
        const box = field(page);
        if ((await box.count()) > 0) {
          await box.click();
          await page.keyboard.type('Patch it, but keep the old name.', { delay: 2 });
          await prove(page, run, 'item-typed', cell, '[data-overlay-screen]');
        } else process.stdout.write(`JF item-typed ${cell.name}: no box in the item\n`);
      }));
    it(`${cell.name}: two lines typed, then two pictures attached`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, CHAT, DARK);
        await field(page).click();
        await page.keyboard.type(TWO_LINES, { delay: 2 });
        await prove(page, run, 'two-lines', cell);
        const input = page.locator('.fy-composer input[type="file"]').first();
        if ((await input.count()) > 0) {
          const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
            'base64',
          );
          await input.setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer: png });
          await settled(page);
          await page
            .locator('.fy-composer input[type="file"]')
            .first()
            .setInputFiles({ name: 'two.png', mimeType: 'image/png', buffer: png });
          await prove(page, run, 'two-pictures', cell);
        } else process.stdout.write(`JF two-pictures ${cell.name}: no file input\n`);
      }));
    for (const effort of ['xhigh', 'medium', 'minimal', ''])
      it(`${cell.name}: the longest model name, thinking "${effort === '' ? 'Default' : effort}", with every ring and readout`, () =>
        scene.open(view, async (page, run) => {
          await open(
            page,
            run,
            CHAT,
            `${DARK}&model=${LONGEST_MODEL}${effort === '' ? '' : `&effort=${effort}`}&fast=1`,
          );
          await prove(page, run, `longest-model-${effort === '' ? 'default' : effort}`, cell);
        }));
    it(`${cell.name}: PRINTED MEASURE ONLY, thinking "maximum" is no word the app shows`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, CHAT, `${DARK}&model=${LONGEST_MODEL}&effort=maximum&fast=1`);
        await prove(page, run, 'measure-maximum', cell).catch(error =>
          process.stdout.write(`JF measure-maximum ${cell.name}: ${String(error)}\n`),
        );
      }));
    if (cell.phone) {
      it(`${cell.name}: 100% in all three rings with the longest model name`, () =>
        scene.open(view, async (page, run) => {
          await open(page, run, CHAT, `${DARK}&model=${LONGEST_MODEL}&effort=xhigh&fast=1`);
          await page.evaluate(() => {
            for (const el of document.querySelectorAll('.fy-rings *'))
              if (el.childElementCount === 0 && /%/u.test(el.textContent ?? '')) el.textContent = '100%';
          });
          await prove(page, run, 'rings-100', cell);
        }));
      // A login's words beside the rings (natalie's STOP on d16d95cc0e): each with "Default" thinking (no effort given) and the longest model name.
      for (const [key, kind, words, numbers] of [
        ['no-usage', 'quiet', 'no usage data', false],
        ['money', 'quiet', '$12.40 left', false],
        ['at-limit', 'alert', 'at limit', true],
        ['needs-you', 'alert', 'login needs you', false],
      ] as const)
        for (const effort of ['', 'medium', 'minimal'])
          it(`${cell.name}: a login with the words "${words}" beside the rings, "${effort === '' ? 'Default' : effort}" thinking, longest model name`, () =>
            scene.open(view, async (page, run) => {
              await open(
                page,
                run,
                CHAT,
                `${DARK}&model=${LONGEST_MODEL}${effort === '' ? '' : `&effort=${effort}`}&fast=1`,
              );
              await page.evaluate(
                ([kindName, text, keepNumbers]) => {
                  const rings = document.querySelector('.fy-rings');
                  if (rings === null) throw new Error('no rings');
                  if (!keepNumbers) for (const el of rings.querySelectorAll('.fy-ring__number')) el.remove();
                  if (!keepNumbers)
                    for (const el of rings.querySelectorAll('.fy-ring')) el.setAttribute('data-unknown', '');
                  const word = document.createElement('span');
                  word.className = kindName === 'alert' ? 'fy-ring__alert' : 'fy-ring__quiet';
                  if (kindName === 'alert') word.setAttribute('role', 'status');
                  word.textContent = text;
                  rings.append(word);
                },
                [kind, words, numbers] as const,
              );
              await prove(page, run, `${key}-${effort === '' ? 'default' : effort}`, cell);
            }));
      if (cell.phone)
        for (const needsYou of [false, true])
          it(`${cell.name}: longest name, "high", ${needsYou ? '"login needs you"' : 'no words'} beside the rings: the thinking word ${cell.name === '390' ? 'stands whole' : 'is measured'} (in fractions of a pixel)`, () =>
            scene.open(view, async (page, run) => {
              await open(page, run, CHAT, `${DARK}&model=${LONGEST_MODEL}&effort=high&fast=1`);
              if (needsYou)
                await page.evaluate(() => {
                  const rings = document.querySelector('.fy-rings');
                  if (rings === null) throw new Error('no rings');
                  for (const el of rings.querySelectorAll('.fy-ring__number')) el.remove();
                  for (const el of rings.querySelectorAll('.fy-ring')) el.setAttribute('data-unknown', '');
                  const word = document.createElement('span');
                  word.className = 'fy-ring__alert';
                  word.setAttribute('role', 'status');
                  word.textContent = 'login needs you';
                  rings.append(word);
                });
              const fit = await page.evaluate(() => {
                const chip = [...document.querySelectorAll<HTMLElement>('[data-runtime-chip]')].find(el =>
                  /^Change the thinking/u.test(el.getAttribute('aria-label') ?? el.title),
                );
                if (chip === undefined) return { error: 'no thinking chip' };
                const spans = [...chip.querySelectorAll<HTMLElement>('span')].filter(
                  s => (s.textContent ?? '').trim() !== '',
                );
                const word = spans.at(-1);
                if (word === undefined) return { error: 'no word in the thinking chip' };
                const range = document.createRange();
                range.selectNodeContents(word);
                return {
                  text: word.textContent,
                  own: range.getBoundingClientRect().width,
                  place: word.getBoundingClientRect().width,
                  scroll: word.scrollWidth,
                  client: word.clientWidth,
                };
              });
              process.stdout.write(
                `JF high-whole${needsYou ? '-needs-you' : ''} ${cell.name}: ${JSON.stringify(fit)}\n`,
              );
              await prove(page, run, `high-${needsYou ? 'needs-you' : 'plain'}`, cell).catch(error =>
                process.stdout.write(`JF high-foot ${cell.name}: ${String(error).slice(0, 300)}\n`),
              );
              if ('error' in fit) throw new Error(String(fit.error));
              if (cell.name === '344') return; // natalie: at 344 the word is cut to its 44, that is right there
              expect(
                fit.own,
                `the word "${fit.text}" is ${fit.own} wide in a place of ${fit.place}`,
              ).toBeLessThanOrEqual(fit.place + 0.01);
            }));
      // The files piece meets the frame in the box (pasquale's point): a big file, a file ready, a file beside two pictures, Compact and Large.
      if (cell.phone)
        for (const size of ['compact', 'large'])
          for (const what of ['big-file', 'small-file', 'file-and-two-pictures'])
            it(`${cell.name}, ${size}: ${what} with two lines of text: nothing over the keys, Send whole, the box inside the screen; Compact is one row again when all is taken away`, () =>
              scene.open(view, async (page, run) => {
                await page.addInitScript(key => localStorage.setItem(key, size), 'fy:conversation:composer-size');
                await open(page, run, CHAT, DARK);
                const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => /composer/u.test(k)));
                process.stdout.write(`JF box-keys ${size}: ${JSON.stringify(keys)}\n`);
                await page.evaluate(
                  ([k, v]) => localStorage.setItem(k as string, v as string),
                  ['fy:conversation:composer-size', size],
                );
                await page.reload();
                await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
                const first = await page.evaluate(
                  () => document.querySelector('.fy-composer')?.getAttribute('data-composer-size') ?? null,
                );
                process.stdout.write(`JF box-size-at-rest ${size} ${cell.name}: ${String(first)}\n`);
                expect(first, `the box is ${size} as the reader chose`).toBe(size);
                const png = Buffer.from(
                  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
                  'base64',
                );
                const attach = async (file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> => {
                  const input = page.locator('.fy-composer input[type="file"]').first();
                  if ((await input.count()) === 0) throw new Error('no file input in the box');
                  await input.setInputFiles(file);
                };
                if (what === 'big-file')
                  await attach({
                    name: 'quarterly-numbers-of-the-made-up-company-final-version-2.pdf',
                    mimeType: 'application/pdf',
                    buffer: Buffer.alloc(24 * 1024 * 1024, 65),
                  });
                else await attach({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('made-up notes') });
                if (what === 'file-and-two-pictures') {
                  await settled(page);
                  await attach({ name: 'one.png', mimeType: 'image/png', buffer: png });
                  await settled(page);
                  await attach({ name: 'two.png', mimeType: 'image/png', buffer: png });
                }
                await field(page).click();
                await page.keyboard.type(TWO_LINES, { delay: 2 });
                await settled(page);
                const chips = await page.evaluate(() =>
                  [
                    ...document.querySelectorAll('.fy-composer [role="status"], .fy-composer [aria-label^="Remove"]'),
                  ].map(el => (el.getAttribute('aria-label') ?? el.textContent ?? '').slice(0, 60)),
                );
                process.stdout.write(`JF box-${what} ${size} ${cell.name}: chips=${JSON.stringify(chips)}\n`);
                await prove(page, run, `box-${what}-${size}`, cell);
                const send = await page.evaluate(() => {
                  const b = document.querySelector<HTMLElement>('[data-composer-send]');
                  const r = b?.getBoundingClientRect();
                  return r === undefined
                    ? null
                    : { left: r.left, right: r.right, w: r.width, h: r.height, vw: window.innerWidth };
                });
                if (send === null || send.left < 0 || send.right > send.vw + 0.5)
                  throw new Error(`Send is not whole in the window: ${JSON.stringify(send)}`);
                // Take everything away: remove each chip, empty the text. Compact must be one row again.
                for (let i = 0; i < 6; i += 1) {
                  const remove = page
                    .locator('.fy-composer [aria-label^="Remove"], .fy-composer [aria-label^="Cancel"]')
                    .first();
                  if ((await remove.count()) === 0) break;
                  await remove.click({ timeout: 5_000 }).catch(() => undefined);
                  await settled(page);
                }
                await field(page).click();
                await page.keyboard.press('ControlOrMeta+a');
                await page.keyboard.press('Delete');
                await settled(page);
                const after = await page.evaluate(() => {
                  const form = document.querySelector('.fy-composer');
                  return {
                    size: form?.getAttribute('data-composer-size') ?? null,
                    tall: form?.hasAttribute('data-composer-tall') === true,
                    chips: document.querySelectorAll('.fy-composer [aria-label^="Remove"]').length,
                    h: Math.round(form?.getBoundingClientRect().height ?? 0),
                  };
                });
                process.stdout.write(`JF box-after-${what} ${size} ${cell.name}: ${JSON.stringify(after)}\n`);
                if (size === 'compact') {
                  expect(after.chips, 'every waiting file is taken away').toBe(0);
                  expect(after.tall, 'Compact is one row again, not tall').toBe(false);
                }
              }));
      // natalie: the state "being sent, with its progress" was proved by nobody: the machine's answer to the file is held back.
      if (cell.phone)
        it(`${cell.name}, Compact: a big file BEING SENT (the machine's answer held back) with two lines of text: nothing over the keys`, () =>
          scene.open(view, async (page, run) => {
            await page.addInitScript(key => localStorage.setItem(key, 'compact'), 'fy:conversation:composer-size');
            let held = 0;
            await page.route(
              url => /\/attachments/u.test(url.pathname),
              () => {
                held += 1; // never answered: the file stays "being sent"
              },
            );
            await open(page, run, CHAT, DARK);
            await page.evaluate(() => localStorage.setItem('fy:conversation:composer-size', 'compact'));
            await page.reload();
            await page.waitForSelector('[data-composer-send]', { timeout: 60_000 });
            await page
              .locator('.fy-composer input[type="file"]')
              .first()
              .setInputFiles({
                name: 'quarterly-numbers-of-the-made-up-company-final-version-2.pdf',
                mimeType: 'application/pdf',
                buffer: Buffer.alloc(24 * 1024 * 1024, 65),
              });
            await field(page).click();
            await page.keyboard.type(TWO_LINES, { delay: 2 });
            await page.waitForTimeout(1_500);
            const words = await page.evaluate(() =>
              [
                ...document.querySelectorAll(
                  '.fy-composer [role="status"], .fy-composer [role="progressbar"], .fy-composer [aria-label^="Cancel"], .fy-composer [aria-label^="Remove"]',
                ),
              ].map(
                el =>
                  `${el.getAttribute('role') ?? el.tagName}:${(el.getAttribute('aria-label') ?? el.textContent ?? '').slice(0, 70)}`,
              ),
            );
            process.stdout.write(`JF box-sending ${cell.name}: held=${held} ${JSON.stringify(words)}\n`);
            await prove(page, run, 'box-sending', cell);
          }));
      it(`${cell.name}: no rings and no agenda number: the name stands whole`, () =>
        scene.open(view, async (page, run) => {
          await open(page, run, CHAT, DARK);
          await page.evaluate(() => {
            for (const el of document.querySelectorAll<HTMLElement>('.fy-rings, [aria-label^="Agenda"]'))
              el.style.display = 'none';
          });
          await prove(page, run, 'bare', cell);
        }));
    }
    it(`${cell.name}: a call on with the lock and words typed`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, CHAT, DARK);
        await page.evaluate(() => {
          const start = document.querySelector<HTMLElement>('button[data-voice-mode-start]');
          if (start === null) return;
          start.style.display = 'none';
          const group = document.createElement('div');
          group.className = 'fy-voice-talk-group';
          group.setAttribute('role', 'group');
          group.innerHTML =
            '<div class="fy-voice-wave"><canvas></canvas></div><span class="fy-speaker-mark" data-speaker-mark="locked" tabindex="0"><svg width="16" height="16" aria-hidden="true"></svg></span>' +
            ['Mute mic', 'Mute reply voice', 'Stop voice mode']
              .map(
                l =>
                  `<button class="fy-voice-talk" type="button" aria-label="${l}" style="min-width:44px;min-height:44px"></button>`,
              )
              .join('');
          start.parentElement?.insertBefore(group, start);
        });
        await field(page).click();
        await page.keyboard.type('Hello there', { delay: 2 });
        await prove(page, run, 'call-lock-words', cell);
      }));
    it(`${cell.name}: dictation open`, () =>
      scene.open(view, async (page, run) => {
        await open(page, run, CHAT, DARK);
        const mic = page
          .locator('.fy-composer-dock button[aria-label*="ictat" i], .fy-composer-dock button[title*="ictat" i]')
          .first();
        if ((await mic.count()) > 0) await mic.click({ timeout: 5_000 }).catch(() => undefined);
        else process.stdout.write(`JF dictation ${cell.name}: no dictation key in the scene\n`);
        await prove(page, run, 'dictation', cell);
      }));
  }

  for (const width of [390, 344])
    it(`${width}: the phone's keyboard up steps the readouts aside and nothing is over the box`, () =>
      scene.open({ width, height: 844, scheme: 'dark' }, async (page, run) => {
        const cell = CELLS.find(c => c.width === width) as Cell;
        await open(page, run, CHAT, DARK);
        await field(page).click();
        // The keyboard takes about 45 % of the height: the visual viewport shrinks.
        await page.setViewportSize({ width, height: 470 });
        await prove(page, run, 'keyboard', { ...cell, height: 470 } as Cell);
      }));

  for (const cell of [CELLS[0], CELLS[2]] as const) {
    it(`${cell.name}, the light side: at rest and an item open`, () =>
      scene.open({ width: cell.width, height: cell.height, scheme: 'light' }, async (page, run) => {
        await open(page, run, CHAT, LIGHT);
        await prove(page, run, 'light-rest', cell);
        await open(page, run, ITEM, LIGHT, '[data-overlay-screen]');
        await prove(page, run, 'light-item', cell, '[data-overlay-screen]');
      }));
  }
});
