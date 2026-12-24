/** Throwaway pictures of "Rules you gave" (never in a PR): 390 and 1280, light and dark, six states, with measured touch size, overflow, cut words and contrast. */
import { describe, expect, it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: './fixtures/rules-pics-scene.tsx', from: import.meta.dir, shots: 'RULES' });

/** What a critical eye reads off the page: small touch targets, sideways overflow, cut words, and the lowest text contrast. */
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
    for (const el of document.querySelectorAll('[data-rule] p, [data-rule] button, h2')) {
      if (el.scrollWidth > el.clientWidth + 1) cut.push(`${(el.textContent ?? '').slice(0, 30)} (${el.scrollWidth}>${el.clientWidth})`);
    }
    let worst = 21;
    let worstText = '';
    for (const el of document.querySelectorAll('[data-rule] p, [data-rule] span, h2, [data-rule] button')) {
      const fg = parse(getComputedStyle(el).color);
      if (!fg || !(el.textContent ?? '').trim()) continue;
      const bg = backgroundOf(el);
      const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a) as [number, number];
      const ratio = (hi + 0.05) / (lo + 0.05);
      if (ratio < worst) { worst = ratio; worstText = `${(el.textContent ?? '').trim().slice(0, 28)} fg=${fg.join(',')} bg=${bg.join(',')}`; }
    }
    return {
      rows: document.querySelectorAll('[data-rule]').length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      smallTouch: small,
      cutWords: cut,
      lowestContrast: Math.round(worst * 100) / 100,
      lowestText: worstText,
    };
  });

const states = ['none', 'three', 'twenty', 'failed', 'confirm', 'edit'] as const;

describe('Rules you gave (pictures)', () => {
  for (const width of [390, 1280]) {
    for (const scheme of ['light', 'dark'] as const) {
      for (const state of states) {
        it(`${state} at ${String(width)} ${scheme}`, () =>
          scene.open({ width, scheme, height: state === 'twenty' ? (width === 390 ? 7200 : 2400) : undefined }, async (page, run) => {
            await run.goto(`/?theme=studio-${scheme}&view=${state === 'confirm' || state === 'edit' ? 'three' : state}`);
            if (state !== 'none') await page.locator('[data-rule]').first().waitFor();
            else await page.waitForTimeout(300);
            if (state === 'confirm') await page.locator('[data-rule="R1"]').getByRole('button', { name: 'Remove' }).click();
            if (state === 'edit') await page.locator('[data-rule="R3"]').getByRole('button', { name: 'Change' }).click();
            if (state === 'failed') {
              await page.locator('[data-rule="R3"]').getByRole('button', { name: 'Change' }).click();
              await page.getByLabel('New words for rule R3').fill('A different sentence for rule three.');
              await page.getByRole('button', { name: 'Save' }).click();
              await page.locator('[data-rule-refused]').waitFor();
            }
            await page.waitForTimeout(150);
            await run.shot(page, `${state}-${String(width)}-${scheme}`, { fullPage: true });
            const m = await measure(page);
            console.log(`MEASURE ${state} ${String(width)} ${scheme} ${JSON.stringify(m)}`);
            expect(run.errors).toEqual([]);
          }));
      }
    }
  }
});
