/** THROWAWAY (website pictures): segment 4 ROUND 2: the real secrets card's form, where a password is typed, cut to its content. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { openPhone, serveScene, webpOf } from './zz-s4r2-kit.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser;
beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
}, 120_000);
afterAll(async () => {
  await browser.close();
});

describe('segment 4 pictures: secrets, ROUND 2', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`the form where a password is typed ${scheme}`, async () => {
      const scene = await serveScene(packageRoot, 'fixtures/zz-s4r2-secrets-scene.tsx');
      try {
        const { ctx, page, errors } = await openPhone(browser, scene.origin, scheme, '');
        try {
          const card = page.locator('[data-testid="secrets-card"]');
          await card.waitFor({ timeout: 20_000 });
          await page.waitForTimeout(600);
          const form = page.locator('form[aria-label="Add or replace a secret"]');
          const fields = form.locator('input');
          // typed as a person does: a name, then a made-up value nobody uses (the field masks it; the list never shows it)
          await fields.nth(0).click();
          await fields.nth(0).fill('DEPLOY_TOKEN');
          await fields.nth(1).click();
          await fields.nth(1).fill('made-up-value-9271-nothing');
          // then the person looked away from the field: nothing is focused or hovered, and no caret blinks
          await page.mouse.move(2, 2);
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await page.waitForTimeout(400);
          // The form's own content, from its first label to its Save button. Left out above it: the card's list and the dividing line
          // with the room under it (the form's own top border and padding), which read as a loose line when the form stands alone.
          const clip = await page.evaluate(() => {
            const formEl = document.querySelector('form[aria-label="Add or replace a secret"]') as HTMLElement;
            const kids = Array.from(formEl.children) as HTMLElement[];
            const first = kids[0] as HTMLElement;
            const last = kids[kids.length - 1] as HTMLElement;
            const r = formEl.getBoundingClientRect();
            const a = first.getBoundingClientRect();
            const b = last.getBoundingClientRect();
            return {
              x: r.left,
              y: Math.round(a.top - 6),
              width: r.width,
              height: Math.round(b.bottom - a.top + 12),
              line: `${String(Math.round(a.top - r.top))} css px between the form's top edge and its first label`,
              kids: kids.length,
            };
          });
          const png = await page.screenshot({ path: join(OUT, `s4-feat2-secret-form-r2-390-${scheme}.png`), clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
          const webp = await webpOf(ctx, png, OUT, `s4-feat2-secret-form-r2-390-${scheme}`);
          const css = `${String(Math.round(clip.width))}x${String(Math.round(clip.height))}`;
          console.log(`SHOT s4-feat2-secret-form-r2-390-${scheme} css ${css} png ${String(png.byteLength)} webp ${String(webp)} pageErrors ${String(errors.length)} ${errors.slice(0, 3).join(' | ').slice(0, 300)} ${clip.line}, ${String(clip.kids)} blocks`);
        } finally {
          await ctx.close();
        }
      } finally {
        await scene.stop();
      }
    }, 120_000);
});
