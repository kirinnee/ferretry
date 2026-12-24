/**
 * WHAT A DRAWING COSTS THE APP: one kind of thing at a time, more and more of it, until the app stands still for a second. In Safari
 * the sealed frame shares its process with the app, so a drawing can hold the app although the face's code is in a Worker. The numbers of
 * the slowest browser set `FACE_LIMITS`.
 *
 *   bun cost.ts <chrome|firefox|safari>
 */
import { buildFaceFrame } from '../../scripts/build-face-shell.ts';
import { startChrome, startFirefox, startSafari } from './drivers.ts';

const FULL = 'position:absolute;inset:0;';
const layers = (n: number, inner = 'x'): string => `<div class="a">${inner}</div>`.repeat(n);
const css =
  (rule: string): ((n: number) => [string, string]) =>
  n => [layers(n), `.a{${FULL}${rule}}`];

/** Every one covers the whole window, the worst a face can do with it. */
const KINDS: Readonly<Record<string, (n: number) => [string, string]>> = {
  'plain colour': css('background:#8882'),
  'words only': n => [`<p>${'<span>words </span>'.repeat(n)}</p>`, ''],
  gradient: css('background:conic-gradient(#f002,#00f2)'),
  opacity: css('background:#888;opacity:.1'),
  'box-shadow 40px': css('box-shadow:0 0 40px red;margin:50px'),
  'box-shadow 40px, 60 x 30': n => [layers(n), '.a{float:left;width:60px;height:30px;box-shadow:0 0 40px red}'],
  'text-shadow 20px': n => [layers(n, 'many words stand here '.repeat(4)), '.a{text-shadow:0 0 20px red,0 0 9px blue}'],
  'blur 4px': css('background:#8882;filter:blur(4px)'),
  'blur 40px': css('background:#8882;filter:blur(40px)'),
  'blur 8px, 60 x 30': n => [layers(n), '.a{float:left;width:60px;height:30px;background:red;filter:blur(8px)}'],
  'drop-shadow 20px': css('background:#8882;filter:drop-shadow(0 0 20px red)'),
  'colour filter': css('background:#8882;filter:hue-rotate(40deg) saturate(2)'),
  'backdrop blur 8px': css('background:#8882;backdrop-filter:blur(8px)'),
  blend: css('background:#8882;mix-blend-mode:difference'),
  mask: css('background:#8882;mask-image:linear-gradient(#000,#0000)'),
  'clip-path': css('background:#8882;clip-path:polygon(0 0,90% 9%,50% 99%)'),
  'svg masks': n => [
    `<svg style="${FULL}" width="1280" height="800"><defs><mask id="m"><circle cx="400" cy="400" r="400" fill="white"/></mask></defs>${'<rect width="1280" height="800" fill="#8882" mask="url(#m)"/>'.repeat(n)}</svg>`,
    '',
  ],
  'svg clips in clips': n => [
    `<svg style="${FULL}" width="1280" height="800"><defs><clipPath id="c"><circle cx="400" cy="400" r="400"/></clipPath></defs>${('<g clip-path="url(#c)">'.repeat(60) + '<rect width="1280" height="800" fill="#8882"/>' + '</g>'.repeat(60)).repeat(Math.ceil(n / 60))}</svg>`,
    '',
  ],
  'long svg paths': n => [
    `<svg style="${FULL}" width="1280" height="800">${`<path stroke="red" fill="none" d="M0 0${' l90 70 l-80 9'.repeat(10)}"/>`.repeat(n)}</svg>`,
    '',
  ],
  'will-change': css('background:#8882;will-change:transform'),
  '3d layers': css('background:#8882;transform:translateZ(1px) rotateY(9deg)'),
  '20,000 px wide and high': css('width:20000px;height:20000px;background:conic-gradient(#f002,#00f2)'),
  '20,000 px, blurred': css('width:20000px;height:20000px;background:#8882;filter:blur(8px)'),
  'keyframes on transform': css(
    'background:#8882;animation:k 1s infinite alternate}@keyframes k{to{transform:translate(90px)}',
  ),
  'keyframes on layout': n => [
    `<p>${layers(n)}</p>`,
    '.a{float:left;width:20px;animation:k 1s infinite alternate}@keyframes k{to{width:90px;padding:9px}}',
  ],
  'keyframes on box-shadow': css(
    'margin:50px;animation:k 1s infinite alternate}@keyframes k{to{box-shadow:0 0 40px red}',
  ),
  'flex in flex': n => [
    `<div>${('<div class="a">'.repeat(60) + 'x' + '</div>'.repeat(60)).repeat(Math.ceil(n / 60))}</div>`,
    '.a{display:flex;flex-wrap:wrap;flex:1 1 auto;padding:1px}',
  ],
  'grid in grid': n => [
    `<div>${('<div class="a">'.repeat(60) + 'x' + '</div>'.repeat(60)).repeat(Math.ceil(n / 60))}</div>`,
    '.a{display:grid;grid-template-columns:repeat(auto-fit,minmax(min-content,1fr));padding:1px}',
  ],
  'costly selectors': n => [
    `<div>${layers(n, '<span>x</span>')}</div>`,
    Array.from(
      { length: 200 },
      (_, i) => `div:has(~ .a:nth-last-child(${i + 2}n) span) .a:not(:has(p)) span{color:#${100 + i}}`,
    ).join(''),
  ],
};

const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const which = Bun.argv[2] ?? '';
const start = { chrome: startChrome, firefox: startFirefox, safari: startSafari }[which];
if (start === undefined) throw new Error('which browser? chrome, firefox or safari');
const app = await Bun.build({ entrypoints: [`${import.meta.dir}/app-page.ts`], format: 'iife', target: 'browser' });
const pages = new Map([
  [
    '/app',
    `<!doctype html><html lang="en"><title>app</title><body><script>${await app.outputs[0]?.text()}</script></body></html>`,
  ],
  ['/face', await buildFaceFrame()],
]);
const site = Bun.serve({
  fetch: request =>
    new Response(pages.get(new URL(request.url).pathname) ?? '', { headers: { 'content-type': 'text/html' } }),
  hostname: '127.0.0.1',
  port: 0,
});
const browser = await start();
try {
  console.log(
    `# What a drawing costs the app: ${browser.name}\nthe app's longest pause (its longest wait for a picture), ms`,
  );
  for (const [name, make] of Object.entries(KINDS)) {
    const line: string[] = [];
    let last = { ms: 1, n: 10 };
    for (const n of [10, 30, 100, 300, 1_000, 2_400, 4_800]) {
      // Not further than about 15 s of standing still, by what the step before took.
      if (last.ms > 1_000 || (last.ms > 100 && (last.ms * n) / last.n > 15_000)) break;
      const [html, sheet] = make(n);
      const source = `let n = 0; const html = ${JSON.stringify(html)}; const acts = face(() => html + '<p>' + n++ + '</p>', { css: ${JSON.stringify(sheet)} }); setInterval(() => acts.redraw(), 400);`;
      await browser.open(`${site.url.origin}/app`);
      await sleep(300);
      await browser.read('window.proof.forget()');
      await browser.read(
        `window.proof.mount('cost', ${JSON.stringify({ box: [0, 0, 1_280, 800], kind: 'face', shell: '/face', source })})`,
      );
      await sleep(2_500);
      const { slowest, slowestPicture } = JSON.parse(await browser.read('window.proof.state()'));
      const { events, endedAfter } = JSON.parse(await browser.read("window.proof.read('cost')"));
      last = { ms: Math.max(slowest, slowestPicture), n };
      line.push(
        `${n}: ${Math.round(slowest)} (${Math.round(slowestPicture)})${events.drawn > 0 ? '' : ' NOT DRAWN'}${endedAfter === null ? '' : ' ended'}`,
      );
      await browser.read("window.proof.unmount('cost')");
    }
    console.log(`${name}: ${line.join(' | ')}`);
  }
} catch (error) {
  console.error(`❌ ${String(error)}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await site.stop(true);
}
process.exit();
