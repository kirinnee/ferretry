/** Throwaway measurement: what one Chrome screencast sends (size per picture, pictures a second) for a moving and a still page. Invented pages only. */
import { describe, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '../support/browser/chromium.ts';

setDefaultTimeout(240_000);
const MOVING = `<body style="margin:0;font:16px sans-serif"><div id=t style="width:100%"></div><script>
const lines=[];for(let i=0;i<120;i++)lines.push('Line '+i+' of an invented page that scrolls: the quick brown fox jumps over the lazy dog '+(i*7919%1000));
document.getElementById('t').innerHTML=lines.map(l=>'<p style="margin:6px 8px">'+l+'</p>').join('');
let y=0;const step=()=>{y=(y+9)%2400;scrollTo(0,y);requestAnimationFrame(step)};step();</script></body>`;
const NOISY = `<body style="margin:0"><canvas id=c width=1280 height=900 style="width:100vw;height:100vh"></canvas><script>
const c=document.getElementById('c'),x=c.getContext('2d');const draw=()=>{for(let i=0;i<400;i++){x.fillStyle='hsl('+(Math.random()*360)+',70%,50%)';x.fillRect(Math.random()*1280,Math.random()*900,60,60)}requestAnimationFrame(draw)};draw();</script></body>`;
const STILL = `<body style="margin:0;font:16px sans-serif">${'<p style="margin:6px 8px">A still invented page, nothing moves here at all.</p>'.repeat(40)}</body>`;
const SIZES = [
  { name: '390', w: 390, h: 844 },
  { name: '1280', w: 1280, h: 800 },
] as const;
const QUALITIES = [30, 50, 80] as const;
const PAGES = [
  { name: 'scrolling-text', html: MOVING },
  { name: 'noisy-canvas', html: NOISY },
  { name: 'still', html: STILL },
] as const;

describe('picture measure', () => {
  for (const size of SIZES)
    for (const page of PAGES)
      for (const quality of QUALITIES)
        it(`${size.name} ${page.name} q${quality}`, async () => {
          const browser = await sharedChromium();
          const context = await browser.newContext({ viewport: { width: size.w, height: size.h } });
          const tab = await context.newPage();
          await tab.setContent(page.html);
          const cdp = await context.newCDPSession(tab);
          let frames = 0;
          let bytes = 0;
          const sizes: number[] = [];
          cdp.on('Page.screencastFrame', (event: { data: string; sessionId: number }) => {
            const n = Math.floor((event.data.length * 3) / 4);
            frames += 1;
            bytes += n;
            sizes.push(n);
            void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
          });
          await cdp.send('Page.startScreencast', {
            format: 'jpeg',
            quality,
            maxWidth: size.w,
            maxHeight: size.h,
            everyNthFrame: 1,
          });
          const seconds = 4;
          await new Promise(resolve => setTimeout(resolve, seconds * 1000));
          await cdp.send('Page.stopScreencast');
          sizes.sort((a, b) => a - b);
          const median = sizes[Math.floor(sizes.length / 2)] ?? 0;
          process.stdout.write(
            `PM ${size.name} ${page.name} q${quality}: ${JSON.stringify({ fps: +(frames / seconds).toFixed(1), kbPerFrame: Math.round(median / 1024), kbPerSecUncapped: Math.round(bytes / 1024 / seconds) })}\n`,
          );
          await context.close();
        });
});
