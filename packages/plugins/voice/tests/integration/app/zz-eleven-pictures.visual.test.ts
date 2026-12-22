/** SCRATCH (not committed): the e-eleven-* pictures. FY_ELEVEN_SHOTS_DIR=<dir> */
import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/zz-eleven-scene.tsx', from: import.meta.dir, shots: 'ELEVEN' });

describe('eleven pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      for (const name of ['ask', 'waiting', 'saved'] as const)
        it(`${name} ${width} ${mode}`, () =>
          scene.open({ width, scheme: mode, height: width === 390 ? 900 : 700 }, async (page, run) => {
            await run.goto(`/?scene=${name}&theme=studio-${mode}`);
            await page.waitForSelector('[data-voice-reply-source]');
            await settled(page);
            if (name === 'ask') {
              await page.locator('[data-voice-reply-source] label', { hasText: 'ElevenLabs' }).first().click();
              await page.waitForSelector('[data-voice-eleven-ask]');
            } else if (name === 'waiting') {
              await page.waitForSelector('[data-voice-eleven-waiting]');
            } else {
              await page.waitForSelector('[data-voice-eleven-waiting]');
              await page.locator('[data-voice-eleven-yes]').click();
              await page.waitForSelector('[data-voice-reply-pending]');
            }
            await settled(page);
            await run.shot(page, `e-eleven-${name}-${width}-${mode}`, { fullPage: true });
          }));
});
