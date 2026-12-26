/** THROWAWAY (website pictures): segment 4 ROUND 2 pictures of the access plugin's real pieces (the Add-a-device invite, the passkey prompt). */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Browser } from 'playwright-core';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { openPhone, serveScene, shoot } from './zz-s4r2-kit.ts';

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

const report = (stem: string, scheme: string, shot: { css: string; png: number; webp: number }, errors: string[], extra = ''): void => {
  const [w, h] = shot.css.split('x').map(Number) as [number, number];
  const tall = stem.startsWith('s4-main') ? h > 800 : h > 560;
  console.log(
    `SHOT ${stem}-390-${scheme} css ${shot.css} png ${String(shot.png)} webp ${String(shot.webp)} pageErrors ${String(errors.length)}${errors.length > 0 ? ` ${errors.slice(0, 3).join(' | ').slice(0, 300)}` : ''}${w !== 390 ? ` WIDTH ${String(w)}` : ''}${tall ? ` TOO-TALL ${String(h)}` : ''}${shot.webp > 115_000 ? ` WEBP-BIG ${String(shot.webp)}` : ''}${extra === '' ? '' : ` ${extra}`}`,
  );
};

/** The Add-a-device invite after a press on its button: the title, the timer, the QR, the code and the two buttons. */
async function shootInvite(scheme: 'light' | 'dark', stem: string): Promise<void> {
  const scene = await serveScene(packageRoot, 'fixtures/zz-s4r2-settings-scene.tsx');
  try {
    const { ctx, page, errors } = await openPhone(browser, scene.origin, scheme, '&piece=devices&wide=1');
    try {
      await page.waitForSelector('[data-add-device-surface]', { timeout: 20_000 });
      await page.locator('[data-pair-mint]').click({ timeout: 15_000 });
      await page.locator('[data-pair-invite]').waitFor({ timeout: 20_000 });
      await page.waitForTimeout(800);
      const info = await page.evaluate(() => {
        const invite = document.querySelector('[data-pair-invite]') as HTMLElement;
        const whole = Math.round(invite.getBoundingClientRect().height);
        // Whole blocks left out, so what stays is the title, the timer, the QR, the code and the two buttons: the two hints under the QR,
        // the link to type by hand, the note about the two minutes, the sentence about this kind of device, the fine print under the buttons.
        const out = [
          ...invite.querySelectorAll<HTMLElement>('.fy-acc-invite__facts > .fy-acc-fine'),
          ...invite.querySelectorAll<HTMLElement>('.fy-acc-invite__url'),
          ...invite.querySelectorAll<HTMLElement>('.fy-acc-invite__main ~ p'),
        ];
        for (const el of out) el.style.display = 'none';
        return {
          whole,
          leftOut: out.length,
          width: Math.round(invite.getBoundingClientRect().width),
          height: Math.round(invite.getBoundingClientRect().height),
          blocks: Array.from(invite.children).map(el => `${el.tagName.toLowerCase()}.${(el.className as string).split(' ')[0]} ${String(Math.round(el.getBoundingClientRect().height))}`),
        };
      });
      await page.waitForTimeout(300);
      const shot = await shoot(ctx, page.locator('[data-pair-invite]'), OUT, `${stem}-390-${scheme}`);
      const text = (await page.locator('[data-pair-invite]').innerText()).replace(/\n/g, ' | ');
      report(stem, scheme, shot, errors, `invite whole ${String(info.whole)} blocks left out ${String(info.leftOut)}: ${info.blocks.join(' , ')} | text ${text.slice(0, 300)}`);
      if (/has no unlock screen|Cameras fail|Point the phone/iu.test(text)) throw new Error('a caveat is still in the invite picture');
      if (errors.length > 0) console.log(`INVITE ${scheme} errors ${errors.slice(0, 4).join(' | ').slice(0, 600)}`);
    } finally {
      await ctx.close();
    }
  } finally {
    await scene.stop();
  }
}

describe('segment 4 pictures (passkey and security), ROUND 2', () => {
  for (const scheme of ['light', 'dark'] as const) {
    it(`main: the Add-a-device invite ${scheme}`, async () => {
      await shootInvite(scheme, 's4-main-r2');
    }, 120_000);

    it(`feature: the passkey prompt, the one-change note ${scheme}`, async () => {
      const scene = await serveScene(packageRoot, 'fixtures/zz-s4r2-stepup-scene.tsx');
      try {
        const { ctx, page, errors } = await openPhone(browser, scene.origin, scheme, '');
        try {
          const dialog = page.locator('[data-step-up-dialog]');
          await dialog.waitFor({ timeout: 15_000 });
          await page.waitForTimeout(700);
          const text = await dialog.innerText();
          if (!text.includes('This confirms this one change')) throw new Error(`not the one-change note: ${text.replace(/\n/g, ' | ').slice(0, 300)}`);
          // the room the dialog keeps above its first line and under its last button (Cancel must not touch the bottom edge)
          const room = await dialog.evaluate(el => {
            const box = el.getBoundingClientRect();
            const first = el.firstElementChild as HTMLElement;
            const buttons = el.querySelectorAll('button');
            const last = buttons[buttons.length - 1] as HTMLElement;
            return `top ${String(Math.round(first.getBoundingClientRect().top - box.top))} under ${String(Math.round(box.bottom - last.getBoundingClientRect().bottom))} scroll ${String(el.scrollHeight - el.clientHeight)}`;
          });
          const box = await dialog.boundingBox();
          const shot = await shoot(ctx, dialog, OUT, `s4-feat1-passkey-r2-390-${scheme}`);
          report('s4-feat1-passkey-r2', scheme, shot, errors, `room ${room} bottomEdge ${String(Math.round((box?.y ?? 0) + (box?.height ?? 0)))} of 1100 | text ${text.replace(/\n/g, ' | ').slice(0, 260)}`);
        } finally {
          await ctx.close();
        }
      } finally {
        await scene.stop();
      }
    }, 120_000);
  }
});
