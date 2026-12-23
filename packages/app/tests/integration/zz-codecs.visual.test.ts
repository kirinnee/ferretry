import { it, setDefaultTimeout } from 'bun:test';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(300_000);
const host = visualScene({ entry: new URL('./fixtures/zz-paint-scene.tsx', import.meta.url).pathname });
it('code box computed', async () => {
  const browser = await sharedChromium();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 844 } });
  const tab = await ctx.newPage();
  await tab.goto(`${host.origin()}/d/ws/ferrets/mika/chat?style=paint&palette=watercolour&mode=light`);
  await tab.waitForSelector('.code-block', { timeout: 60_000 });
  await settled(tab, { within: 30_000 });
  const r = await tab.evaluate(() => {
    const out: string[] = [];
    const cb = document.querySelector('.code-block') as HTMLElement;
    const els: HTMLElement[] = [cb, ...(cb.querySelectorAll('*') as unknown as HTMLElement[])];
    for (const e of els.slice(0, 12)) {
      const c = getComputedStyle(e);
      out.push(
        `${e.tagName}.${e.className} pad=${c.padding} bg=${c.backgroundColor}|${c.backgroundImage.slice(0, 40)} border=${c.borderTopWidth} disp=${c.display}`,
      );
    }
    return out;
  });
  console.log('CS\n' + r.join('\n'));
});
