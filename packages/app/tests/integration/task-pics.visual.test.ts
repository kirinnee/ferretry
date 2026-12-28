import { it, setDefaultTimeout } from 'bun:test';
import { visualScene } from '../support/browser/index.ts';
setDefaultTimeout(200_000);
const scene = visualScene({ entry: 'fixtures/task-scene.tsx', from: import.meta.dir, shots: 'TASK' });
it('probe', () => scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
  await run.goto('/d/ws/task/F21?style=paint&palette=watercolour&mode=light');
  await page.locator('.fy-board-detail__title').first().waitFor({ timeout: 30_000 }); await page.waitForTimeout(1500);
  const walk = await page.evaluate(() => { const out: string[] = []; for (const sel of ['.kt-seg-card', '.fy-work-doc__text']) { let n: Element | null = document.querySelector(sel); let d = 0; while (n && d < 12) { const r = n.getBoundingClientRect(); const c = getComputedStyle(n); out.push(`${d} ${n.tagName}.${n.className.toString().slice(0, 40)} h=${r.height.toFixed(1)} y=${r.top.toFixed(1)} m=${c.marginTop}/${c.marginBottom} p=${c.paddingTop} lh=${c.lineHeight} fs=${c.fontSize}`); n = n.lastElementChild; d += 1; } } return out; });
  for (const line of walk) console.log('W', line);
}));
