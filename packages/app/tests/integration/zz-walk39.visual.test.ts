/** THROWAWAY (never merged): two drawings for the settings pages at 1280 (A: the column centred, B: the cards in two columns). */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: './fixtures/mobile-scene.tsx', from: import.meta.dir, shots: 'WALK39' });
const LOOK = 'theme=watercolour-light&style=paint&palette=watercolour&mode=light';
const CHOICES: Readonly<Record<string, string>> = {
  now: '',
  A: '.fy-settings-page .max-w-xl, .fy-settings-page .max-w-lg, .fy-settings-page .max-w-md { margin-inline: auto !important; }',
  B: '.fy-settings-page .max-w-xl { max-width: none !important; } .fy-settings-page .max-w-xl > ul, .fy-settings-page .max-w-xl > section { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }',
};
describe('settings choices', () => {
  for (const [path, name] of [['/d/ws/settings/logins/logins', 'logins'], ['/d/ws/settings/mcp/mcp', 'mcp']] as const)
    for (const [choice, css] of Object.entries(CHOICES))
      it(`${name} ${choice}`, () =>
        scene.open({ width: 1280, height: 800, scheme: 'light' }, async (page, run) => {
          await run.goto(`${path}?${LOOK}`);
          await page.waitForTimeout(1500);
          await settled(page, { within: 30_000 }).catch(() => undefined);
          if (css !== '') await page.addStyleTag({ content: css });
          await page.waitForTimeout(500);
          await run.shot(page, `set-${name}-${choice}`);
        }));
});
