/** THROWAWAY (never in a PR branch): shots of the CI tab, old or new tree, by FY_H1PIC_SHOTS_DIR; then the sheets, as JPEG. */
import { describe, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/zz-ci-pic-scene.tsx', from: import.meta.dir, shots: 'H1PIC' });
const NEW = process.env.FY_H1PIC_SHOTS_DIR ?? '';
const OLD = process.env.FY_H1PIC_OLD_DIR ?? '';

describe('CI tab pictures', () => {
  for (const width of [390, 1280])
    for (const mode of ['light', 'dark'] as const)
      it(`${width} ${mode}`, () =>
        scene.open({ width, scheme: mode }, async (page, run) => {
          await run.goto(`/?mode=${mode}`);
          await page.waitForSelector('[data-scene-ready]');
          await settled(page);
          await page.waitForTimeout(600);
          await run.shot(page, `${width}-${mode}`);
        }));

  // One sheet each size: old beside new, light and dark.
  for (const width of [390, 1280])
    it(`sheet ${width}`, () =>
      scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
        if (OLD === '' || NEW === '') return;
        const b64 = async (dir: string, name: string) => (await readFile(join(dir, `${name}.png`))).toString('base64');
        const cells: [string, string][] = [];
        for (const mode of ['light', 'dark'])
          for (const [label, dir] of [['OLD', OLD], ['NEW', NEW]] as const)
            cells.push([`${label} · ${mode} · ${width}`, await b64(dir, `${width}-${mode}`)]);
        const cell = (c: [string, string]) =>
          `<figure style="margin:0"><figcaption style="font:600 20px sans-serif;color:#fff;padding:6px 0">${c[0]}</figcaption><img style="display:block;max-width:100%" src="data:image/png;base64,${c[1]}"></figure>`;
        const grid = width === 390 ? 'grid-template-columns:repeat(4,390px)' : 'grid-template-columns:repeat(2,1280px)';
        await page.setViewportSize({ width: width === 390 ? 1700 : 2620, height: 800 });
        await page.setContent(`<body style="margin:0;background:#222;padding:12px"><div style="display:grid;${grid};gap:12px">${cells.map(cell).join('')}</div></body>`);
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(NEW, `sheet-${width}.jpg`), type: 'jpeg', quality: 70, fullPage: true });
      }));
});
