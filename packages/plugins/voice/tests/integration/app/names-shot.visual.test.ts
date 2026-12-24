import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/names-shot-scene.tsx', from: import.meta.dir, shots: 'NAMES' });
describe('the dictation context placeholder', () => {
  for (const width of [390, 1280] as const)
    for (const scheme of ['light', 'dark'] as const)
      it(`shows the invented services (${width}, ${scheme})`, () =>
        scene.open({ width, scheme }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}`);
          await page.waitForSelector('#stt-user-context');
          expect(await page.locator('#stt-user-context').getAttribute('placeholder')).toBe(
            'I work on ferretry and the daemon fleet.\nOur services: lantern, meadow, orchard.',
          );
          await page.locator('#stt-user-context').scrollIntoViewIfNeeded();
          await settled(page);
          await run.shot(page, `voice-${width}-${scheme}`);
          expect(run.errors).toEqual([]);
        }));
});
