/**
 * THROWAWAY (`wip/lock-chrome-*`, never merged; nothing here stays): pictures and measures of the voice lock's "how strict" piece in a
 * REAL Chrome, dark, at 390 (a phone: touch, the phone composer) and 1440 (a mouse), over `fixtures/lock-chrome-scene.tsx`.
 *
 * Pictures are JPEG (quality 78) in `FY_LOCK_PICTURES`; every measure is printed as one `LOCKMEASURE` line and written to
 * `measures.json` beside the pictures. A case records everything it sees FIRST and judges at its end, so a failed rule never hides
 * the numbers or the pictures. No real phone, no microphone, no stream and no daemon is part of this.
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { settled, type VisualRun, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const OUT = process.env.FY_LOCK_PICTURES ?? '';
const scene = visualScene({ entry: 'fixtures/lock-chrome-scene.tsx', from: import.meta.dir });
/** Pictures at 1x: they are read, not printed, and a 2x phone shot is four times the bytes to pull. */
const ONE_X = { deviceScaleFactor: 1 } as const;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
  readonly b: number;
}
interface KeyBox {
  readonly what: string;
  readonly box: Box | null;
}
interface CallMeasure {
  readonly viewport: { w: number; h: number; coarse: boolean; fine: boolean; hover: boolean; dpr: number };
  readonly mark: string | null;
  readonly level: string | null;
  readonly name: string | null;
  readonly title: string | null;
  readonly lock: Box | null;
  readonly computed: { minHeight: string; minWidth: string; width: string; height: string; fontSize: string } | null;
  readonly word: { text: string; box: Box; cut: boolean; insideButton: boolean } | null;
  readonly keys: readonly KeyBox[];
  readonly field: Box | null;
  readonly group: Box | null;
  readonly row: Box | null;
  readonly oneLine: boolean;
  readonly lockInsideRow: boolean;
  readonly overlapWithLock: readonly string[];
  readonly pairOverlaps: readonly string[];
  readonly rowOverflowX: number | null;
  readonly pageOverflowX: number;
  /** Whether the page's stylesheet carries Conversation's real rule for the composer row's buttons. */
  readonly realRowRule: boolean;
  readonly stored: string | null;
}
interface MenuRow {
  readonly key: string | null;
  readonly role: string | null;
  readonly checked: string | null;
  readonly mark: boolean;
  readonly label: string | null;
  readonly box: Box;
  readonly height: number;
  readonly hint: string | null;
  readonly hintLines: number;
  readonly labelCut: boolean | null;
  readonly wholeOnScreen: boolean;
  readonly covered: boolean;
  readonly focus: boolean;
}
interface MenuMeasure {
  readonly open: boolean;
  readonly inTopLayer?: boolean;
  readonly box?: Box;
  readonly lock?: Box | null;
  readonly opensUpward?: boolean;
  readonly clearsTheLock?: boolean;
  readonly onScreen?: boolean;
  readonly heading?: string | null;
  readonly headingCovered?: boolean | null;
  readonly rows?: readonly MenuRow[];
  readonly scrollable?: boolean;
  readonly scrollHeight?: number;
  readonly clientHeight?: number;
  readonly maxHeight?: string;
  readonly viewport?: { w: number; h: number };
  readonly whole?: boolean;
  readonly nothingOverIt?: boolean;
  readonly focus?: string | null;
}
interface SettingsMeasure {
  readonly lockRow: boolean;
  readonly onlyMyVoice: string | null;
  readonly strictRow: boolean;
  readonly strictLevel: string | null;
  readonly chosen: string | null;
  readonly strictName: string | null;
  readonly strictHint: string | null;
  readonly stored: string | null;
}

interface Check {
  readonly ok: boolean;
  readonly say: string;
}
const report: {
  readonly name: string;
  readonly chrome: string;
  readonly checks: readonly Check[];
  readonly seen: Record<string, unknown>;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
}[] = [];

/** One case's notebook: what was seen, and the rules judged at the end. */
class Seen {
  readonly checks: Check[] = [];
  readonly seen: Record<string, unknown> = {};
  readonly consoleErrors: string[] = [];
  constructor(
    readonly name: string,
    readonly page: Page,
  ) {
    page.on('console', message => {
      if (message.type() === 'error') this.consoleErrors.push(message.text().slice(0, 300));
    });
  }
  that(ok: boolean, say: string): void {
    this.checks.push({ ok, say });
  }
  note(key: string, value: unknown): void {
    this.seen[key] = value;
  }
  finish(errors: readonly string[], chrome: string): void {
    const failed = this.checks.filter(check => !check.ok);
    report.push({ name: this.name, chrome, checks: this.checks, seen: this.seen, pageErrors: errors, consoleErrors: this.consoleErrors });
    console.log(`LOCKCASE ${this.name}: ${String(this.checks.length - failed.length)} pass, ${String(failed.length)} fail; page errors ${String(errors.length)}; console errors ${String(this.consoleErrors.length)}`);
    for (const check of failed) console.log(`  FAILED ${this.name}: ${check.say}`);
    console.log(`LOCKMEASURE ${this.name} ${JSON.stringify(this.seen)}`);
    expect(failed.map(check => check.say), `${this.name}: rules that did not hold`).toEqual([]);
    expect(errors, `${this.name}: page errors`).toEqual([]);
  }
}

afterAll(async () => {
  if (OUT === '') return;
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, 'measures.json'), JSON.stringify(report, null, 2));
});

const shot = async (page: Page, name: string): Promise<void> => {
  if (OUT === '') return;
  await page.screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 78 });
  console.log(`LOCKSHOT ${name}.jpg`);
};

/** Two frames: React's effects after a key or a press have run by then (where the focus is, what a store change drew). */
const frames = async (page: Page): Promise<void> => {
  await page.evaluate(
    () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
};

const calm = async (page: Page, seen: Seen, tag: string): Promise<void> => {
  try {
    await settled(page, { within: 8000 });
  } catch (error) {
    seen.note(`${tag}SettledProblem`, error instanceof Error ? error.message.slice(0, 300) : String(error));
  }
};

const callMeasure = (page: Page): Promise<CallMeasure> =>
  page.evaluate(() => {
    const r1 = (n: number): number => Math.round(n * 10) / 10;
    type B = { x: number; y: number; w: number; h: number; r: number; b: number };
    const box = (element: Element | null): B | null => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return { x: r1(rect.left), y: r1(rect.top), w: r1(rect.width), h: r1(rect.height), r: r1(rect.right), b: r1(rect.bottom) };
    };
    const shown = (element: Element | null): boolean => {
      if (element === null) return false;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };
    const q = (selector: string): Element | null => document.querySelector(selector);
    const overlap = (a: B, b: B): number =>
      Math.max(0, Math.min(a.r, b.r) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y));
    const inside = (inner: B | null, outer: B | null): boolean =>
      inner !== null && outer !== null && inner.x >= outer.x - 1 && inner.r <= outer.r + 1 && inner.y >= outer.y - 1 && inner.b <= outer.b + 1;
    const button = q('.fy-speaker-mark__button');
    const word = q('.fy-speaker-mark__word');
    const group = q('[data-voice-mode-controls]');
    const row = q('.fy-composer-row');
    const mine = box(button);
    const style = button === null ? null : getComputedStyle(button);
    const keys: { what: string; box: B | null }[] = [];
    for (const element of group?.children ?? []) {
      if (!shown(element)) continue;
      const what = element.getAttribute('aria-label') ?? [...element.classList].join('.');
      keys.push({ what: what === 'fy-speaker-mark' ? 'lock' : what, box: what === 'fy-speaker-mark' ? mine : box(element) });
    }
    const parts = [...keys];
    for (const [what, element] of [
      ['attach', q('[data-composer-dock="start"] button')],
      ['send', q('[data-composer-send]')],
    ] as const)
      if (shown(element)) keys.push({ what, box: box(element) });
    const overlapWithLock =
      mine === null
        ? []
        : keys.filter(key => key.what !== 'lock' && key.box !== null && overlap(mine, key.box) > 0.01).map(key => key.what);
    const pairOverlaps: string[] = [];
    for (let i = 0; i < keys.length; i += 1)
      for (let j = i + 1; j < keys.length; j += 1) {
        const a = keys[i]?.box;
        const b = keys[j]?.box;
        if (a != null && b != null && overlap(a, b) > 0.01) pairOverlaps.push(`${String(keys[i]?.what)} x ${String(keys[j]?.what)}`);
      }
    const groupBox = box(group);
    const centerY = groupBox === null ? 0 : (groupBox.y + groupBox.b) / 2;
    const wordBox = box(word);
    const rowBox = box(row);
    let realRowRule = false;
    for (const sheet of document.styleSheets) {
      let rules: CSSRule[] = [];
      try {
        rules = [...sheet.cssRules];
      } catch {
        continue;
      }
      const walk = (list: CSSRule[]): void => {
        for (const rule of list) {
          if (rule.cssText.includes('.fy-composer .fy-composer-row button')) realRowRule = true;
          if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule || rule instanceof CSSLayerBlockRule)
            walk([...rule.cssRules]);
        }
      };
      walk(rules);
    }
    return {
      viewport: {
        w: innerWidth,
        h: innerHeight,
        coarse: matchMedia('(pointer: coarse)').matches,
        fine: matchMedia('(pointer: fine)').matches,
        hover: matchMedia('(hover: hover)').matches,
        dpr: devicePixelRatio,
      },
      mark: q('.fy-speaker-mark')?.getAttribute('data-speaker-mark') ?? null,
      level: button?.getAttribute('data-speaker-level') ?? null,
      name: button?.getAttribute('aria-label') ?? null,
      title: button?.getAttribute('title') ?? null,
      lock: mine,
      computed:
        style === null
          ? null
          : { minHeight: style.minHeight, minWidth: style.minWidth, width: style.width, height: style.height, fontSize: style.fontSize },
      word:
        shown(word) && wordBox !== null
          ? {
              text: word?.textContent ?? '',
              box: wordBox,
              cut: (word?.scrollWidth ?? 0) > (word?.clientWidth ?? 0) + 1,
              insideButton: inside(wordBox, mine),
            }
          : null,
      keys,
      group: groupBox,
      row: rowBox,
      oneLine: parts.length >= 5 && parts.every(key => key.box !== null && Math.abs((key.box.y + key.box.b) / 2 - centerY) <= 3),
      field: box(q('.fy-composer-input-layer textarea')),
      lockInsideRow: rowBox === null ? true : inside(mine, rowBox),
      overlapWithLock,
      pairOverlaps,
      rowOverflowX: row === null ? null : row.scrollWidth - row.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      realRowRule,
      stored: localStorage.getItem('fy:voice:live-settings'),
    };
  });

const menuMeasure = (page: Page): Promise<MenuMeasure> =>
  page.evaluate(() => {
    const r1 = (n: number): number => Math.round(n * 10) / 10;
    type B = { x: number; y: number; w: number; h: number; r: number; b: number };
    const box = (element: Element): B => {
      const rect = element.getBoundingClientRect();
      return { x: r1(rect.left), y: r1(rect.top), w: r1(rect.width), h: r1(rect.height), r: r1(rect.right), b: r1(rect.bottom) };
    };
    const overlap = (a: B, b: B): number =>
      Math.max(0, Math.min(a.r, b.r) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y));
    const menu = document.querySelector('[data-context-menu]');
    if (menu === null) return { open: false };
    const layer = document.querySelector('[data-context-menu-layer]');
    const lockElement = document.querySelector('.fy-speaker-mark__button');
    const m = box(menu);
    const l = lockElement === null ? null : box(lockElement);
    const seenBox = { x: Math.max(m.x, 0), y: Math.max(m.y, 0), r: Math.min(m.r, innerWidth), b: Math.min(m.b, innerHeight) };
    const coveredAt = (x: number, y: number): boolean => {
      const top = document.elementsFromPoint(x, y)[0];
      return top === undefined || !menu.contains(top);
    };
    const rows = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].map(element => {
      const b = box(element);
      const hint = element.querySelector('[data-menu-hint]');
      const label = element.querySelector('span.truncate');
      const hintBox = hint === null ? null : box(hint);
      const lineHeight = hint === null ? 1 : Number.parseFloat(getComputedStyle(hint).lineHeight) || 1;
      return {
        key: element.getAttribute('data-menu-key'),
        role: element.getAttribute('role'),
        checked: element.getAttribute('aria-checked'),
        mark: element.querySelector('[data-menu-check]') !== null,
        label: label?.textContent ?? null,
        box: b,
        height: b.h,
        hint: hint?.textContent ?? null,
        hintLines: hintBox === null ? 0 : Math.round(hintBox.h / lineHeight),
        labelCut: label === null ? null : label.scrollWidth > label.clientWidth + 1,
        wholeOnScreen: b.x >= seenBox.x - 0.5 && b.r <= seenBox.r + 0.5 && b.y >= seenBox.y - 0.5 && b.b <= seenBox.b + 0.5,
        covered: coveredAt(b.x + 14, b.y + Math.min(10, b.h / 2)),
        focus: document.activeElement === element,
      };
    });
    const heading = menu.querySelector('[data-menu-heading]');
    const headingBox = heading === null ? null : box(heading);
    const scrollable = menu.scrollHeight > menu.clientHeight + 1;
    return {
      open: true,
      inTopLayer: layer instanceof HTMLElement ? layer.matches(':popover-open') : false,
      box: m,
      lock: l,
      opensUpward: l === null ? false : m.b <= l.y + 1,
      clearsTheLock: l === null ? false : overlap(m, l) === 0,
      onScreen: m.x >= 0 && m.y >= 0 && m.r <= innerWidth && m.b <= innerHeight,
      heading: heading?.textContent ?? null,
      headingCovered: headingBox === null ? null : coveredAt(headingBox.x + 8, headingBox.y + headingBox.h / 2),
      rows,
      scrollable,
      scrollHeight: menu.scrollHeight,
      clientHeight: menu.clientHeight,
      maxHeight: getComputedStyle(menu).maxHeight,
      viewport: { w: innerWidth, h: innerHeight },
      whole: rows.length === 3 && rows.every(row => row.wholeOnScreen) && !scrollable,
      nothingOverIt: rows.every(row => !row.covered) && headingBox !== null && !coveredAt(headingBox.x + 8, headingBox.y + headingBox.h / 2),
      focus: document.activeElement?.getAttribute('data-menu-key') ?? null,
    };
  });

const settingsRead = (page: Page): Promise<SettingsMeasure> =>
  page.evaluate(() => {
    const strict = document.querySelector('[data-setting-id="voice-mode-speaker-strictness"]');
    const lock = document.querySelector('[data-setting-id="voice-mode-speaker-lock"]');
    const chosen = strict?.querySelector('[role="radio"][aria-checked="true"]');
    return {
      lockRow: lock !== null,
      onlyMyVoice: lock?.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? null,
      strictRow: strict !== null,
      strictLevel:
        strict?.getAttribute('data-lock-level') ??
        strict?.closest('[data-lock-level]')?.getAttribute('data-lock-level') ??
        null,
      chosen: chosen?.getAttribute('data-segment') ?? null,
      strictName: strict?.querySelector('[data-setting-label] span')?.textContent ?? null,
      strictHint: strict?.querySelector('[data-setting-hint]')?.textContent ?? null,
      stored: localStorage.getItem('fy:voice:live-settings'),
    };
  });

const active = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body) return 'body';
    if (element.matches('.fy-speaker-mark__button')) return 'lock';
    const key = element.getAttribute('data-menu-key');
    if (key !== null) return `row:${key}`;
    return element.getAttribute('aria-label') ?? element.tagName.toLowerCase();
  });

type Press = (locator: Locator) => Promise<void>;
const pressWith =
  (touch: boolean): Press =>
  async locator =>
    await (touch ? locator.tap() : locator.click());

const LEVEL_WORD = { loose: 'Loose', normal: 'Normal', strict: 'Strict' } as const;

/** The rules of the lock in the call's key group (items 1, 3 and 4). */
const judgeCall = (seen: Seen, tag: string, measure: CallMeasure, level: keyof typeof LEVEL_WORD): void => {
  const lock = measure.lock;
  seen.that(measure.level === level && measure.name === `Voice lock: ${LEVEL_WORD[level]}`, `${tag}: its name is "Voice lock: ${LEVEL_WORD[level]}" (seen ${String(measure.name)}, level ${String(measure.level)})`);
  seen.that(lock !== null, `${tag}: the lock button is on the page`);
  if (lock === null) return;
  seen.that(measure.oneLine, `${tag}: the lock and its keys are on one line`);
  seen.that(measure.overlapWithLock.length === 0, `${tag}: no key is covered by the lock's press area (${measure.overlapWithLock.join(', ') || 'none'})`);
  seen.that(measure.pairOverlaps.length === 0, `${tag}: no two keys overlap (${measure.pairOverlaps.join(', ') || 'none'})`);
  seen.that(measure.lockInsideRow, `${tag}: the lock is inside the composer row`);
  seen.that((measure.rowOverflowX ?? 0) <= 0 && measure.pageOverflowX <= 0, `${tag}: nothing makes the row or the page scroll sideways (row ${String(measure.rowOverflowX)}, page ${String(measure.pageOverflowX)})`);
  if (measure.word !== null)
    seen.that(!measure.word.cut && measure.word.insideButton, `${tag}: the word "${measure.word.text}" is whole and inside the button`);
  if (measure.viewport.coarse) seen.that(lock.w >= 44 && lock.h >= 44, `${tag}: with a finger the press area is at least 44 x 44 (seen ${String(lock.w)} x ${String(lock.h)})`);
  else seen.that(lock.h >= 28, `${tag}: with a mouse the press area is at least 28 high (seen ${String(lock.h)})`);
};

/** The rules of the open menu (items 2 and 4). */
const judgeMenu = (seen: Seen, tag: string, menu: MenuMeasure, level: keyof typeof LEVEL_WORD, coarse: boolean): void => {
  seen.that(menu.open, `${tag}: the menu opens`);
  if (!menu.open || menu.box === undefined || menu.rows === undefined) return;
  const rows = menu.rows;
  seen.note(`${tag}Menu`, menu);
  seen.that(menu.inTopLayer === true, `${tag}: the menu is drawn in the browser's top layer`);
  seen.that(menu.onScreen === true, `${tag}: the menu's box is on screen (x ${String(menu.box.x)}..${String(menu.box.r)}, y ${String(menu.box.y)}..${String(menu.box.b)} in ${String(menu.viewport?.w)} x ${String(menu.viewport?.h)})`);
  seen.that(menu.opensUpward === true && menu.clearsTheLock === true, `${tag}: the menu opens upward and stands off the lock`);
  seen.that(menu.heading === 'How strict. Counts at once.', `${tag}: the heading reads "How strict. Counts at once." (seen ${String(menu.heading)})`);
  seen.that(
    rows.map(row => row.key).join(',') === 'loose,normal,strict',
    `${tag}: three rows, Loose, Normal, Strict (seen ${rows.map(row => String(row.key)).join(',') || 'none'})`,
  );
  seen.that(rows.length === 3 && rows.every(row => (row.hint ?? '').length > 8), `${tag}: every row has a line of its own`);
  seen.that(
    rows.filter(row => row.checked === 'true').map(row => row.key).join(',') === level && rows.filter(row => row.checked === 'true').every(row => row.mark),
    `${tag}: the mark is at ${LEVEL_WORD[level]} (marked: ${rows.filter(row => row.mark).map(row => String(row.key)).join(',') || 'none'})`,
  );
  seen.that(rows.every(row => row.labelCut !== true), `${tag}: no row's label is cut`);
  seen.that(menu.nothingOverIt === true, `${tag}: nothing is drawn over the menu`);
  seen.that(menu.whole === true, `${tag}: the menu stays whole on screen (scrolls inside: ${String(menu.scrollable)}, ${String(menu.scrollHeight)} px of rows in ${String(menu.clientHeight)} px, max-height ${String(menu.maxHeight)})`);
  if (coarse) {
    const shortest = Math.min(...rows.map(row => row.height));
    seen.that(shortest >= 44, `${tag}: with a finger every row is at least 44 high (seen ${rows.map(row => String(row.height)).join(', ')})`);
  }
  seen.note(`${tag}MenuRows`, rows.map(row => ({ key: row.key, h: row.height, hintLines: row.hintLines, y: row.box.y, b: row.box.b, focus: row.focus })));
};

const openCall = async (page: Page, run: VisualRun, seen: Seen, tag: string, query: string): Promise<CallMeasure> => {
  await run.goto(`/?view=call&theme=studio-dark&wave=1${query}`);
  await page.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
  await calm(page, seen, tag);
  return await callMeasure(page);
};

const openMenu = async (page: Page, press: Press): Promise<void> => {
  await press(page.locator('.fy-speaker-mark__button'));
  await page.locator('[data-context-menu]').waitFor({ state: 'visible' });
  await page.locator('[data-context-menu] [data-menu-key]').first().waitFor({ state: 'visible' });
};
const menuGone = async (page: Page): Promise<void> => {
  await page.locator('[data-context-menu]').waitFor({ state: 'detached' });
};

/** Learning, asking and locked (Loose, Normal, Strict) with the menu, for one width. */
const callFlow = async (page: Page, run: VisualRun, seen: Seen, tag: string, phone: boolean, query: string): Promise<void> => {
  const press = pressWith(phone);
  for (const mark of ['learning', 'asking'] as const) {
    const measure = await openCall(page, run, seen, `${tag}${mark}`, `${query}&mark=${mark}`);
    seen.note(`${tag}Call_${mark}`, measure);
    seen.that(measure.mark === mark && measure.word === null, `${tag} ${mark}: the icon alone, no word beside it`);
    const sentence = await page.evaluate(() => (globalThis as unknown as { __scene?: { sentence?: string } }).__scene?.sentence ?? null);
    seen.that(measure.name === sentence, `${tag} ${mark}: its name is the sentence (seen "${String(measure.name)}"; the scene set "${String(sentence)}")`);
    seen.that(
      measure.lockInsideRow && measure.oneLine && measure.overlapWithLock.length === 0 && measure.pairOverlaps.length === 0,
      `${tag} ${mark}: the lock covers no key and every key is on one line (${[...measure.overlapWithLock, ...measure.pairOverlaps].join(', ') || 'none'})`,
    );
    await shot(page, `${tag}-call-${mark}`);
  }
  const normal = await openCall(page, run, seen, `${tag}locked`, `${query}&mark=locked`);
  seen.note(`${tag}Call_locked_normal`, normal);
  if (phone)
    seen.that(normal.word === null && normal.viewport.w < 440, `${tag}: under 440 px wide the word is hidden, the lock is the icon alone (its word stays in the name)`);
  else seen.that(normal.word?.text === 'Normal', `${tag}: the word "Normal" is drawn beside the icon (seen ${String(normal.word?.text)})`);
  judgeCall(seen, `${tag} locked Normal`, normal, 'normal');
  await shot(page, `${tag}-call-locked-normal`);

  await openMenu(page, press);
  await calm(page, seen, `${tag}menu`);
  judgeMenu(seen, `${tag} menu`, await menuMeasure(page), 'normal', phone);
  await shot(page, `${tag}-menu-normal`);
  await press(page.locator('[data-menu-key="loose"]'));
  await menuGone(page);
  await frames(page);
  const loose = await callMeasure(page);
  seen.note(`${tag}Call_locked_loose`, { lock: loose.lock, word: loose.word, name: loose.name, level: loose.level, oneLine: loose.oneLine, overlapWithLock: loose.overlapWithLock });
  judgeCall(seen, `${tag} locked Loose`, loose, 'loose');
  await shot(page, `${tag}-call-locked-loose`);

  await openMenu(page, press);
  const looseMenu = await menuMeasure(page);
  seen.that(looseMenu.rows?.filter(row => row.checked === 'true').map(row => row.key).join(',') === 'loose', `${tag}: after choosing Loose the mark is at Loose`);
  await press(page.locator('[data-menu-key="strict"]'));
  await menuGone(page);
  await frames(page);
  const strict = await callMeasure(page);
  seen.note(`${tag}Call_locked_strict`, { lock: strict.lock, word: strict.word, name: strict.name, level: strict.level, oneLine: strict.oneLine, overlapWithLock: strict.overlapWithLock, stored: strict.stored });
  judgeCall(seen, `${tag} locked Strict`, strict, 'strict');
  await shot(page, `${tag}-call-locked-strict`);

  await openMenu(page, press);
  const strictMenu = await menuMeasure(page);
  seen.that(strictMenu.rows?.filter(row => row.checked === 'true').map(row => row.key).join(',') === 'strict', `${tag}: after choosing Strict the mark is at Strict`);
  // A press beside the menu (a free corner of the page) closes it and chooses nothing.
  const corner = { x: 6, y: 6 } as const;
  if (phone) await page.locator('[data-context-menu-dismiss]').tap({ position: corner });
  else await page.locator('[data-context-menu-dismiss]').click({ position: corner });
  await menuGone(page);
  const afterOutside = await callMeasure(page);
  seen.that(afterOutside.level === 'strict', `${tag}: a press beside the menu closes it and changes nothing (level ${String(afterOutside.level)})`);
  seen.that((await page.locator('.fy-speaker-mark__button').getAttribute('aria-expanded')) === 'false', `${tag}: the lock says the menu is closed`);
  // Back to Normal for the cases that follow.
  await openMenu(page, press);
  await press(page.locator('[data-menu-key="normal"]'));
  await menuGone(page);
};

/** Item 6: Tab, arrows, Escape on the open menu. */
const keyboardWalk = async (page: Page, run: VisualRun, seen: Seen, tag: string, query: string): Promise<void> => {
  const lock = page.locator('.fy-speaker-mark__button');
  await openCall(page, run, seen, `${tag}keys`, `${query}&mark=locked`);
  await page.locator('textarea').focus();
  await page.keyboard.press('Tab');
  const afterTab = await active(page);
  seen.that(afterTab === 'lock', `${tag}: Tab from the box reaches the lock (focus on ${afterTab})`);
  seen.note(`${tag}TipWhileTheKeyboardIsOnTheLock`, await page.evaluate(() => { const tip = document.querySelector('.fy-speaker-mark__tip'); return tip === null ? 'no tip element' : getComputedStyle(tip).display; }));
  await page.keyboard.press('Enter');
  await page.locator('[data-context-menu]').waitFor({ state: 'visible' });
  await frames(page);
  const walk: string[] = [`open>${await active(page)}`];
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
    await page.keyboard.press(key);
    await frames(page);
    walk.push(`${key}>${await active(page)}`);
  }
  seen.note(`${tag}ArrowWalk`, walk);
  seen.that(walk[0] === 'open>row:loose', `${tag}: the focus lands on the first row when the menu opens (${String(walk[0])})`);
  seen.that(walk[1] === 'ArrowDown>row:normal' && walk[2] === 'ArrowDown>row:strict', `${tag}: ArrowDown walks the rows downward (${walk.slice(1, 3).join(', ')})`);
  seen.that(walk[3] === 'ArrowDown>row:loose', `${tag}: ArrowDown wraps at the end (${String(walk[3])})`);
  seen.that(walk[4] === 'ArrowUp>row:strict', `${tag}: ArrowUp walks back (${String(walk[4])})`);
  seen.that(walk[5] === 'Home>row:loose' && walk[6] === 'End>row:strict', `${tag}: Home and End jump to the ends (${walk.slice(5).join(', ')})`);
  await shot(page, `${tag}-menu-keys`);
  await page.keyboard.press('Enter');
  await menuGone(page);
  await frames(page);
  seen.note(`${tag}FocusAfterAChoice`, await active(page));
  seen.that((await lock.getAttribute('data-speaker-level')) === 'strict', `${tag}: Enter on the walked row (Strict) chooses it (level ${String(await lock.getAttribute('data-speaker-level'))})`);
  // Escape closes the menu and hands the focus back.
  await lock.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-context-menu]').waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await menuGone(page);
  await frames(page);
  const afterEscape = await active(page);
  seen.that(afterEscape === 'lock', `${tag}: Escape closes the menu and the focus is back on the lock (focus on ${afterEscape})`);
  seen.that((await lock.getAttribute('aria-expanded')) === 'false', `${tag}: the lock says the menu is closed after Escape`);
  // Tab while the menu is open.
  await lock.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-context-menu]').waitFor({ state: 'visible' });
  await page.keyboard.press('Tab');
  await menuGone(page);
  await frames(page);
  const afterTabWhileOpen = await active(page);
  seen.note(`${tag}TabWhileOpen`, `menu closed; focus on ${afterTabWhileOpen}`);
  // Normal again.
  await openMenu(page, pressWith(false));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await menuGone(page);
  seen.note(`${tag}LevelAfterKeys`, await lock.getAttribute('data-speaker-level'));
};

/** Item 5: the "How strict" row in Settings, its record, and the same word on the call. */
const settingsFlow = async (page: Page, run: VisualRun, seen: Seen, tag: string, phone: boolean): Promise<void> => {
  const press = pressWith(phone);
  const settings = '/d/ws/settings/voice/voice-mode?theme=studio-dark';
  const strictRow = '[data-setting-id="voice-mode-speaker-strictness"]';
  const lockSwitch = '[data-setting-id="voice-mode-speaker-lock"] [role="switch"]';
  await run.goto(settings);
  await page.locator('[data-setting-id="voice-mode-speaker-lock"]').waitFor({ state: 'visible' });
  await calm(page, seen, `${tag}settingsOff`);
  const off = await settingsRead(page);
  seen.note(`${tag}SettingsWhileOnlyMyVoiceIsOff`, off);
  seen.that(off.lockRow && off.onlyMyVoice === 'false' && !off.strictRow, `${tag}: while "Only my voice" is off the "How strict" row is not drawn`);
  await press(page.locator(lockSwitch));
  await page.locator(strictRow).waitFor({ state: 'visible' });
  await calm(page, seen, `${tag}settingsOn`);
  const on = await settingsRead(page);
  seen.note(`${tag}SettingsAfterOnlyMyVoiceIsOn`, on);
  seen.that(on.onlyMyVoice === 'true' && on.strictRow && on.strictLevel === 'normal' && on.chosen === 'normal', `${tag}: with "Only my voice" on the row is there and says Normal (level ${String(on.strictLevel)}, chosen ${String(on.chosen)})`);
  seen.that(on.strictName === 'How strict', `${tag}: the row is named "How strict" (seen ${String(on.strictName)})`);
  await page.locator(strictRow).scrollIntoViewIfNeeded();
  await shot(page, `${tag}-settings-on`);

  await press(page.locator(`${strictRow} [data-segment="strict"]`));
  await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('data-lock-level') === 'strict', strictRow);
  const strict = await settingsRead(page);
  seen.note(`${tag}SettingsAfterStrict`, strict);
  seen.that(strict.strictLevel === 'strict' && strict.chosen === 'strict', `${tag}: Strict is chosen (level ${String(strict.strictLevel)}, chosen ${String(strict.chosen)})`);
  const storedNow = JSON.parse(strict.stored ?? '{}') as { lockLevel?: string; format?: number; lockToMyVoice?: boolean };
  seen.that(storedNow.lockLevel === 'strict' && storedNow.format === 1 && storedNow.lockToMyVoice === true, `${tag}: the record fy:voice:live-settings holds lockLevel strict (seen ${String(strict.stored)})`);

  await page.reload();
  await page.locator(strictRow).waitFor({ state: 'visible' });
  await calm(page, seen, `${tag}settingsReloaded`);
  const reloaded = await settingsRead(page);
  seen.note(`${tag}SettingsAfterReload`, reloaded);
  seen.that(reloaded.onlyMyVoice === 'true' && reloaded.strictRow && reloaded.strictLevel === 'strict' && reloaded.chosen === 'strict', `${tag}: after a reload of the page Strict is still chosen`);
  const storedAfter = JSON.parse(reloaded.stored ?? '{}') as { lockLevel?: string };
  seen.that(storedAfter.lockLevel === 'strict', `${tag}: after the reload the record still says lockLevel strict`);
  await page.locator(strictRow).scrollIntoViewIfNeeded();
  await shot(page, `${tag}-settings-strict-reloaded`);

  // The same word on the call.
  const call = await openCall(page, run, seen, `${tag}callAfterSettings`, `&mark=locked${phone ? '&phone=1' : ''}`);
  seen.note(`${tag}CallAfterSettings`, { level: call.level, name: call.name, word: call.word?.text ?? null, lock: call.lock });
  seen.that(call.level === 'strict' && call.name === 'Voice lock: Strict', `${tag}: the lock on the call says Strict too (name ${String(call.name)}, level ${String(call.level)})`);
  if (!phone) seen.that(call.word?.text === 'Strict', `${tag}: the word Strict is drawn beside the icon`);
  await shot(page, `${tag}-call-after-settings`);

  // And the other way: a choice made on the call is what Settings shows.
  await openMenu(page, press);
  await press(page.locator('[data-menu-key="loose"]'));
  await menuGone(page);
  await run.goto(settings);
  await page.locator(strictRow).waitFor({ state: 'visible' });
  const back = await settingsRead(page);
  seen.note(`${tag}SettingsAfterAChoiceOnTheCall`, back);
  seen.that(back.strictLevel === 'loose' && back.chosen === 'loose', `${tag}: Loose chosen on the call is what Settings shows (level ${String(back.strictLevel)}, chosen ${String(back.chosen)})`);
};

const chromeVersion = async (page: Page): Promise<string> =>
  await page.evaluate(() => {
    const raw = navigator.userAgent.match(/Chrome\/([\d.]+)/u);
    return raw === null ? navigator.userAgent : `Chrome ${String(raw[1])}`;
  });

describe('the voice lock and how strict it is, in a real Chrome (throwaway pictures and measures)', () => {
  it('390, a phone: the lock, its menu, learning and asking, the keys, words typed, the lock alone', () =>
    scene.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('390-phone', page);
      const chrome = await chromeVersion(page);
      try {
        await callFlow(page, run, seen, '390', true, '&phone=1');
        await keyboardWalk(page, run, seen, '390', '&phone=1');

        const typed = await openCall(page, run, seen, '390typed', '&phone=1&mark=locked&typed=1');
        seen.note('390Call_typed', typed);
        seen.that(typed.keys.some(key => key.what === 'send'), '390 with words typed: Send is drawn');
        seen.that(typed.overlapWithLock.length === 0 && typed.pairOverlaps.length === 0, `390 with words typed: no key overlaps another (${[...typed.overlapWithLock, ...typed.pairOverlaps].join(', ') || 'none'})`);
        await shot(page, '390-call-typed');

        await run.goto('/?view=bare&theme=studio-dark&mark=locked');
        await page.locator('.fy-speaker-mark__button').waitFor({ state: 'visible' });
        await calm(page, seen, '390bare');
        const bare = await callMeasure(page);
        seen.note('390BareLock', { lock: bare.lock, computed: bare.computed, word: bare.word?.text ?? null, name: bare.name });
        seen.that((bare.lock?.w ?? 0) >= 44 && (bare.lock?.h ?? 0) >= 44, `390: the lock alone (no composer rule) is at least 44 x 44 with a finger (seen ${String(bare.lock?.w)} x ${String(bare.lock?.h)})`);
        seen.that(bare.word === null, '390: the lock alone under 440 px is the icon alone');
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));

  it('1440, a mouse: the lock with Loose, Normal and Strict, its menu, learning and asking, the keys', () =>
    scene.open({ width: 1440, height: 900, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('1440-mouse', page);
      const chrome = await chromeVersion(page);
      try {
        await callFlow(page, run, seen, '1440', false, '');
        await keyboardWalk(page, run, seen, '1440', '');
        await run.goto('/?view=bare&theme=studio-dark&mark=locked');
        await page.locator('.fy-speaker-mark__button').waitFor({ state: 'visible' });
        await calm(page, seen, '1440bare');
        const bare = await callMeasure(page);
        seen.note('1440BareLock', { lock: bare.lock, computed: bare.computed, word: bare.word?.text ?? null, name: bare.name });
        seen.that((bare.lock?.h ?? 0) >= 28 && (bare.lock?.w ?? 0) > 44, `1440: the lock alone (no composer rule) is at least 28 high and as wide as its icon and word (seen ${String(bare.lock?.w)} x ${String(bare.lock?.h)})`);
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));

  it('390 x 420, a phone with its keyboard up: does the menu stay whole?', () =>
    scene.open({ width: 390, height: 420, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('390x420-phone-short', page);
      const chrome = await chromeVersion(page);
      try {
        const press = pressWith(true);
        const call = await openCall(page, run, seen, '390short', '&phone=1&mark=locked');
        seen.note('390shortCall', call);
        judgeCall(seen, '390 x 420 locked Normal', call, 'normal');
        await shot(page, '390x420-call-locked');
        await openMenu(page, press);
        await calm(page, seen, '390shortmenu');
        judgeMenu(seen, '390 x 420 menu', await menuMeasure(page), 'normal', true);
        await shot(page, '390x420-menu-normal');
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));

  it('a finger on a wider window (844 x 390 and 768 x 1024): the word is not hidden there', () =>
    scene.open({ width: 844, height: 390, phone: true, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('844x390-coarse', page);
      const chrome = await chromeVersion(page);
      try {
        for (const [tag, phoneComposer] of [['844x390', false], ['844x390-phone-composer', true]] as const) {
          const call = await openCall(page, run, seen, tag, `${phoneComposer ? '&phone=1' : ''}&mark=locked`);
          seen.note(`${tag}Call_locked_normal`, call);
          seen.that(call.viewport.coarse, `${tag}: the pointer is coarse`);
          seen.that(call.word?.text === 'Normal', `${tag}: the word "Normal" is drawn beside the icon (seen ${String(call.word?.text)})`);
          judgeCall(seen, `${tag} locked Normal`, call, 'normal');
          await shot(page, `${tag}-call-locked`);
        }
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));

  it('a finger on a tablet window (768 x 1024)', () =>
    scene.open({ width: 768, height: 1024, phone: true, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('768x1024-coarse', page);
      const chrome = await chromeVersion(page);
      try {
        const call = await openCall(page, run, seen, '768x1024', '&mark=locked');
        seen.note('768x1024Call_locked_normal', call);
        seen.that(call.viewport.coarse, '768: the pointer is coarse');
        judgeCall(seen, '768 x 1024 locked Normal', call, 'normal');
        await shot(page, '768x1024-call-locked');
        const press = pressWith(true);
        await openMenu(page, press);
        await calm(page, seen, '768menu');
        judgeMenu(seen, '768 x 1024 menu', await menuMeasure(page), 'normal', true);
        await shot(page, '768x1024-menu-normal');
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));

  it('Settings › Voice mode at 390: "How strict" only while "Only my voice" is on, Strict stays after a reload, the call agrees', () =>
    scene.open({ width: 390, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('390-settings', page);
      const chrome = await chromeVersion(page);
      try {
        await settingsFlow(page, run, seen, '390', true);
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));

  it('Settings › Voice mode at 1440', () =>
    scene.open({ width: 1440, height: 900, scheme: 'dark' }, async (page, run) => {
      page.setDefaultTimeout(8_000);
      const seen = new Seen('1440-settings', page);
      const chrome = await chromeVersion(page);
      try {
        await settingsFlow(page, run, seen, '1440', false);
      } finally {
        seen.finish(run.errors, chrome);
      }
    }, { context: ONE_X }));
});
