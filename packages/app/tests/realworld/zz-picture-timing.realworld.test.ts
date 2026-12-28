/** Throwaway: how long one screenshot takes at quality 50 and 80, and whether the moving pictures are held up while it runs. Invented page. */
import { it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '../support/browser/chromium.ts';

setDefaultTimeout(240_000);
const MOVING = `<body style="margin:0;font:16px sans-serif"><div id=t></div><script>
document.getElementById('t').innerHTML=Array.from({length:120},(_, i)=>'<p style="margin:6px 8px">Line '+i+' of an invented page that scrolls: the quick brown fox jumps over the lazy dog</p>').join('');
let y=0;const step=()=>{y=(y+9)%2400;scrollTo(0,y);requestAnimationFrame(step)};step();</script></body>`;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

for (const [name, width, height] of [
  ['390', 390, 844],
  ['1280', 1280, 800],
] as const)
  it(`timing ${name}`, async () => {
    const browser = await sharedChromium();
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.setContent(MOVING);
    const cdp = await context.newCDPSession(page);
    const arrivals: number[] = [];
    cdp.on('Page.screencastFrame', (event: { sessionId: number }) => {
      arrivals.push(performance.now());
      void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
    });
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 50,
      maxWidth: width,
      maxHeight: height,
      everyNthFrame: 1,
    });
    await new Promise(resolve => setTimeout(resolve, 1000));
    for (const quality of [50, 80, 50, 80]) {
      const durations: number[] = [];
      let worstGap = 0;
      for (let round = 0; round < 25; round += 1) {
        const before = arrivals.length;
        const started = performance.now();
        await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, fromSurface: true });
        const ended = performance.now();
        durations.push(ended - started);
        // Pictures that arrived while the screenshot ran, and the longest wait between two pictures around it.
        const inside = arrivals.slice(before).filter(at => at >= started && at <= ended + 1);
        const around = [started, ...arrivals.filter(at => at >= started && at <= ended + 100), ended + 100].sort(
          (a, b) => a - b,
        );
        for (let index = 1; index < around.length; index += 1)
          worstGap = Math.max(worstGap, (around[index] ?? 0) - (around[index - 1] ?? 0));
        void inside;
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      process.stdout.write(
        `TM ${name} q${quality}: ${JSON.stringify({ medianMs: Math.round(median(durations)), maxMs: Math.round(Math.max(...durations)), worstGapBetweenPicturesMs: Math.round(worstGap) })}\n`,
      );
    }
    await cdp.send('Page.stopScreencast');
    await context.close();
  });
