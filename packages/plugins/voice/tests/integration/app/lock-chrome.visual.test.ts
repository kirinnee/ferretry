/**
 * THROWAWAY (`wip/lock-chrome-*`, never merged; nothing here stays): pictures and measures of the voice lock's "how strict" piece in a
 * REAL Chrome, dark: a FINGER (coarse pointer) at 390, 344 and 820, a MOUSE at 1440, and the phone's keyboard up (390 x 420, 344 x 420),
 * over `fixtures/lock-chrome-scene.tsx` (the real lock inside the real composer structure, the real Conversation chat.css loaded).
 *
 * Pictures are JPEG (quality 78) in `FY_LOCK_PICTURES`; every measure is printed in short `LOCKMEASURE` lines (the server's log cuts a
 * line at 400 characters) and written to `measures.json` beside the pictures. A case records everything it sees FIRST and judges at its
 * end, so a failed rule or a step that threw never hides the numbers or the pictures. The page is the branch as it is: the scene adds
 * no style of its own. No real phone, no microphone, no stream and no daemon is part of this.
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
  readonly wordOverKeys: readonly string[];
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
  readonly width: number;
  readonly labelBox: Box | null;
  readonly hintBox: Box | null;
  readonly contentInsideRow: boolean;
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
  readonly padding?: { left: number; right: number };
  readonly rowWidthRule?: boolean;
  readonly rowOverlaps?: readonly string[];
  readonly backdrop?: Box | null;
  readonly backdropCoversPage?: boolean;
}
interface SettingsMeasure {
  readonly radios: readonly string[];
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
  readonly crashes: readonly string[];
  readonly seen: Record<string, unknown>;
  readonly pageErrors: readonly string[];
  readonly consoleErrors: readonly string[];
}[] = [];

/** The server's log cuts a line at 400 characters: long measures go out in pieces, in order. */
const printMeasure = (name: string, key: string, value: unknown): void => {
  const text = JSON.stringify(value) ?? 'null';
  const size = 220;
  if (text.length <= size) {
    console.log(`LOCKMEASURE ${name} | ${key} | ${text}`);
    return;
  }
  const count = Math.ceil(text.length / size);
  for (let index = 0; index < count; index += 1)
    console.log(`LOCKMEASURE ${name} | ${key} | ${String(index + 1)}/${String(count)} | ${text.slice(index * size, (index + 1) * size)}`);
};

/** One case's notebook: what was seen, the rules judged at the end, and the steps that threw. */
class Seen {
  readonly checks: Check[] = [];
  readonly crashes: string[] = [];
  readonly seen: Record<string, unknown> = {};
  readonly consoleErrors: string[] = [];
  pageErrors: readonly string[] = [];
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
  crash(say: string): void {
    this.crashes.push(say);
    console.log(`LOCKCRASH ${this.name}: ${say.slice(0, 360)}`);
  }
  /** Records the case; called from `finally`, so it never throws. */
  close(errors: readonly string[], chrome: string): void {
    this.pageErrors = errors;
    const failed = this.checks.filter(check => !check.ok);
    report.push({
      name: this.name,
      chrome,
      checks: this.checks,
      crashes: this.crashes,
      seen: this.seen,
      pageErrors: errors,
      consoleErrors: this.consoleErrors,
    });
    console.log(
      `LOCKCASE ${this.name}: ${String(this.checks.length - failed.length)} pass, ${String(failed.length)} fail; steps that threw ${String(this.crashes.length)}; page errors ${String(errors.length)}; console errors ${String(this.consoleErrors.length)}`,
    );
    for (const check of failed) console.log(`  FAILED ${this.name}: ${check.say.slice(0, 330)}`);
    for (const key of Object.keys(this.seen)) printMeasure(this.name, key, this.seen[key]);
  }
  /** The case's verdict; called after `close`, outside the `try`. */
  judge(): void {
    const failed = this.checks.filter(check => !check.ok).map(check => check.say);
    expect(failed, `${this.name}: rules that did not hold`).toEqual([]);
    expect(this.crashes, `${this.name}: steps that threw`).toEqual([]);
    expect(this.pageErrors, `${this.name}: page errors`).toEqual([]);
  }
}

afterAll(async () => {
  if (OUT === '') return;
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, 'measures.json'), JSON.stringify(report, null, 2));
  // Once more, at the very end of the log (the log keeps only its last lines): every case's verdict and every rule that did not hold.
  console.log('LOCKSHEET the verdicts of every case');
  for (const one of report) {
    const failed = one.checks.filter(check => !check.ok);
    console.log(
      `LOCKSHEET ${one.name}: ${String(one.checks.length - failed.length)} pass, ${String(failed.length)} fail; steps that threw ${String(one.crashes.length)}; page errors ${String(one.pageErrors.length)}; ${one.chrome}`,
    );
    for (const check of failed) console.log(`LOCKSHEET   FAILED ${one.name}: ${check.say.slice(0, 300)}`);
    for (const crash of one.crashes) console.log(`LOCKSHEET   THREW ${one.name}: ${crash.slice(0, 300)}`);
  }
});

const shot = async (page: Page, name: string): Promise<void> => {
  if (OUT === '') return;
  await page.screenshot({ path: join(OUT, `${name}.jpg`), type: 'jpeg', quality: 78 });
  console.log(`LOCKSHOT ${name}.jpg`);
};

/** One step of a case: a step that throws is written down and the case goes on (nothing else is lost). */
const step = async (seen: Seen, what: string, work: () => Promise<void>): Promise<void> => {
  try {
    await work();
  } catch (error) {
    seen.crash(`${what}: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`);
  }
};

const calm = async (page: Page, seen: Seen, tag: string): Promise<void> => {
  try {
    await settled(page, { within: 8000 });
  } catch (error) {
    seen.note(`${tag}SettledProblem`, error instanceof Error ? error.message.slice(0, 300) : String(error));
  }
};

/** Two frames: React's effects after a key or a press have run by then (where the focus is, what a store change drew). */
const frames = async (page: Page): Promise<void> => {
  await page.evaluate(
    () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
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
    const wordBox = box(word);
    const wordOverKeys =
      wordBox === null || !shown(word)
        ? []
        : keys.filter(key => key.what !== 'lock' && key.box !== null && overlap(wordBox, key.box) > 0.01).map(key => key.what);
    const pairOverlaps: string[] = [];
    for (let i = 0; i < keys.length; i += 1)
      for (let j = i + 1; j < keys.length; j += 1) {
        const a = keys[i]?.box;
        const b = keys[j]?.box;
        if (a != null && b != null && overlap(a, b) > 0.01) pairOverlaps.push(`${String(keys[i]?.what)} x ${String(keys[j]?.what)}`);
      }
    const groupBox = box(group);
    const centerY = groupBox === null ? 0 : (groupBox.y + groupBox.b) / 2;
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
      field: box(q('.fy-composer-input-layer textarea')),
      group: groupBox,
      row: rowBox,
      oneLine: parts.length >= 5 && parts.every(key => key.box !== null && Math.abs((key.box.y + key.box.b) / 2 - centerY) <= 3),
      lockInsideRow: rowBox === null ? true : inside(mine, rowBox),
      overlapWithLock,
      wordOverKeys,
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
    const box = (element: Element | null): B | null => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();
      return { x: r1(rect.left), y: r1(rect.top), w: r1(rect.width), h: r1(rect.height), r: r1(rect.right), b: r1(rect.bottom) };
    };
    const overlap = (a: B, b: B): number =>
      Math.max(0, Math.min(a.r, b.r) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.y, b.y));
    const inside = (inner: B | null, outer: B | null): boolean =>
      inner !== null && outer !== null && inner.x >= outer.x - 1 && inner.r <= outer.r + 1 && inner.y >= outer.y - 1 && inner.b <= outer.b + 1;
    const menu = document.querySelector('[data-context-menu]');
    if (menu === null) return { open: false };
    const layer = document.querySelector('[data-context-menu-layer]');
    const backdrop = box(document.querySelector('[data-context-menu-dismiss]'));
    const lockElement = document.querySelector('.fy-speaker-mark__button');
    const m = box(menu);
    if (m === null) return { open: false };
    const l = lockElement === null ? null : box(lockElement);
    const own = getComputedStyle(menu);
    // The room a row has: the menu's width less its padding and its border on both sides.
    const padding = {
      left: (Number.parseFloat(own.paddingLeft) || 0) + (Number.parseFloat(own.borderLeftWidth) || 0),
      right: (Number.parseFloat(own.paddingRight) || 0) + (Number.parseFloat(own.borderRightWidth) || 0),
    };
    const seenBox = { x: Math.max(m.x, 0), y: Math.max(m.y, 0), r: Math.min(m.r, innerWidth), b: Math.min(m.b, innerHeight) };
    const coveredAt = (x: number, y: number): boolean => {
      const top = document.elementsFromPoint(x, y)[0];
      return top === undefined || !menu.contains(top);
    };
    const rows = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].map(element => {
      const b = box(element);
      const hint = element.querySelector('[data-menu-hint]');
      const label = element.querySelector('span.truncate');
      const hintBox = box(hint);
      const labelBox = box(label);
      const lineHeight = hint === null ? 1 : Number.parseFloat(getComputedStyle(hint).lineHeight) || 1;
      return {
        key: element.getAttribute('data-menu-key'),
        role: element.getAttribute('role'),
        checked: element.getAttribute('aria-checked'),
        mark: element.querySelector('[data-menu-check]') !== null,
        label: label?.textContent ?? null,
        box: b,
        height: b?.h ?? 0,
        width: b?.w ?? 0,
        labelBox,
        hintBox,
        contentInsideRow: inside(labelBox, b) && inside(hintBox, b),
        hint: hint?.textContent ?? null,
        hintLines: hintBox === null ? 0 : Math.round(hintBox.h / lineHeight),
        labelCut: label === null ? null : label.scrollWidth > label.clientWidth + 1,
        wholeOnScreen: b !== null && b.x >= seenBox.x - 0.5 && b.r <= seenBox.r + 0.5 && b.y >= seenBox.y - 0.5 && b.b <= seenBox.b + 0.5,
        covered: b === null ? true : coveredAt(b.x + 14, b.y + Math.min(10, b.h / 2)),
        focus: document.activeElement === element,
      };
    });
    const rowOverlaps: string[] = [];
    for (let i = 0; i < rows.length; i += 1)
      for (let j = i + 1; j < rows.length; j += 1) {
        const a = rows[i]?.box;
        const b = rows[j]?.box;
        if (a != null && b != null && overlap(a, b) > 0.01) rowOverlaps.push(`${String(rows[i]?.key)} x ${String(rows[j]?.key)}`);
      }
    const heading = menu.querySelector('[data-menu-heading]');
    const headingBox = box(heading);
    const scrollable = menu.scrollHeight > menu.clientHeight + 1;
    const over = l === null ? 0 : overlap(m, l);
    const sharedHeight = l === null ? 0 : Math.max(0, Math.min(m.b, l.b) - Math.max(m.y, l.y));
    return {
      open: true,
      inTopLayer: layer instanceof HTMLElement ? layer.matches(':popover-open') : false,
      box: m,
      lock: l,
      opensUpward: l === null ? false : m.b <= l.y + 1,
      // The menu's bottom edge may touch the lock's top edge by a sub-pixel (its size is measured in whole pixels).
      clearsTheLock: l === null ? false : over <= 0.01 || sharedHeight <= 1,
      onScreen: m.x >= 0 && m.y >= 0 && m.r <= innerWidth && m.b <= innerHeight,
      heading: heading?.textContent ?? null,
      headingCovered: headingBox === null ? null : coveredAt(headingBox.x + 8, headingBox.y + headingBox.h / 2),
      rows,
      scrollable,
      scrollHeight: menu.scrollHeight,
      clientHeight: menu.clientHeight,
      maxHeight: own.maxHeight,
      viewport: { w: innerWidth, h: innerHeight },
      whole: rows.length === 3 && rows.every(row => row.wholeOnScreen) && !scrollable,
      nothingOverIt: rows.every(row => !row.covered) && headingBox !== null && !coveredAt(headingBox.x + 8, headingBox.y + headingBox.h / 2),
      focus: document.activeElement?.getAttribute('data-menu-key') ?? null,
      padding,
      rowWidthRule: rows.length === 3 && rows.every(row => Math.abs(row.width - (m.w - padding.left - padding.right)) <= 1.5),
      rowOverlaps,
      backdrop,
      backdropCoversPage:
        backdrop !== null && backdrop.x <= 0.5 && backdrop.y <= 0.5 && backdrop.r >= innerWidth - 0.5 && backdrop.b >= innerHeight - 0.5,
    };
  });

const settingsRead = (page: Page): Promise<SettingsMeasure> =>
  page.evaluate(() => {
    const strict = document.querySelector('[data-setting-id="voice-mode-speaker-strictness"]');
    const lock = document.querySelector('[data-setting-id="voice-mode-speaker-lock"]');
    const radios = [...(strict?.querySelectorAll('input[type="radio"]') ?? [])] as HTMLInputElement[];
    const chosen = strict?.querySelector('input[type="radio"]:checked');
    return {
      radios: radios.map(radio => `${radio.value}:${radio.checked ? 'on' : 'off'}`),
      lockRow: lock !== null,
      onlyMyVoice: lock?.querySelector('[role="switch"]')?.getAttribute('aria-checked') ?? null,
      strictRow: strict !== null,
      strictLevel:
        strict?.getAttribute('data-lock-level') ??
        strict?.closest('[data-lock-level]')?.getAttribute('data-lock-level') ??
        null,
      chosen: chosen?.value ?? null,
      strictName: strict?.querySelector('[data-setting-label] span')?.textContent ?? null,
      strictHint: strict?.querySelector('[data-setting-hint]')?.textContent ?? null,
      stored: localStorage.getItem('fy:voice:live-settings'),
    };
  });

/** What the page shows when the expected thing never came: for the report, not for a rule. */
const pageDiagnosis = (page: Page): Promise<Record<string, unknown>> =>
  page.evaluate(() => {
    const scene = (globalThis as unknown as { __scene?: { reads?: string[]; refused?: string[] } }).__scene;
    const panel = document.querySelector('.fy-settings-page');
    return {
      href: location.href,
      theme: document.documentElement.dataset.theme ?? null,
      rootChildren: document.getElementById('root')?.childElementCount ?? -1,
      panels: document.querySelectorAll('.fy-settings-page').length,
      panelText: panel === null ? null : (panel.textContent ?? '').replace(/\s+/g, ' ').slice(0, 700),
      settingIds: [...document.querySelectorAll('[data-setting-id]')].map(element => String(element.getAttribute('data-setting-id'))),
      rows: [...document.querySelectorAll('[data-setting-row]')].map(element => String(element.getAttribute('data-setting-row'))).slice(0, 40),
      loading: document.querySelectorAll('[data-loading]').length,
      busy: document.querySelectorAll('[aria-busy="true"]').length,
      reads: scene?.reads ?? null,
      refused: scene?.refused ?? null,
      text: (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 1400),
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
type Level = keyof typeof LEVEL_WORD;
const LEVELS: readonly Level[] = ['loose', 'normal', 'strict'];

/** The rules of the lock in the call's key group (items 1, 3, 4 and selene's 5). */
const judgeCall = (seen: Seen, tag: string, measure: CallMeasure, level: Level | null): void => {
  const lock = measure.lock;
  if (level !== null)
    seen.that(
      measure.level === level && measure.name === `Voice lock: ${LEVEL_WORD[level]}`,
      `${tag}: its name is "Voice lock: ${LEVEL_WORD[level]}" (seen "${String(measure.name)}", level ${String(measure.level)})`,
    );
  seen.that(lock !== null, `${tag}: the lock button is on the page`);
  if (lock === null) return;
  seen.that(measure.oneLine, `${tag}: the lock and its keys are on one line`);
  seen.that(measure.overlapWithLock.length === 0, `${tag}: no key is covered by the lock's press area (${measure.overlapWithLock.join(', ') || 'none'})`);
  seen.that(measure.pairOverlaps.length === 0, `${tag}: no two keys overlap (${measure.pairOverlaps.join(', ') || 'none'})`);
  seen.that(measure.lockInsideRow, `${tag}: the lock is inside the composer row`);
  seen.that(
    (measure.rowOverflowX ?? 0) <= 0 && measure.pageOverflowX <= 0,
    `${tag}: nothing makes the row or the page scroll sideways (row ${String(measure.rowOverflowX)}, page ${String(measure.pageOverflowX)})`,
  );
  if (measure.word !== null) {
    seen.that(
      !measure.word.cut && measure.word.insideButton,
      `${tag}: the word "${measure.word.text}" is whole and inside the button (word x ${String(measure.word.box.x)}..${String(measure.word.box.r)}, button x ${String(lock.x)}..${String(lock.r)}, ${String(lock.w)} wide)`,
    );
    seen.that(measure.wordOverKeys.length === 0, `${tag}: the word hangs over no other key, the microphone included (${measure.wordOverKeys.join(', ') || 'none'})`);
    if (measure.viewport.coarse)
      seen.that(lock.h >= 44 && lock.w >= 44 && lock.w > 44, `${tag}: with a finger the lock is 44 high, at least 44 wide, and wider because of its word (seen ${String(lock.w)} x ${String(lock.h)})`);
  }
  if (measure.viewport.coarse)
    seen.that(lock.w >= 44 && lock.h >= 44, `${tag}: with a finger the press area is at least 44 x 44 (seen ${String(lock.w)} x ${String(lock.h)})`);
  else seen.that(lock.h >= 28, `${tag}: with a mouse the press area is at least 28 high (seen ${String(lock.h)})`);
};

/** The rules of the open menu (item 2 and selene's 1 to 3). */
const judgeMenu = (seen: Seen, tag: string, menu: MenuMeasure, level: Level, coarse: boolean): void => {
  seen.that(menu.open, `${tag}: the menu opens`);
  if (!menu.open || menu.box === undefined || menu.rows === undefined) return;
  const rows = menu.rows;
  seen.that(menu.inTopLayer === true, `${tag}: the menu is drawn in the browser's top layer`);
  seen.that(
    menu.onScreen === true,
    `${tag}: the menu's box is on screen (x ${String(menu.box.x)}..${String(menu.box.r)}, y ${String(menu.box.y)}..${String(menu.box.b)} in ${String(menu.viewport?.w)} x ${String(menu.viewport?.h)})`,
  );
  seen.that(
    menu.opensUpward === true && menu.clearsTheLock === true,
    `${tag}: the menu stands above the lock and does not cover it (menu y ${String(menu.box.y)}..${String(menu.box.b)}; lock x ${String(menu.lock?.x)}..${String(menu.lock?.r)}, y ${String(menu.lock?.y)}..${String(menu.lock?.b)})`,
  );
  seen.that(menu.heading === 'How strict. Counts at once.', `${tag}: the heading reads "How strict. Counts at once." (seen "${String(menu.heading)}")`);
  seen.that(
    rows.map(row => row.key).join(',') === 'loose,normal,strict',
    `${tag}: three rows, Loose, Normal, Strict (seen ${rows.map(row => String(row.key)).join(',') || 'none'})`,
  );
  seen.that(rows.length === 3 && rows.every(row => (row.hint ?? '').length > 8), `${tag}: every row has a line of its own`);
  seen.that(
    rows.filter(row => row.checked === 'true').map(row => row.key).join(',') === level && rows.filter(row => row.checked === 'true').every(row => row.mark),
    `${tag}: the mark is at ${LEVEL_WORD[level]} (marked: ${rows.filter(row => row.mark).map(row => String(row.key)).join(',') || 'none'})`,
  );
  seen.that(
    menu.rowWidthRule === true,
    `${tag}: every row is as wide as the menu less its padding and border (menu ${String(menu.box.w)} px, padding and border ${String(menu.padding?.left)} + ${String(menu.padding?.right)}; rows ${rows.map(row => String(row.width)).join(', ')} px)`,
  );
  seen.that(
    rows.every(row => row.labelCut !== true && row.contentInsideRow) && (menu.rowOverlaps ?? []).length === 0,
    `${tag}: no words lie over each other or over another row (rows x ${[...new Set(rows.map(row => String(row.box.x)))].join(', ')}, y ${rows.map(row => `${String(row.box.y)}..${String(row.box.b)}`).join(', ')}; hint lines ${rows.map(row => String(row.hintLines)).join(', ')})`,
  );
  seen.that(menu.nothingOverIt === true, `${tag}: nothing is drawn over the menu`);
  seen.that(
    menu.whole === true,
    `${tag}: the menu stays whole on the screen without scrolling (scrolls inside: ${String(menu.scrollable)}; ${String(menu.scrollHeight)} px of rows in ${String(menu.clientHeight)} px; max-height ${String(menu.maxHeight)})`,
  );
  seen.that(
    menu.backdropCoversPage === true,
    `${tag}: the backdrop covers the whole page (x ${String(menu.backdrop?.x)}..${String(menu.backdrop?.r)}, y ${String(menu.backdrop?.y)}..${String(menu.backdrop?.b)})`,
  );
  if (coarse) {
    const shortest = Math.min(...rows.map(row => row.height));
    seen.that(shortest >= 44, `${tag}: with a finger every row is at least 44 high (seen ${rows.map(row => String(row.height)).join(', ')})`);
  }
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
  await frames(page);
};
const menuGone = async (page: Page): Promise<void> => {
  await page.locator('[data-context-menu]').waitFor({ state: 'detached' });
  await frames(page);
};
/** A press on a far corner of the page, beside the menu: closes it and chooses nothing. */
const closeFromCorner = async (page: Page, phone: boolean, corner: 'top-left' | 'bottom-left'): Promise<void> => {
  const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  const position = corner === 'top-left' ? { x: 6, y: 6 } : { x: 6, y: size.h - 7 };
  if (phone) await page.locator('[data-context-menu-dismiss]').tap({ position });
  else await page.locator('[data-context-menu-dismiss]').click({ position });
  await menuGone(page);
};

const menuNotes = (seen: Seen, key: string, menu: MenuMeasure): void => {
  seen.note(
    key,
    menu.rows === undefined
      ? menu
      : {
          open: menu.open,
          inTopLayer: menu.inTopLayer,
          box: menu.box,
          lock: menu.lock,
          backdrop: menu.backdrop,
          opensUpward: menu.opensUpward,
          clearsTheLock: menu.clearsTheLock,
          onScreen: menu.onScreen,
          heading: menu.heading,
          scrollable: menu.scrollable,
          scrollHeight: menu.scrollHeight,
          clientHeight: menu.clientHeight,
          maxHeight: menu.maxHeight,
          viewport: menu.viewport,
          padding: menu.padding,
          whole: menu.whole,
          nothingOverIt: menu.nothingOverIt,
          focus: menu.focus,
        },
  );
  seen.note(
    `${key}Rows`,
    (menu.rows ?? []).map(row => ({
      key: row.key,
      checked: row.checked,
      mark: row.mark,
      x: row.box.x,
      y: row.box.y,
      w: row.width,
      h: row.height,
      r: row.box.r,
      b: row.box.b,
      hintLines: row.hintLines,
      inside: row.contentInsideRow,
      focus: row.focus,
    })),
  );
};

const callNotes = (seen: Seen, key: string, measure: CallMeasure): void => {
  seen.note(key, {
    viewport: measure.viewport,
    realRowRule: measure.realRowRule,
    mark: measure.mark,
    level: measure.level,
    name: measure.name,
    lock: measure.lock,
    computed: measure.computed,
    word: measure.word,
    wordOverKeys: measure.wordOverKeys,
    keys: measure.keys.map(key => [key.what, key.box === null ? null : [key.box.x, key.box.y, key.box.w, key.box.h]]),
    group: measure.group,
    field: measure.field,
    row: measure.row,
    oneLine: measure.oneLine,
    lockInsideRow: measure.lockInsideRow,
    overlapWithLock: measure.overlapWithLock,
    pairOverlaps: measure.pairOverlaps,
    rowOverflowX: measure.rowOverflowX,
    pageOverflowX: measure.pageOverflowX,
  });
};

/**
 * The whole piece at one width: learning, asking, locked with Normal, then Loose and Strict chosen from the menu; each menu measured and
 * photographed, and closed by a press in a far corner of the page.
 */
const fullFlow = async (page: Page, run: VisualRun, seen: Seen, tag: string, phone: boolean, query: string): Promise<void> => {
  const press = pressWith(phone);
  for (const mark of ['learning', 'asking'] as const)
    await step(seen, `${tag} ${mark}`, async () => {
      const measure = await openCall(page, run, seen, `${tag}${mark}`, `${query}&mark=${mark}`);
      const sentence = await page.evaluate(() => (globalThis as unknown as { __scene?: { sentence?: string } }).__scene?.sentence ?? null);
      callNotes(seen, `${tag}Call_${mark}`, measure);
      seen.that(measure.mark === mark && measure.word === null, `${tag} ${mark}: the icon alone, no word beside it`);
      seen.that(measure.name === sentence, `${tag} ${mark}: its name is the sentence (seen "${String(measure.name)}"; the scene set "${String(sentence)}")`);
      judgeCall(seen, `${tag} ${mark}`, measure, null);
      await shot(page, `${tag}-call-${mark}`);
    });
  await step(seen, `${tag} locked Normal`, async () => {
    const normal = await openCall(page, run, seen, `${tag}locked`, `${query}&mark=locked`);
    callNotes(seen, `${tag}Call_locked_normal`, normal);
    if (normal.viewport.w < 440)
      seen.that(normal.word === null, `${tag}: under 440 px wide the word is hidden, the lock is the icon alone (its word stays in the name)`);
    else seen.that(normal.word?.text === 'Normal', `${tag}: the word "Normal" is drawn beside the icon (seen ${String(normal.word?.text)})`);
    judgeCall(seen, `${tag} locked Normal`, normal, 'normal');
    await shot(page, `${tag}-call-locked-normal`);
    await openMenu(page, press);
    await calm(page, seen, `${tag}menu`);
    const menu = await menuMeasure(page);
    menuNotes(seen, `${tag}Menu_normal`, menu);
    judgeMenu(seen, `${tag} menu, Normal chosen`, menu, 'normal', phone);
    await shot(page, `${tag}-menu-normal`);
    await closeFromCorner(page, phone, 'top-left');
    const after = await callMeasure(page);
    seen.that(after.level === 'normal', `${tag}: a press in the top-left corner of the page closes the menu and changes nothing (level ${String(after.level)})`);
  });
  for (const [level, corner] of [
    ['loose', 'top-left'],
    ['strict', 'bottom-left'],
  ] as const)
    await step(seen, `${tag} choose ${LEVEL_WORD[level]}`, async () => {
      await openMenu(page, press);
      await press(page.locator(`[data-menu-key="${level}"]`));
      await menuGone(page);
      const chosen = await callMeasure(page);
      callNotes(seen, `${tag}Call_locked_${level}`, chosen);
      judgeCall(seen, `${tag} locked ${LEVEL_WORD[level]}`, chosen, level);
      if (chosen.viewport.w >= 440) await shot(page, `${tag}-call-locked-${level}`);
      await openMenu(page, press);
      await calm(page, seen, `${tag}menu${level}`);
      const menu = await menuMeasure(page);
      menuNotes(seen, `${tag}Menu_${level}`, menu);
      judgeMenu(seen, `${tag} menu, ${LEVEL_WORD[level]} chosen`, menu, level, phone);
      await shot(page, `${tag}-menu-${level}`);
      await closeFromCorner(page, phone, corner);
      const after = await callMeasure(page);
      seen.that(after.level === level, `${tag}: a press in the ${corner} corner of the page closes the menu and changes nothing (level ${String(after.level)})`);
      seen.that((await page.locator('.fy-speaker-mark__button').getAttribute('aria-expanded')) === 'false', `${tag}: the lock says the menu is closed`);
    });
  await step(seen, `${tag} back to Normal`, async () => {
    await openMenu(page, press);
    await press(page.locator('[data-menu-key="normal"]'));
    await menuGone(page);
    seen.note(`${tag}LevelAtTheEnd`, await page.locator('.fy-speaker-mark__button').getAttribute('data-speaker-level'));
  });
};

/** Item 6: Tab, arrows, Escape on the open menu. */
const keyboardWalk = async (page: Page, run: VisualRun, seen: Seen, tag: string, query: string): Promise<void> => {
  const lock = page.locator('.fy-speaker-mark__button');
  await openCall(page, run, seen, `${tag}keys`, `${query}&mark=locked`);
  await page.locator('textarea').focus();
  await page.keyboard.press('Tab');
  await frames(page);
  const afterTab = await active(page);
  seen.that(afterTab === 'lock', `${tag}: Tab from the box reaches the lock (focus on ${afterTab})`);
  seen.note(
    `${tag}TipWhileTheKeyboardIsOnTheLock`,
    await page.evaluate(() => {
      const tip = document.querySelector('.fy-speaker-mark__tip');
      return tip === null ? 'no tip element' : getComputedStyle(tip).display;
    }),
  );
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
  seen.note(`${tag}FocusAfterAChoice`, await active(page));
  seen.that((await lock.getAttribute('data-speaker-level')) === 'strict', `${tag}: Enter on the walked row (Strict) chooses it (level ${String(await lock.getAttribute('data-speaker-level'))})`);
  // Escape closes the menu and hands the focus back.
  await lock.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-context-menu]').waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await menuGone(page);
  const afterEscape = await active(page);
  seen.that(afterEscape === 'lock', `${tag}: Escape closes the menu and the focus is back on the lock (focus on ${afterEscape})`);
  seen.that((await lock.getAttribute('aria-expanded')) === 'false', `${tag}: the lock says the menu is closed after Escape`);
  // Tab while the menu is open.
  await lock.focus();
  await page.keyboard.press('Enter');
  await page.locator('[data-context-menu]').waitFor({ state: 'visible' });
  await page.keyboard.press('Tab');
  await menuGone(page);
  const afterTabWhileOpen = await active(page);
  seen.note(`${tag}TabWhileOpen`, `menu closed; focus on ${afterTabWhileOpen}`);
  // Normal again.
  await openMenu(page, pressWith(false));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await menuGone(page);
  seen.note(`${tag}LevelAfterKeys`, await lock.getAttribute('data-speaker-level'));
};

type Where = 'the real Settings shell' | 'the real tab on a plain page' | 'the real rows on a plain page';
const WHERE_URL: Record<Where, string> = {
  'the real Settings shell': '/d/ws/settings/voice/voice-mode?theme=studio-dark',
  'the real tab on a plain page': '/?view=settings-plain&theme=studio-dark',
  'the real rows on a plain page': '/?view=rows&theme=studio-dark',
};

/** Item 5: the "How strict" row in Settings, its record, and the same word on the call. Returns whether the tab drew its rows. */
const settingsFlow = async (page: Page, run: VisualRun, seen: Seen, tag: string, phone: boolean, where: Where): Promise<boolean> => {
  const press = pressWith(phone);
  const url = WHERE_URL[where];
  const strictRow = '[data-setting-id="voice-mode-speaker-strictness"]';
  const lockRow = '[data-setting-id="voice-mode-speaker-lock"]';
  await run.goto(url);
  await calm(page, seen, `${tag}settingsOpen`);
  const drawn = await page
    .locator(lockRow)
    .waitFor({ state: 'visible', timeout: 15000 })
    .then(
      () => true,
      () => false,
    );
  if (!drawn) {
    const diagnosis = await pageDiagnosis(page);
    for (const [key, value] of Object.entries(diagnosis)) seen.note(`${tag}NotDrawn_${key}`, value);
    await shot(page, `${tag}-settings-not-drawn`);
    return false;
  }
  seen.note(`${tag}DrawnIn`, where);
  // The flow starts from a device that has "Only my voice" off; an earlier try in this browser may have left it on.
  if ((await settingsRead(page)).onlyMyVoice === 'true') {
    seen.note(`${tag}WasOnAtTheStart`, true);
    await press(page.locator(`${lockRow} [role="switch"]`));
    await page.locator(strictRow).waitFor({ state: 'detached' });
  }
  const off = await settingsRead(page);
  seen.note(`${tag}SettingsWhileOnlyMyVoiceIsOff`, off);
  seen.that(off.lockRow && off.onlyMyVoice === 'false' && !off.strictRow, `${tag}: while "Only my voice" is off the "How strict" row is not drawn, in ${where} (switch ${String(off.onlyMyVoice)}, strict row ${String(off.strictRow)})`);
  await page.locator(lockRow).scrollIntoViewIfNeeded();
  await shot(page, `${tag}-settings-off`);
  await press(page.locator(`${lockRow} [role="switch"]`));
  await page.locator(strictRow).waitFor({ state: 'visible' });
  await calm(page, seen, `${tag}settingsOn`);
  const on = await settingsRead(page);
  seen.note(`${tag}SettingsAfterOnlyMyVoiceIsOn`, on);
  seen.that(on.onlyMyVoice === 'true' && on.strictRow && on.strictLevel === 'normal' && on.chosen === 'normal', `${tag}: with "Only my voice" on the row is there and says Normal (level ${String(on.strictLevel)}, chosen ${String(on.chosen)})`);
  seen.that(on.strictName === 'How strict', `${tag}: the row is named "How strict" (seen "${String(on.strictName)}")`);
  await page.locator(strictRow).scrollIntoViewIfNeeded();
  await shot(page, `${tag}-settings-on`);

  // The real control is three radio inputs behind their labels ("Loose", "Normal", "Strict").
  await press(page.locator(`${strictRow} label`).filter({ hasText: 'Strict' }));
  await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('data-lock-level') === 'strict', strictRow);
  const strict = await settingsRead(page);
  seen.note(`${tag}SettingsAfterStrict`, strict);
  seen.that(strict.strictLevel === 'strict' && strict.chosen === 'strict', `${tag}: Strict is chosen (level ${String(strict.strictLevel)}, chosen ${String(strict.chosen)})`);
  const storedNow = JSON.parse(strict.stored ?? '{}') as { lockLevel?: string; format?: number; lockToMyVoice?: boolean };
  seen.that(storedNow.lockLevel === 'strict' && storedNow.format === 1 && storedNow.lockToMyVoice === true, `${tag}: the record fy:voice:live-settings holds lockLevel strict (seen ${String(strict.stored)})`);

  await page.reload();
  await page.locator(strictRow).waitFor({ state: 'visible', timeout: 15000 });
  await calm(page, seen, `${tag}settingsReloaded`);
  const reloaded = await settingsRead(page);
  seen.note(`${tag}SettingsAfterReload`, reloaded);
  seen.that(reloaded.onlyMyVoice === 'true' && reloaded.strictRow && reloaded.strictLevel === 'strict' && reloaded.chosen === 'strict', `${tag}: after a reload of the page Strict is still chosen (switch ${String(reloaded.onlyMyVoice)}, level ${String(reloaded.strictLevel)}, chosen ${String(reloaded.chosen)})`);
  const storedAfter = JSON.parse(reloaded.stored ?? '{}') as { lockLevel?: string };
  seen.that(storedAfter.lockLevel === 'strict', `${tag}: after the reload the record still says lockLevel strict`);
  await page.locator(strictRow).scrollIntoViewIfNeeded();
  await shot(page, `${tag}-settings-strict-reloaded`);

  // The same word on the call.
  const call = await openCall(page, run, seen, `${tag}callAfterSettings`, `&mark=locked${phone ? '&phone=1' : ''}`);
  seen.note(`${tag}CallAfterSettings`, { level: call.level, name: call.name, word: call.word?.text ?? null, lock: call.lock, stored: call.stored });
  seen.that(call.level === 'strict' && call.name === 'Voice lock: Strict', `${tag}: the lock on the call says Strict too (name "${String(call.name)}", level ${String(call.level)})`);
  await shot(page, `${tag}-call-after-settings`);

  // And the other way: a choice made on the call is what Settings shows.
  await openMenu(page, press);
  await press(page.locator('[data-menu-key="loose"]'));
  await menuGone(page);
  await run.goto(url);
  await page.locator(strictRow).waitFor({ state: 'visible', timeout: 15000 });
  const back = await settingsRead(page);
  seen.note(`${tag}SettingsAfterAChoiceOnTheCall`, back);
  seen.that(back.strictLevel === 'loose' && back.chosen === 'loose', `${tag}: Loose chosen on the call is what Settings shows (level ${String(back.strictLevel)}, chosen ${String(back.chosen)})`);
  return true;
};

/** Settings in the real shell; when its rows never come, the page is written down and the two plain pages are tried. */
const settingsCases = async (page: Page, run: VisualRun, seen: Seen, tag: string, phone: boolean): Promise<void> => {
  let drawn = false;
  await step(seen, `${tag} settings in the real Settings shell`, async () => {
    drawn = await settingsFlow(page, run, seen, tag, phone, 'the real Settings shell');
  });
  for (const where of ['the real tab on a plain page', 'the real rows on a plain page'] as const) {
    if (drawn) break;
    await step(seen, `${tag} settings on ${where}`, async () => {
      drawn = await settingsFlow(page, run, seen, `${tag}plain`, phone, where);
    });
  }
};

const chromeVersion = async (page: Page): Promise<string> =>
  await page.evaluate(() => {
    const raw = navigator.userAgent.match(/Chrome\/([\d.]+)/u);
    return raw === null ? navigator.userAgent : `Chrome ${String(raw[1]?.slice(0, 14))}`;
  });

/** One case: the body records, `close` runs even when it throws, the verdict is given outside. */
const runCase = async (
  name: string,
  cell: Parameters<typeof scene.open>[0],
  body: (page: Page, run: VisualRun, seen: Seen) => Promise<void>,
): Promise<void> => {
  const seen = await scene.open(
    cell,
    async (page, run) => {
      page.setDefaultTimeout(8_000);
      const notebook = new Seen(name, page);
      const chrome = await chromeVersion(page).catch(() => 'unknown');
      try {
        await body(page, run, notebook);
      } finally {
        notebook.close(run.errors, chrome);
      }
      return notebook;
    },
    { context: ONE_X },
  );
  seen.judge();
};

describe('the voice lock and how strict it is, in a real Chrome (throwaway pictures and measures)', () => {
  it('390, a finger: the lock, its menu, the keys, words typed, the lock alone', () =>
    runCase('390-finger', { width: 390, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '390 whole piece', () => fullFlow(page, run, seen, '390', true, '&phone=1'));
      await step(seen, '390 keys', () => keyboardWalk(page, run, seen, '390', '&phone=1'));
      await step(seen, '390 words typed', async () => {
        const typed = await openCall(page, run, seen, '390typed', '&phone=1&mark=locked&typed=1');
        callNotes(seen, '390Call_typed', typed);
        seen.that(typed.keys.some(key => key.what === 'send'), '390 with words typed: Send is drawn');
        seen.that(typed.overlapWithLock.length === 0 && typed.pairOverlaps.length === 0, `390 with words typed: no key overlaps another (${[...typed.overlapWithLock, ...typed.pairOverlaps].join(', ') || 'none'})`);
        await shot(page, '390-call-typed');
      });
      await step(seen, '390 lock alone', async () => {
        await run.goto('/?view=bare&theme=studio-dark&mark=locked');
        await page.locator('.fy-speaker-mark__button').waitFor({ state: 'visible' });
        await calm(page, seen, '390bare');
        const bare = await callMeasure(page);
        seen.note('390BareLock', { lock: bare.lock, computed: bare.computed, word: bare.word?.text ?? null, name: bare.name });
        seen.that((bare.lock?.w ?? 0) >= 44 && (bare.lock?.h ?? 0) >= 44, `390: the lock alone (no composer rule around it) is at least 44 x 44 with a finger (seen ${String(bare.lock?.w)} x ${String(bare.lock?.h)})`);
        seen.that(bare.word === null, '390: the lock alone under 440 px is the icon alone');
      });
    }));

  it('344, a finger: the lock and its menu', () =>
    runCase('344-finger', { width: 344, height: 780, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '344 whole piece', () => fullFlow(page, run, seen, '344', true, '&phone=1'));
      await step(seen, '344 words typed', async () => {
        const typed = await openCall(page, run, seen, '344typed', '&phone=1&mark=locked&typed=1');
        callNotes(seen, '344Call_typed', typed);
        seen.that(typed.keys.some(key => key.what === 'send'), '344 with words typed: Send is drawn');
        seen.that(typed.overlapWithLock.length === 0 && typed.pairOverlaps.length === 0, `344 with words typed: no key overlaps another (${[...typed.overlapWithLock, ...typed.pairOverlaps].join(', ') || 'none'})`);
        const small = typed.keys.filter(key => key.box !== null && (key.box.w < 44 || key.box.h < 44)).map(key => `${key.what} ${String(key.box?.w)}x${String(key.box?.h)}`);
        seen.that(small.length === 0, `344 with words typed: every key of the row and the lock is at least 44 x 44 (small: ${small.join(', ') || 'none'}; keys: ${typed.keys.map(key => key.what).join(', ')})`);
        await shot(page, '344-call-typed');
      });
    }));

  it('820, a finger (a tablet): the lock with Loose, Normal and Strict, and its menu', () =>
    runCase('820-finger', { width: 820, height: 1180, phone: true, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '820 whole piece', () => fullFlow(page, run, seen, '820', true, ''));
      await step(seen, '820 phone composer, three words', async () => {
        await openCall(page, run, seen, '820phone', '&phone=1&mark=locked');
        for (const level of LEVELS) {
          await openMenu(page, pressWith(true));
          await page.locator(`[data-menu-key="${level}"]`).tap();
          await menuGone(page);
          const measure = await callMeasure(page);
          callNotes(seen, `820phoneCall_locked_${level}`, measure);
          judgeCall(seen, `820 with the phone composer, locked ${LEVEL_WORD[level]}`, measure, level);
        }
      });
    }));

  it('1440, a mouse: the lock with Loose, Normal and Strict, its menu, the keys, the lock alone', () =>
    runCase('1440-mouse', { width: 1440, height: 900, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '1440 whole piece', () => fullFlow(page, run, seen, '1440', false, ''));
      await step(seen, '1440 keys', () => keyboardWalk(page, run, seen, '1440', ''));
      await step(seen, '1440 lock alone', async () => {
        await run.goto('/?view=bare&theme=studio-dark&mark=locked');
        await page.locator('.fy-speaker-mark__button').waitFor({ state: 'visible' });
        await calm(page, seen, '1440bare');
        const bare = await callMeasure(page);
        seen.note('1440BareLock', { lock: bare.lock, computed: bare.computed, word: bare.word?.text ?? null, name: bare.name });
        seen.that((bare.lock?.h ?? 0) >= 28 && (bare.lock?.w ?? 0) > 44, `1440: the lock alone (no composer rule around it) is at least 28 high and as wide as its icon and word (seen ${String(bare.lock?.w)} x ${String(bare.lock?.h)})`);
      });
    }));

  it('390 x 420, a finger with the keyboard up: does the menu stay whole?', () =>
    runCase('390x420-finger', { width: 390, height: 420, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '390 x 420 whole piece', () => fullFlow(page, run, seen, '390x420', true, '&phone=1'));
    }));

  it('344 x 420, a finger with the keyboard up', () =>
    runCase('344x420-finger', { width: 344, height: 420, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '344 x 420 whole piece', () => fullFlow(page, run, seen, '344x420', true, '&phone=1'));
    }));

  it('390 x 500, a finger: where the menu begins to fit above a shorter screen (numbers only)', () =>
    runCase('390x500-finger', { width: 390, height: 500, scheme: 'dark' }, async (page, run, seen) => {
      await step(seen, '390 x 500 menu', async () => {
        const call = await openCall(page, run, seen, '390x500', '&phone=1&mark=locked');
        callNotes(seen, '390x500Call_locked_normal', call);
        await openMenu(page, pressWith(true));
        await calm(page, seen, '390x500menu');
        const menu = await menuMeasure(page);
        menuNotes(seen, '390x500Menu_normal', menu);
        judgeMenu(seen, '390 x 500 menu, Normal chosen', menu, 'normal', true);
      });
    }));

  it('Settings at 390: "How strict" only while "Only my voice" is on, Strict stays after a reload, the call agrees', () =>
    runCase('390-settings', { width: 390, scheme: 'dark' }, async (page, run, seen) => {
      await settingsCases(page, run, seen, '390', true);
    }));

  it('Settings at 1440', () =>
    runCase('1440-settings', { width: 1440, height: 900, scheme: 'dark' }, async (page, run, seen) => {
      await settingsCases(page, run, seen, '1440', false);
    }));
});
