/** THROWAWAY (never merged): chat, New ferret, Runtimes, first setup at 390 and 1280, light and dark. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: './fixtures/mobile-scene.tsx', from: import.meta.dir, shots: 'WALK39' });
const DIR = process.env.FY_WALK39_SHOTS_DIR ?? '';
const PAGES: readonly (readonly [string, string])[] = [
  ['chat', '/d/ws/ferrets/zoe/chat'],
  ['new', '/d/ws/new'],
  ['runtimes', '/d/ws/settings/runtimes/runtimes'],
  ['profiles', '/d/ws/settings/runtimes/profiles'],
  ['setup', '/onboarding'],
];
const LOOKS = {
  light: 'theme=watercolour-light&style=paint&palette=watercolour&mode=light',
  dark: 'theme=watercolour-dark&style=paint&palette=watercolour&mode=dark',
} as const;
describe('walk', () => {
  for (const [name, path] of PAGES)
    for (const width of [390, 1280] as const)
      for (const mode of ['light', 'dark'] as const)
        it(`${name} ${width} ${mode}`, () =>
          scene.open({ width, height: width === 390 ? 844 : 800, scheme: mode }, async (page, run) => {
            await run.goto(`${path}?${LOOKS[mode]}`);
            await page.waitForTimeout(1500);
            await settled(page, { within: 30_000 }).catch(() => undefined);
            const read = await page.evaluate(() => ({
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              text: (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 100),
            }));
            const line = `WALK ${name} ${width} ${mode} ${JSON.stringify(read)} errors=${JSON.stringify(run.errors.slice(0, 2))}`;
            process.stdout.write(`${line}\n`);
            if (DIR !== '') appendFileSync(`${DIR}/findings.txt`, `${line}\n`);
            await run.shot(page, `${name}-${width}-${mode}`, { fullPage: false });
          }));
});
