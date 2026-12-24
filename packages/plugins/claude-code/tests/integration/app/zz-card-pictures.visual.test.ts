/** THROWAWAY (pictures only, never in a PR): five permission cards x 390/1280 x light/dark, real Chrome, made-up values. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/zz-card-pictures-scene.tsx', from: import.meta.dir, shots: 'CARDS' });
const NAMES = ['1-codex-3-lines', '2-codex-40-lines', '3-codex-short', '4-claude-long', '5-claude-short', '6-claude-three-lines', '7-unknown-title'] as const;
const report: unknown[] = [];
const THREE = 'echo ok   # note\necho two\necho three >> notes.txt';

for (const width of [390, 1280] as const)
  for (const scheme of ['light', 'dark'] as const)
    for (const [index, name] of NAMES.entries())
      it(`${name} at ${width} ${scheme}`, () =>
        scene.open({ width, scheme, height: 1100 }, async (page, run) => {
          await run.goto(`/?theme=studio-${scheme}&card=${index + 1}`);
          await page.waitForSelector('[data-permission-request]');
          await settled(page);
          const read = await page.evaluate(command => {
            const card = document.querySelector('[data-permission-request]') as HTMLElement;
            const at = card.getBoundingClientRect();
            const pre = card.querySelector('pre');
            const buttons = [...card.querySelectorAll('button')].map(button => {
              const box = button.getBoundingClientRect();
              return {
                text: button.textContent,
                left: Math.round(box.left),
                right: Math.round(box.right),
                height: Math.round(box.height),
                cut: button.scrollWidth > button.clientWidth + 1,
              };
            });
            return {
              viewport: window.innerWidth,
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              card: { left: Math.round(at.left), right: Math.round(at.right), height: Math.round(at.height) },
              pre: pre === null ? null : { scroll: pre.scrollHeight, client: pre.clientHeight, wide: pre.scrollWidth - pre.clientWidth, text: pre.textContent },
              paragraphs: [...card.querySelectorAll('p')].map(p => p.textContent),
              code: card.querySelector('code')?.textContent ?? null,
              buttons,
              blocks: [...card.querySelectorAll('*')].filter(node => (node as HTMLElement).innerText === command).map(node => node.tagName + '.' + (node.getAttribute('data-permission-command') ?? '')),
              shown: [...card.querySelectorAll('pre,code')].map(node => (node as HTMLElement).innerText),
              outside: buttons.filter(b => b.left < Math.round(at.left) || b.right > Math.round(at.right)).length,
            };
          }, THREE);
          report.push({ name, width, scheme, ...read });
          const bottom = await page.evaluate(() => Math.ceil((document.querySelector('[data-frame]') as HTMLElement).getBoundingClientRect().bottom) + 16);
          await run.shot(page, `${name}-${width}-${scheme}`, { clip: { x: 0, y: 0, width, height: bottom } });
          const dir = process.env.FY_CARDS_SHOTS_DIR ?? '';
          if (dir !== '') {
            await mkdir(dir, { recursive: true });
            await writeFile(`${dir}/report.json`, JSON.stringify(report, null, 1));
          }
          expect(run.errors).toEqual([]);
          expect(read.sideways).toBeLessThanOrEqual(0);
        }));
