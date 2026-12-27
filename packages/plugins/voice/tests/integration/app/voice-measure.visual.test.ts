/** Throwaway: where does the last line of the machine voice page stand against the foot's top? */
import { describe, expect, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/voice-step-scene.tsx', from: import.meta.dir, shots: 'NEXTPAGES' });
for (const cell of [{ width: 1280, height: 720 }, { width: 390, height: 844 }])
  describe(`voice measure ${cell.width}`, () => {
    it('measure', () =>
      scene.open({ width: cell.width, mode: 'light' as const }, async (page, run) => {
        await page.setViewportSize(cell);
        await run.goto('/?view=machine&machine=1&theme=watercolour-light');
        await page.waitForSelector('[data-voice-machine-step]');
        await settled(page);
        const m = await page.evaluate(() => {
          const sec = document.querySelector('[data-voice-machine-step]') as HTMLElement;
          const foot = document.querySelector('[data-step-footer]') as HTMLElement | null;
          const kids = [...sec.querySelectorAll('*')].filter(e => (e as HTMLElement).offsetHeight > 0);
          const last = Math.max(...kids.map(e => e.getBoundingClientRect().bottom));
          let scroller: HTMLElement | null = sec;
          while (scroller && !(['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
          const pageScroll = document.documentElement.scrollHeight - innerHeight;
          return { lastBottom: Math.round(last), footTop: foot ? Math.round(foot.getBoundingClientRect().top) : null, scroller: scroller ? scroller.tagName + '.' + scroller.className.slice(0, 40) : null, scrollH: scroller?.scrollHeight, clientH: scroller?.clientHeight, pageScroll };
        });
        console.log('VMEASURE', cell.width, JSON.stringify(m));
        await run.shot(page, `${cell.width}-voice-measure`, { fullPage: false });
        expect(true).toBe(true);
      }));
  });
