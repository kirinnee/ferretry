/** THROWAWAY (never merged): is each line of the overview level with its label? */
import { beforeAll, it, setDefaultTimeout } from 'bun:test';
import { settled, sharedChromium, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(400_000);
const sceneHost = visualScene({ entry: new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname });
let origin = '';
beforeAll(() => { origin = sceneHost.origin(); }, 400_000);
it('level', async () => {
  const browser = await sharedChromium();
  for (const [theme, style] of [['studio-light', '']] as const) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const tab = await context.newPage();
    await tab.goto(`${origin}/d/ws/agenda/zoe/A1?asks=1&cards=item-choice&theme=${theme}${style === '' ? '' : `&style=${style}`}`);
    await tab.waitForSelector('[data-item-overview]');
    await tab.waitForTimeout(2_000);
    await settled(tab, { within: 20_000 }).catch(() => undefined);
    const seen = await tab.evaluate(() => {
      const dl = document.querySelector('[data-item-overview]') as HTMLElement;
      const box = (el: Element | null) => { if (el === null) return null; const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); const c = getComputedStyle(el); return [el.tagName, String(el.className).slice(0, 60), Math.round(b.top * 10) / 10, c.marginTop, c.marginBottom, c.paddingTop, c.paddingBottom, el.getBoundingClientRect().top, el.getBoundingClientRect().height, c.fontSize, c.lineHeight]; };
      const chain: unknown[] = [];
      for (const el of dl.querySelectorAll('*')) chain.push(box(el));
      return { style: document.documentElement.dataset.style, html: dl.outerHTML.slice(0, 700), chain };
    });
    console.log(`LVL == ${theme} ${style} ${seen.style}`);
    for (const each of seen.chain) console.log('LVL ' + JSON.stringify(each).slice(0, 330));
    const cdp = await context.newCDPSession(tab);
    await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-item-overview] dd p' });
    const got = await cdp.send('CSS.getMatchedStylesForNode', { nodeId });
    for (const { rule, matchingSelectors } of got.matchedCSSRules ?? []) {
      const m = rule.style.cssProperties.filter(p => p.name.startsWith('margin')).map(p => p.name + ':' + p.value + (p.important ? '!' : '') + (p.disabled ? ' off' : ''));
      if (m.length > 0) console.log('LVL ' + JSON.stringify({ sel: rule.selectorList.selectors.filter((_, i) => matchingSelectors.includes(i)).map(s => [s.text, s.specificity]), m, layers: rule.layers?.map(l => l.text), media: rule.media?.map(x => x.text) }).slice(0, 390));
    }
    const all = await tab.evaluate(() => [...document.styleSheets].map(s => { try { return [s.href?.slice(-40) ?? 'inline', s.cssRules.length, [...s.cssRules].filter(r => r.cssText.includes('fy-item-overview')).map(r => r.cssText.slice(0, 120))]; } catch { return ['closed']; } }));
    console.log('LVL ' + JSON.stringify(all).slice(0, 380)); console.log('LVL ' + JSON.stringify(all).slice(380, 760));
    await context.close();
  }
});
