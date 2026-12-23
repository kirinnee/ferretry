import { describe, it, setDefaultTimeout } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/voice-step-scene.tsx', from: import.meta.dir, shots: 'SMALLPRINT' });

const looks = [
  { name: 'light', style: 'studio', theme: 'studio-light', scheme: 'light' },
  { name: 'dark', style: 'studio', theme: 'studio-dark', scheme: 'dark' },
  { name: 'paint', style: 'paint', theme: 'watercolour-light', scheme: 'light' },
] as const;
const widths = [390, 1280] as const;

describe('voice small print pictures', () => {
  for (const look of looks)
    for (const width of widths)
      it(`${look.name} ${width}`, () =>
        scene.open({ width, scheme: look.scheme }, async (page, run) => {
          const states: [string, string, string?][] = [
            ['fallback', 'engine=ready&runtime=quiet&speaker=1&choice=1'],
            ['stranded', 'engine=failed&strand=1'],
            ['install', 'engine=installing&speaker=1&choice=1', 'closed-only'],
          ];
          for (const [name, query, only] of states) {
            await run.goto(`/?theme=${look.theme}&style=${look.style}&machine=1&${query}${width === 390 ? '&phone=1' : ''}`);
            const root = page.locator('[data-voice-mode-setup]');
            await root.waitFor({ state: 'visible' });
            const row = page.locator('[data-setting-row="Speech on this machine"]');
            await row.waitFor({ state: 'visible' });
            await page.waitForTimeout(600);
            await row.screenshot({ path: `${process.env.FY_SMALLPRINT_SHOTS_DIR}/${look.name}-${width}-${name}-closed.png`, type: 'jpeg', quality: 55 });
            if (only !== undefined) continue;
            await row.locator('[data-setting-info]').click();
            await page.waitForTimeout(300);
            await row.screenshot({ path: `${process.env.FY_SMALLPRINT_SHOTS_DIR}/${look.name}-${width}-${name}-open.png`, type: 'jpeg', quality: 55 });
          }
          if (run.errors.length > 0) throw new Error(run.errors.join('\n'));
        }, { context: { deviceScaleFactor: 1 } }));
});
