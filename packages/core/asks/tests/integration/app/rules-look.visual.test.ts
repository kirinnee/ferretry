/** Throwaway pictures of the rules panel (never in a PR): 390 and 1280, light and dark, eight states, with measured touch size, overflow, cut words, contrast and keyboard order. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const SHA = process.env.LOOK_SHA ?? '0a4456cfc8';
const scene = visualScene({ entry: './fixtures/rules-look-scene.tsx', from: import.meta.dir, shots: 'RULESLOOK' });

const measure = (page: Page) =>
  page.evaluate(() => {
    const lum = (rgb: number[]): number => {
      const [r, g, b] = rgb.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const parse = (value: string): number[] | undefined => {
      const m = /rgba?\(([^)]+)\)/u.exec(value);
      if (!m) return undefined;
      const parts = (m[1] as string).split(/[ ,/]+/u).filter(Boolean).map(Number);
      return parts.length > 3 && (parts[3] as number) === 0 ? undefined : parts.slice(0, 3);
    };
    const backgroundOf = (el: Element): number[] => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        const c = parse(getComputedStyle(node).backgroundColor);
        if (c) return c;
      }
      return [255, 255, 255];
    };
    const small: string[] = [];
    for (const b of document.querySelectorAll('button')) {
      const r = b.getBoundingClientRect();
      if (r.height < 44 || r.width < 44) small.push(`${b.textContent?.trim() ?? '?'} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    const cut: string[] = [];
    for (const el of document.querySelectorAll('[data-ferret-rules] p, [data-ferret-rules] button, [data-ferret-rules] h2, [data-ferret-rules] li')) {
      if (el.scrollWidth > el.clientWidth + 1) cut.push(`${(el.textContent ?? '').slice(0, 30)} (${el.scrollWidth}>${el.clientWidth})`);
    }
    let worst = 21;
    let worstText = '';
    for (const el of document.querySelectorAll('[data-ferret-rules] p, [data-ferret-rules] span, [data-ferret-rules] h2, [data-ferret-rules] button')) {
      const fg = parse(getComputedStyle(el).color);
      if (!fg || !(el.textContent ?? '').trim()) continue;
      const bg = backgroundOf(el);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      if (ratio < worst) { worst = ratio; worstText = `${(el.textContent ?? '').trim().slice(0, 28)}`; }
    }
    const text = document.querySelector('[data-ferret-rules]')?.textContent ?? '';
    const hidden = [...text].filter(ch => /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(ch)).map(ch => `U+${ch.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}`);
    return {
      rows: document.querySelectorAll('[data-rule]').length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      smallTouch: small,
      cutWords: cut,
      lowestContrast: Math.round(worst * 100) / 100,
      lowestText: worstText,
      hiddenCharsInDom: hidden,
      endedDrawn: ['R4', 'R5'].filter(id => document.querySelector(`[data-rule="${id}"]`) !== null),
    };
  });

/** The order a keyboard visits things in: Tab to the end, naming each stop. */
async function tabOrder(page: Page): Promise<string[]> {
  const stops: string[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let step = 0; step < 14; step += 1) {
    await page.keyboard.press('Tab');
    const label = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return 'END';
      const rule = el.closest('[data-rule]')?.getAttribute('data-rule') ?? '-';
      return `${rule}:${(el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 24)}`;
    });
    stops.push(label);
    if (label === 'END') break;
  }
  return stops;
}

const states = ['none', 'three', 'long', 'damaged', 'confirm', 'edit', 'saved', 'refused'] as const;
const viewOf = (state: string): string => (state === 'none' ? 'none' : state === 'long' ? 'long' : state === 'damaged' ? 'damaged' : 'three');

describe('Rules panel look', () => {
  for (const width of [390, 1280]) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const state of states) {
        it(`${state} at ${String(width)} ${scheme}`, () =>
          scene.open({ width, scheme }, async (page, run) => {
            const post = state === 'refused' ? 'fail' : 'ok';
            await run.goto(`/?theme=studio-${scheme}&view=${viewOf(state)}&post=${post}`);
            if (state === 'none' || state === 'damaged') await page.waitForTimeout(400);
            else await page.locator('[data-rule]').first().waitFor();
            let keys: string[] = [];
            let focusAfterRemove = '';
            if (state === 'three') keys = await tabOrder(page);
            if (state === 'confirm') {
              await page.locator('[data-rule="R1"]').getByRole('button', { name: 'Remove' }).click();
              await page.waitForTimeout(100);
              focusAfterRemove = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? 'none');
              keys = await tabOrder(page);
            }
            if (state === 'edit' || state === 'saved' || state === 'refused') {
              await page.locator('[data-rule="R2"]').getByRole('button', { name: 'Change' }).click();
              await page.waitForTimeout(100);
              focusAfterRemove = `afterChange:${await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el === document.body ? 'BODY' : `${el?.tagName}:${(el?.getAttribute('aria-label') ?? el?.textContent ?? '').trim().slice(0, 20)}`; })}`;
              if (state !== 'edit') {
                await page.getByLabel('New words for rule R2').fill('Answer in plain words and short lines.');
                await page.getByRole('button', { name: 'Save' }).click();
                if (state === 'saved') await page.locator('textarea').waitFor({ state: 'detached' });
                if (state === 'saved') focusAfterRemove += ` afterSave:${await page.evaluate(() => { const el = document.activeElement as HTMLElement | null; return el === document.body ? 'BODY' : `${el?.tagName}:${(el?.textContent ?? '').trim().slice(0, 20)}`; })}`;
                else await page.locator('[data-rule-refused]').waitFor();
              }
            }
            await page.waitForTimeout(150);
            await run.shot(page, `rules-${SHA}-${String(width)}-${scheme}-${state}`, { fullPage: true });
            const m = await measure(page);
            console.log(`MEASURE ${state} ${String(width)} ${scheme} ${JSON.stringify(m)} focusAfterRemove=${JSON.stringify(focusAfterRemove)} tab=${JSON.stringify(keys)}`);
            expect(run.errors).toEqual([]);
          }));
      }
    }
  }
});
