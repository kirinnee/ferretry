/** THROWAWAY (never merged): the app's pages at 390 and 1280, light and dark, over the fake machine. FY_WALK39_SHOTS_DIR keeps pictures + findings. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync } from 'node:fs';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);
const scene = visualScene({ entry: './fixtures/mobile-scene.tsx', from: import.meta.dir, shots: 'WALK39' });
const DIR = process.env.FY_WALK39_SHOTS_DIR ?? '';
const PAGES: readonly (readonly [string, string])[] = [
  ['home', '/d/ws'],
  ['chat', '/d/ws/ferrets/zoe/chat'],
  ['agenda', '/d/ws/agenda'],
  ['board', '/d/ws/board'],
  ['projects', '/d/ws/projects'],
  ['project', '/d/ws/projects/9f3c2a54-7b1e-4d6a-9c11-2f8e77d3b901'],
  ['insights', '/d/ws/insights'],
  ['settings', '/d/ws/settings'],
  ['s-logins', '/d/ws/settings/logins/logins'],
  ['s-warden', '/d/ws/settings/warden/warden'],
  ['s-mcp', '/d/ws/settings/mcp/mcp'],
  ['this-device', '/settings'],
  ['pair', '/pair'],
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
            const read = await page.evaluate(() => {
              const small: string[] = [];
              for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, a[href], [role=tab], select, input'))) {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                if (window.innerWidth < 500 && r.height < 40 && small.length < 6) small.push(`${(el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`);
              }
              return {
                sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                title: document.title,
                text: (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 90),
                small,
              };
            });
            const line = `WALK ${name} ${width} ${mode} ${JSON.stringify(read)} errors=${JSON.stringify(run.errors.slice(0, 2))}`;
            process.stdout.write(`${line}\n`);
            if (DIR !== '') appendFileSync(`${DIR}/findings.txt`, `${line}\n`);
            await run.shot(page, `${name}-${width}-${mode}`);
          }));
});
