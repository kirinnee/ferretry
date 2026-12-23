/** THROWAWAY: pictures of the call bar and one contact sheet. FY_CALLBAR_SHOTS_DIR keeps them. */
import { expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/call-bar-scene.tsx', from: import.meta.dir, shots: 'CALLBAR' });
const LOOKS = [
  ['studio-light', '/?theme=studio-light', 'light'],
  ['studio-dark', '/?theme=studio-dark', 'dark'],
  ['paint-light', '/?style=paint&palette=watercolour&mode=light', 'light'],
  ['paint-dark', '/?style=paint&palette=watercolour&mode=dark', 'dark'],
] as const;
const lum = (rgb: number[]): number => {
  const [r, g, b] = rgb.map(v => {
    const s = (v ?? 0) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
};
const parse = (css: string): number[] => (css.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
const ratio = (a: number[], b: number[]): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};
const sheet: { name: string; b64: string }[] = [];
const report: string[] = [];

for (const width of [390, 1280]) {
  for (const [name, path, scheme] of LOOKS) {
    it(`draws the bars (${width}, ${name})`, () =>
      scene.open({ width, scheme }, async (page, run) => {
        await run.goto(path);
        await page.waitForSelector('[data-call-bar]');
        await settled(page);
        const read = await page.evaluate(() => {
          const out: Record<string, unknown>[] = [];
          for (const bar of document.querySelectorAll('[data-call-bar]')) {
            const end = bar.querySelector('[data-call-bar-end]') as HTMLElement;
            const mute = bar.querySelector('[data-call-bar-mute]') as HTMLElement;
            const e = getComputedStyle(end);
            const svg = getComputedStyle(end.querySelector('svg') as Element);
            const eb = end.getBoundingClientRect();
            const mb = mute.getBoundingClientRect();
            out.push({
              id: bar.getAttribute('data-call-bar'),
              name: bar.querySelector('.fy-call-bar__name')?.textContent,
              bg: e.backgroundColor,
              ink: svg.color || e.color,
              muteInk: getComputedStyle(mute).color,
              endBox: [eb.left, eb.top, eb.width, eb.height],
              muteBox: [mb.left, mb.top, mb.width, mb.height],
              gap: eb.left - (mb.left + mb.width),
              barRight: bar.getBoundingClientRect().right,
              overflow: document.documentElement.scrollWidth > window.innerWidth,
            });
          }
          return out;
        });
        for (const bar of read) {
          const bg = parse(String(bar.bg));
          const ink = parse(String(bar.ink));
          const r = ratio(bg, ink);
          report.push(`${width} ${name} ${bar.name}: bg ${bar.bg} ink ${bar.ink} contrast ${r.toFixed(2)} gap ${bar.gap} end ${JSON.stringify(bar.endBox)} mute ${JSON.stringify(bar.muteBox)}`);
          expect((bg[0] ?? 0) > (bg[1] ?? 0) + 40, `${name} End is red-ish: ${bar.bg}`).toBe(true);
          expect(r, `${name} contrast`).toBeGreaterThanOrEqual(4.5);
          expect(bar.gap as number).toBeGreaterThanOrEqual(6);
          expect((bar.endBox as number[])[2]).toBeGreaterThanOrEqual(44);
          expect((bar.endBox as number[])[3]).toBeGreaterThanOrEqual(44);
          expect(bar.overflow).toBe(false);
        }
        expect(read.map(bar => bar.name)).toEqual(['Jaydin', 'Jaydin', 'Quartermaster-Of-The-Long-Names']);
        const stage = page.locator('[data-stage]');
        const buffer = await stage.screenshot();
        sheet.push({ name: `${width} ${name}`, b64: buffer.toString('base64') });
        expect(run.errors).toEqual([]);
      }));
  }
}

it('puts them on one contact sheet', () =>
  scene.open({ width: 1600, scheme: 'light' }, async (page, run) => {
    console.log(report.join('\n'));
    const cell = (s: { name: string; b64: string }) =>
      `<figure style="margin:0"><figcaption style="font:600 14px sans-serif">${s.name}</figcaption><img style="width:${s.name.startsWith('390') ? 390 : 780}px;border:1px solid #888" src="data:image/png;base64,${s.b64}"></figure>`;
    const phones = sheet.filter(s => s.name.startsWith('390')).map(cell).join('');
    const wides = sheet.filter(s => s.name.startsWith('1280')).map(cell).join('');
    await page.setContent(
      `<body style="margin:12px;background:#fff"><div style="display:flex;gap:12px;flex-wrap:wrap">${phones}</div><div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:16px">${wides}</div></body>`,
    );
    await run.shot(page, 'contact-sheet', { fullPage: true });
  }));
