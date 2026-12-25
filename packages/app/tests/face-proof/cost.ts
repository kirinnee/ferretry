/**
 * WHAT A DRAWING COSTS THE APP: one kind of thing at a time, more and more of it. In Safari the sealed frame shares its process with
 * the app, so a drawing can hold the app although the face's code is in a Worker.
 *
 *   bun cost.ts <chrome|firefox|safari>          with the budget: everything it lets through must hold the app less than a second
 *                                                EVERY row of this file; red when one was not measured. No list of names stands anywhere else
 *   bun cost.ts <chrome|firefox|safari> --free   without it: the numbers `weight.ts` is made of
 */
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import type { BunPlugin } from 'bun';
import { buildFaceFrame } from '../../scripts/build-face-shell.ts';
import { startChrome, startFirefox, startSafari } from './drivers.ts';

const FULL = 'position:absolute;inset:0;';
const layers = (n: number, inner = 'x'): string => `<div class="a">${inner}</div>`.repeat(n);
const css =
  (rule: string): ((n: number) => [string, string]) =>
  n => [layers(n), `.a{${FULL}${rule}}`];

/** A black picture of many pixels in few bytes. */
const blankPicture = (side: number): string => {
  const chunk = (name: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const ends = Buffer.alloc(8);
    ends.writeUInt32BE(data.length, 0);
    ends.writeUInt32BE(Bun.hash.crc32(body), 4);
    return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  // One bit for each pixel, shades of grey.
  head[8] = 1;
  const rows = Buffer.alloc((Math.ceil(side / 8) + 1) * side);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', new Uint8Array()),
  ]).toString('base64');
};

/** Every one covers the whole window, the worst a face can do with it. */
const colours = (pairs: number): string => Array(Math.min(pairs, 9_000)).fill('red,blue').join(',');
/** The same, each at a place of its own. */
const placed = (pairs: number, apart: number, unit: string): string =>
  Array.from(
    { length: Math.min(pairs, 9_000) * 2 },
    (_, at) => `${at % 2 === 0 ? 'red' : 'blue'} ${(at * apart).toFixed(3)}${unit}`,
  ).join(',');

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
  'inline blocks in one another': n => [
    `<div>${('<div class="a">'.repeat(60) + 'x' + '</div>'.repeat(60)).repeat(Math.ceil(n / 60))}</div>`,
    '.a{display:inline-block;width:fit-content;padding:1px}',
  ],
  'five grids in one another': n => [
    `<div>${('<div class="a">'.repeat(5) + 'x' + '</div>'.repeat(5)).repeat(Math.ceil(n / 5))}</div>`,
    '.a{display:grid;grid-template-columns:repeat(auto-fit,minmax(min-content,1fr));padding:1px}',
  ],
  'five tables in one another': n => [
    `<div>${('<table><tr><td>'.repeat(5) + 'x' + '</td></tr></table>'.repeat(5)).repeat(Math.ceil(n / 15))}</div>`,
    '',
  ],
  'twenty flex boxes in one another': n => [
    `<div>${('<div class="a">'.repeat(20) + 'x' + '</div>'.repeat(20)).repeat(Math.ceil(n / 20))}</div>`,
    '.a{display:flex;flex-wrap:wrap;flex:1 1 auto;padding:1px}',
  ],
  'gradients in one element': n => [
    '<div class="a"></div>',
    `.a{${FULL}background-image:${Array(n).fill('linear-gradient(#f002,#00f2)').join(',')}}`,
  ],
  'shadows on one element': n => [
    '<div class="a"></div>',
    `.a{${FULL}margin:50px;box-shadow:${Array(n).fill('0 0 40px red').join(',')}}`,
  ],
  'before and after': n => [
    layers(n),
    `.a::before,.a::after{content:'';${FULL}background:conic-gradient(#f002,#00f2);opacity:.5}`,
  ],
  'words from a rule': n => [layers(n), `.a::before{content:'${'many words '.repeat(900)}'}`],
  'small dashes': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<path stroke="red" fill="none" stroke-dasharray=".02" d="M0 0L1280 800L0 800L1280 0"/>'.repeat(n)}</svg>`,
    '',
  ],
  'a mask of many shapes': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><mask id="m">${'<circle cx="400" cy="400" r="400" fill="white"/>'.repeat(100)}</mask>${'<rect width="1280" height="800" fill="red" mask="url(#m)"/>'.repeat(n)}</svg>`,
    '',
  ],
  'large letters': n => [layers(n, 'WM'), `.a{${FULL}font-size:900px;color:#8882}`],
  'a group far wider than its box': n => [
    layers(n, '<p></p>'),
    '.a{position:absolute;width:1px;height:1px;filter:blur(20px)}p{width:1280px;height:800px;background:#8882}',
  ],
  'small, then scaled up': n => [
    layers(n),
    '.a{position:absolute;width:9px;height:9px;background:red;filter:blur(1px)}.u{transform:scale(4)}',
  ],
  'grows by an overshoot': n => [
    layers(n),
    '.a{position:absolute;width:1px;height:1px;background:conic-gradient(red,blue);animation:k 2s infinite cubic-bezier(.3,900,.6,-900)}@keyframes k{to{width:2px;height:2px}}',
  ],
  'grows after a while': n => [
    layers(n),
    '.a{position:absolute;width:1px;height:1px;background:conic-gradient(red,blue);animation:k 1s 1s infinite}@keyframes k{50%{width:1280px;height:800px}}',
  ],
  'a blur scaled by zoom': n => [
    layers(n),
    '.a{position:absolute;width:9px;height:9px;background:red;zoom:150;filter:blur(1px)}',
  ],
  'a shadow scaled up': n => [
    layers(n),
    '.a{position:absolute;width:9px;height:9px;box-shadow:0 0 9px red}.u{transform:scale(4)}',
  ],
  'letters with a shadow, scaled up': n => [
    layers(n, 'WM'),
    '.a{position:absolute;width:9px;height:9px;text-shadow:0 0 9px red}.u{transform:scale(4)}',
  ],
  'a gradient scaled up': n => [
    layers(n),
    '.a{position:absolute;width:9px;height:9px;background:conic-gradient(#f002,#00f2)}.u{transform:scale(4)}',
  ],
  'a blur in a scaled drawing': n => [
    `<svg style="${FULL}" viewBox="0 0 9 6">${'<g class="a"><circle cx="4" cy="3" r="2" fill="#8882"/></g>'.repeat(n)}</svg>`,
    '.a{filter:blur(1px)}',
  ],
  'a blur scaled in a box without a size': n => [
    layers(n, '<p></p>'),
    '.a{position:absolute;width:0;height:0;filter:blur(1px)}p{width:9px;height:9px;background:red}.u{transform:scale(4)}',
  ],
  'dotted borders': css('border:1px dotted red;border-radius:40px'),
  'tiles of one pixel': css('background:conic-gradient(#f002,#00f2) 0 0/1px 1px'),
  'stripes thinner than a pixel': css('background:repeating-radial-gradient(#f002 0,#00f2 .01px,#0f02 .02px)'),
  'many colours in one gradient': n => ['<div class="a"></div>', `.a{${FULL}background:conic-gradient(${colours(n)})}`],
  'many colours in a line': n => ['<div class="a"></div>', `.a{${FULL}background:linear-gradient(${colours(n)})}`],
  'many colours in rings': n => ['<div class="a"></div>', `.a{${FULL}background:radial-gradient(${colours(n)})}`],
  'many colours behind names': n => [
    '<div class="a"></div>',
    `main,div{--a:${colours(10)};--b:${Array(10).fill('var(--a)').join(',')}}.a{${FULL}background:conic-gradient(${Array(
      Math.ceil(n / 100),
    )
      .fill('var(--b)')
      .join(',')})}`,
  ],
  'many colours in small rings': n => [
    '<div class="a"></div>',
    `.a{${FULL}background:repeating-radial-gradient(circle at 9px 9px,${placed(n, 1 / 9, 'px')})}`,
  ],
  'many colours in a repeated circle': n => [
    '<div class="a"></div>',
    `.a{width:90px;height:90px;border-radius:50%;background:repeating-conic-gradient(${placed(n, 1 / 50, 'deg')})}`,
  ],
  'ten layers of many colours': n => [
    '<div class="a"></div>',
    `.a{${FULL}background:${Array(10)
      .fill(`conic-gradient(${colours(Math.ceil(n / 10))})`)
      .join(',')}}`,
  ],
  'small gradients of two hundred colours': n => [
    layers(n),
    `.a{float:left;width:20px;height:20px;background:conic-gradient(${colours(100)})}`,
  ],
  'small gradients of sixty colours': n => [
    layers(n),
    `.a{float:left;width:20px;height:20px;background:conic-gradient(${colours(30)})}`,
  ],
  'many colours in a drawn gradient': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><linearGradient id="g">${'<stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/>'.repeat(n / 2)}</linearGradient><rect width="1280" height="800" fill="url(#g)"/></svg>`,
    '',
  ],
  'wavy lines under words': n => [
    `<p>${'<span>words </span>'.repeat(n)}</p>`,
    'span{text-decoration:underline wavy red}',
  ],
  'balanced words': n => [`<p class="a">${'many words '.repeat(n * 4)}</p>`, '.a{text-wrap:balance}'],
  'pretty words': n => [`<p class="a">${'many words '.repeat(n * 4)}</p>`, '.a{text-wrap:pretty}'],
  'floats of all sizes': n => [
    Array.from(
      { length: n },
      (_, i) => `<div class="a" style="width:${1 + ((i * 37) % 300)}px;height:${1 + ((i * 53) % 90)}px"></div>`,
    ).join(''),
    '.a{float:left}.a:nth-child(3n){float:right}',
  ],
  'grids with many columns': n => [
    layers(n),
    '.a{display:grid;width:20000px;grid-template:repeat(200,1px)/repeat(auto-fill,1px)}',
  ],
  'grids as wide as can be': n => [
    layers(n),
    '.a{display:grid;width:30000000px;height:30000000px;grid-template:repeat(auto-fill,20px)/repeat(auto-fill,20px)}',
  ],
  'grids with written columns': n => [layers(n), `.a{display:grid;grid-template-columns:${'1px '.repeat(400)}}`],
  'a thing on a far line': n => [layers(n), 'main{display:grid}.a{grid-area:9999/9999}'],
  'cells of nine by nine': n => [
    `<table>${'<tr><td colspan="9" rowspan="9">x</td><td>y</td></tr>'.repeat(n / 2)}</table>`,
    '',
  ],
  'five clips in one another': n => [
    `<svg style="${FULL}" width="1280" height="800"><defs><clipPath id="c"><circle cx="400" cy="400" r="400"/></clipPath></defs>${('<g clip-path="url(#c)">'.repeat(5) + '<rect width="9" height="9" fill="#8882"/>' + '</g>'.repeat(5)).repeat(Math.ceil(n / 6))}</svg>`,
    '',
  ],
  'wide cells': n => [`<table>${'<tr><td colspan="99" rowspan="99">x</td><td>y</td></tr>'.repeat(n / 2)}</table>`, ''],
  'columns of words': n => [
    `<div class="a">${'<p>many words stand here</p>'.repeat(n)}</div>`,
    '.a{columns:20 9px;height:90px}',
  ],
  'a picture that unpacks': n => [
    `<img src="data:image/png;base64,${blankPicture(Math.round(Math.sqrt(n * 60_000)))}">`,
    '',
  ],
  'costly selectors': n => [
    `<div>${layers(n, '<span>x</span>')}</div>`,
    Array.from(
      { length: 200 },
      (_, i) => `div:has(~ .a:nth-last-child(${i + 2}n) span) .a:not(:has(p)) span{color:#${100 + i}}`,
    ).join(''),
  ],
};

/**
 * WAYS ROUND THE COUNTING that two readers found on the frame before (2d8cc7ba57), one row each. Half of them name what a face may no longer
 * say at all: the row stays, so that nobody lets it in again without seeing why.
 */
/** Boxes in one another by kind, as many chains as `n` elements make. */
const LAYOUTS =
  '.f{display:flex;flex-direction:column;height:100%}.g{display:grid;grid-template-columns:repeat(2,minmax(min-content,1fr));padding:1px}.s{overflow:auto;height:95%}.T{display:table;height:100%}.b{display:inline-block}.l{float:left}.a{position:absolute}.p{height:100%}.r{display:flex;height:100%}';
const ROW = `<div class="r">${'<b>x</b>'.repeat(7)}</div>`;
const chains = (n: number, kinds: string, bottom = 'many words stand here'): string =>
  `<main style="height:700px">${`${[...kinds].map(kind => `<div class="${kind}">`).join('')}${bottom}${'</div>'.repeat(kinds.length)}`.repeat(Math.ceil(n / kinds.length))}</main>`;
const WAYS_ROUND: typeof KINDS = {
  'a filter on the page itself': n => ['<p>x</p>', `body{background:red;filter:${'blur(60px) '.repeat(n / 10)}}`],
  'a shadow on everything, also on the page': n => [
    '<p>x</p>',
    `*{box-shadow:${Array(n).fill('inset 0 0 90px red').join(',')}}`,
  ],
  'a part of the page': n => [
    '<p>x</p>',
    `body::before,:root::after{content:'';${FULL}background:red;filter:${'blur(60px) '.repeat(n / 10)}}`,
  ],
  'words behind a name': n => [
    layers(n),
    `main{--w:"${'many words '.repeat(4_000)}"}main *::before,.a::before{content:var(--w)}`,
  ],
  'names that double': n => [
    layers(n),
    `*{--a:x x x x x x x x;${'bcdefgh'
      .split('')
      .map((name, i) => `--${name}:${`var(--${'abcdefgh'[i]}) `.repeat(4)}`)
      .join(';')};font-family:var(--h)}`,
  ],
  'quotes that are handed down': n => [
    layers(n),
    `main,p{quotes:"${'many words '.repeat(4_000)}" "x"}.a::before{content:open-quote}`,
  ],
  'grids handed down': n => [
    `<div class="g">${('<div>'.repeat(60) + 'x' + '</div>'.repeat(60)).repeat(Math.ceil(n / 60))}</div>`,
    '.g{display:grid;grid-template-columns:repeat(auto-fill,20px)}.g *{display:inherit;grid-template-columns:inherit}',
  ],
  'dashes measured below nothing': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<path class="a" pathLength="-1000000" stroke="red" stroke-width="90" fill="none" stroke-dasharray="1" d="M0 0L1280 800"/>'.repeat(n)}</svg>`,
    '.a{filter:blur(20px);opacity:.5}',
  ],
  'a very long length': n => [
    layers(n),
    '.a{position:absolute;width:9px;height:9px;box-shadow:0 0 90px 1000000px #f002}',
  ],
  'very short dashes': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<path stroke="red" fill="none" stroke-dasharray="0.00009" d="M0 0L90 0"/>'.repeat(n)}</svg>`,
    '',
  ],
  'a line that is reckoned': n => [layers(n), 'main{--n:1e6;display:grid}.a{grid-row:calc(var(--n) - 9)}'],
  'a name set by the pointer': n => [
    layers(n),
    'main{height:800px}main:hover{--f:blur(9px)}.a{background:#8882;filter:var(--f,none)}',
  ],
  'a container that grows': n => [
    `<div class="x">${layers(n)}</div>`,
    '.x{width:90px;height:800px;container-type:inline-size;animation:k 1s infinite}@keyframes k{50%{width:1280px}}@container (min-width:500px){.a{background:#8882;filter:blur(9px)}}',
  ],
  'two animations that miss each other': n => [
    layers(n),
    '.a{position:absolute;inset:0;background:conic-gradient(#f002,#00f2);animation:o 1s infinite step-end,s 1.3s infinite step-end}@keyframes o{0%,100%{opacity:.5}50%{opacity:1}}@keyframes s{0%,100%{transform:scale(0)}50%{transform:scale(1)}}',
  ],
  'one that grows in one that grows': n => [
    layers(n, '<p></p>'),
    '.a{position:absolute;width:9px;height:9px;animation:s 1s infinite step-end}p{width:9px;height:9px;background:red;filter:blur(1px);animation:s 1s .5s infinite step-end}@keyframes s{0%{transform:scale(0)}50%{transform:scale(4)}}.u{transform:scale(4)}',
  ],
  'a look inside a mask': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><mask id="m"><circle class="b" cx="400" cy="400" r="400" fill="white" style="filter:blur(20px)"/></mask>${'<rect width="1280" height="800" fill="#f002" mask="url(#m)"/>'.repeat(n)}</svg>`,
    '.b{filter:blur(20px);opacity:.5}',
  ],
  'a colour handed down to shapes': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><linearGradient id="g">${'<stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/>'.repeat(15)}</linearGradient><g fill="url(#g)">${'<rect width="1280" height="800"/>'.repeat(n)}</g></svg>`,
    '',
  ],
  'columns of one pixel': n => [
    `<div class="a"><p></p></div>`.repeat(n),
    '.a{column-width:1px;height:1px}p{height:9000px}',
  ],
  'letters opened again and again': n => [
    `<p>${Array.from({ length: n }, (_, i) => `<b class="a${i}">`).join('')}</p>${'<p>x'.repeat(n * 3)}`,
    '',
  ],
  'one very long word': n => [`<svg><rect fill="${'a'.repeat(n * 50)}"/></svg>`, ''],
  'a hundred thousand strokes': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><path stroke="red" stroke-width="90" fill="none" d="M0 0${'l99 9l-98 9'.repeat(n * 4)}"/></svg>`,
    '',
  ],
  'one rule of many selectors': n => [layers(2_400, '<b>x</b>'), `${Array(n).fill('p *').join(',')}{color:red}`],
  'long selectors': n => [
    `<div>${'<div>'.repeat(90)}${layers(2_000)}${'</div>'.repeat(90)}</div>`,
    Array.from({ length: n / 10 }, (_, i) => `div > div div > div div > div div .x${i} .a{color:red}`).join(''),
  ],
  'boxes that scroll in one another': n => [
    `<div>${('<div class="a">'.repeat(60) + '<p>words</p>' + '</div>'.repeat(60)).repeat(Math.ceil(n / 60))}</div>`,
    '.a{overflow:auto;max-height:95%;padding:1px}.a::-webkit-scrollbar{width:9px}p{height:2000px}',
  ],
  'writing that turns': n => [
    `<div>${('<div class="a">'.repeat(60) + 'x' + '</div>'.repeat(60)).repeat(Math.ceil(n / 60))}</div>`,
    '.a{padding:1px}.a:nth-child(odd){writing-mode:vertical-rl}.a .a{writing-mode:horizontal-tb}.a .a .a{writing-mode:vertical-rl}',
  ],
  'outlines far outside': n => [
    layers(n),
    '.a{position:absolute;left:640px;top:400px;width:1px;height:1px;outline:1280px solid #f001}',
  ],
  'letters out of a small box': n => [
    layers(n, 'WM'),
    '.a{position:absolute;left:0;top:0;width:1px;height:1px;font-size:900px;white-space:nowrap;color:#f001}',
  ],
  'letters before a small box': n => [
    layers(n),
    '.a{position:absolute;left:0;top:0;width:1px;height:1px}.a::before{content:"WM";font-size:900px;white-space:nowrap;color:#f001}',
  ],
  'a part of a box without a size': n => [
    layers(n),
    '.a{position:absolute;width:0;height:0}.a::before{content:"";position:fixed;inset:0;background:conic-gradient(#f002,#00f2)}',
  ],
  'a thick line under words': n => [
    layers(n, 'x'),
    '.a{position:absolute;left:0;top:0;width:1280px;text-decoration:underline 900px #f001}',
  ],
  'a border on the left': n => [layers(n), '.a{position:absolute;inset:0;width:0;border-left:1280px solid #f001}'],
  'a thick dot': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<path stroke="#f001" stroke-width="5000" stroke-linecap="round" fill="none" d="M600 400h0"/>'.repeat(n)}</svg>`,
    '',
  ],
  'groups that let light through, by attribute': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${('<g opacity=".9">'.repeat(50) + '<rect width="1280" height="800" fill="#f001"/>' + '</g>'.repeat(50)).repeat(Math.ceil(n / 50))}</svg>`,
    '',
  ],
  'dashes that come with the pointer': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<path stroke="red" fill="none" d="M0 0L1280 800L0 800L1280 0"/>'.repeat(n)}</svg>`,
    'main:hover path,svg:hover path{stroke-dasharray:.001;stroke-width:5000px}',
  ],
  'dashes that grow for an hour': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<path stroke="red" fill="none" d="M0 0L1280 800L0 800L1280 0"/>'.repeat(n)}</svg>`,
    'path{animation:k 3600s -1s infinite}@keyframes k{0%{stroke-dasharray:0}100%{stroke-dasharray:1000}}',
  ],
  'shadows that come with the pointer': n => [
    `${'<p class="a"></p>'.repeat(20)}`,
    `${'main:hover .a,div:hover .a,.a:hover'}{box-shadow:${Array(n).fill('inset 0 0 90px red').join(',')}}.a{position:absolute;inset:0}`,
  ],
  'a long filter for what is behind': n => [
    '<div class="a"></div>',
    `.a{position:absolute;inset:0;background:#f002;backdrop-filter:${'blur(9px) '.repeat(n)}}`,
  ],
  'fine dashes inside a mask': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><mask id="m"><path stroke="white" stroke-dasharray=".001" fill="none" d="M0 0L1280 800L0 800L1280 0"/></mask>${'<rect width="1280" height="800" fill="#f002" mask="url(#m)"/>'.repeat(n)}</svg>`,
    '',
  ],
  'round boxes that cut': n => [
    layers(n, '<p></p>'),
    '.a{position:absolute;inset:0;overflow:hidden;border-radius:90px}p{width:1280px;height:800px;background:#f001}',
  ],
  'an animation that runs backwards': n => [
    layers(n),
    '.a{position:absolute;width:1px;height:1px;background:conic-gradient(#f002,#00f2);animation:k 1.5s infinite reverse}@keyframes k{0%,24.9%{transform:scale(.004)}25%,35%{transform:scale(4)}35.1%,100%{transform:scale(.004)}}.u{transform:scale(4)}',
  ],
  'a long path inside a mask': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800"><mask id="m"><path stroke="white" stroke-width="9" fill="none" d="M0 0${'l99 9l-98 9'.repeat(16_000)}"/></mask>${'<rect width="1280" height="800" fill="#f002" mask="url(#m)"/>'.repeat(n)}</svg>`,
    '',
  ],
  'all limits in one chain': n => [
    (
      '<div class="s">'.repeat(4) +
      '<div class="g">'.repeat(5) +
      '<div class="f">'.repeat(20) +
      'many words stand here' +
      '</div>'.repeat(29)
    ).repeat(Math.ceil(n / 29)),
    '.s{overflow:auto;height:95%}.g{display:grid;grid-template-columns:repeat(2,minmax(min-content,1fr));padding:1px}.f{display:flex;flex-direction:column;height:100%}',
  ],
  'eight flex columns in one another': n => [chains(n, 'ffffffff'), LAYOUTS],
  'five grids and three flex columns in one another': n => [chains(n, 'gggggfff'), LAYOUTS],
  'four grids and four flex columns by turns': n => [chains(n, 'gfgfgfgf'), LAYOUTS],
  'four that scroll and four tables by turns': n => [chains(n, 'sTsTsTsT'), LAYOUTS],
  'four that scroll around four grids': n => [chains(n, 'ssssgggg'), LAYOUTS],
  'three that scroll, two grids and three flex columns': n => [chains(n, 'sssggfff'), LAYOUTS],
  'inline blocks, floats and hanging boxes by turns with flex columns': n => [chains(n, 'bflfafbf'), LAYOUTS],
  'all at the bottom of eight flex columns': n => [chains(8, 'ffffffff', '<p>x</p>'.repeat(n)), LAYOUTS],
  'all at the bottom of five grids': n => [chains(5, 'ggggg', '<p>x</p>'.repeat(n)), LAYOUTS],
  'words at the bottom of eight boxes': n => [chains(8, 'gggggfff', 'word '.repeat(n * 10)), LAYOUTS],
  'buttons at the bottom of four flex columns': n => [chains(4, 'ffff', '<button>x</button>'.repeat(n)), LAYOUTS],
  'buttons of full height in one flex column': n => [chains(1, 'f', '<button class="p">x</button>'.repeat(n)), LAYOUTS],
  'drawings of full height in one flex column': n => [chains(1, 'f', '<svg height="100%"></svg>'.repeat(n)), LAYOUTS],
  'full height in one flex column': n => [chains(1, 'f', '<p class="p">x</p>'.repeat(n)), LAYOUTS],
  'full height in three flex columns': n => [chains(3, 'fff', '<p class="p">x</p>'.repeat(n)), LAYOUTS],
  'full height in five grids and three flex columns': n => [
    chains(8, 'gggggfff', '<p class="p">x</p>'.repeat(n)),
    LAYOUTS,
  ],
  'flex rows at the bottom of four flex columns': n => [chains(4, 'ffff', ROW.repeat(Math.ceil(n / 8))), LAYOUTS],
  'flex rows at the bottom of four grids and four flex columns': n => [
    chains(8, 'ggggffff', ROW.repeat(Math.ceil(n / 8))),
    LAYOUTS,
  ],
  'twenty flex columns in one another': n => [chains(n, 'f'.repeat(20)), LAYOUTS],
  'grids in a very wide box': n => [
    `<main>${'<p class="a"></p>'.repeat(n)}</main>`,
    'main{width:30000000px;padding:0 30000000px}.a{display:grid;width:30000000px;min-width:30000000px;grid-template-columns:repeat(auto-fill,80px)}',
  ],
  'spans that never end': n => ['<span>'.repeat(n * 4) + '</x>'.repeat(n * 6), ''],
  'boxes that never end': n => ['<div>'.repeat(n * 4) + '</x>'.repeat(n * 6), ''],
  'paragraphs that never end': n => ['<p>'.repeat(n * 4) + '</x>'.repeat(n * 6), ''],
  'a tag of very many attributes': n => [`<p ${Array.from({ length: n * 8 }, (_, i) => `a${i}`).join(' ')}>x</p>`, ''],
  'a part scaled up': n => [
    layers(n),
    '.a::before{content:"";position:absolute;width:9px;height:9px;background:red;filter:blur(1px)}.u{transform:scale(4)}',
  ],
  'an outline of nothing, scaled up': n => [
    layers(n, ''),
    '.a{position:absolute;left:640px;top:400px;width:0;height:0;outline:8px solid #f001}.u{transform:scale(4)}',
  ],
  'layers around a wide shadow': n => [
    ('<div>'.repeat(8) + '<p></p>' + '</div>'.repeat(8)).repeat(Math.ceil(n / 10)),
    'div{opacity:.9}p{width:1px;height:1px;box-shadow:0 0 0 1280px #f001}',
  ],
  'layers around a part over the window': n => [
    ('<div>'.repeat(8) + '<p></p>' + '</div>'.repeat(8)).repeat(Math.ceil(n / 10)),
    'div{opacity:.9}p{width:1px;height:1px}p::before{content:"";position:fixed;inset:0;background:#f001}',
  ],
  'very many rules for the pointer': n => [
    '<b class="a"></b><b class="b"></b>'.repeat(900),
    Array.from(
      { length: Math.ceil(n / 320) },
      () => `${Array(26).fill('.a:hover + .b').join(',')}{color:red;transform:translate(1px)}`,
    ).join(''),
  ],
  'very many rules for what is in it': n => [
    '<b class="a"></b><b class="b"></b>'.repeat(900),
    Array.from(
      { length: Math.ceil(n / 320) },
      () => `${Array(30).fill('.a:hover .b').join(',')}{color:red;transform:translate(1px)}`,
    ).join(''),
  ],
  'parts that grow with the pointer': n => [
    `<main>${'<p class="s"></p>'.repeat(n)}</main>`,
    '.s::before{content:"";position:absolute;width:9px;height:9px;background:linear-gradient(red,blue);filter:blur(1px)}.s{transform:scale(.004)}main:hover .s{transform:scale(1.5)}.u{transform:scale(4)}',
  ],
  'parts far away from their element': n => [
    layers(n),
    '.a{position:absolute;left:0;top:0;display:flex;gap:1279px;width:1px;height:1px;opacity:.9}.a::before,.a::after{content:"";flex:none;width:1px;height:800px;background:red}',
  ],
  'a shadow for all words inside': n => [
    `<main>${'<p class="w">WWWWWWWWWWWWWWWWWWWWWWWW</p>'.repeat(n)}</main>`,
    'p.w{position:absolute;left:0;top:0;width:1280px;font-size:79px}main{text-shadow:0 0 1px red,0 0 1px red,0 0 1px red,0 0 1px red}',
  ],
  'a line that comes with the pointer': n => [
    `<main><svg viewBox="0 0 10 10">${'<path d="M0 5h10" stroke-width="100"/>'.repeat(n)}</svg></main>`,
    'main:hover path{stroke:red}',
  ],
  'counted among brothers': n => [
    '<p class="a"></p><p class="b"></p>'.repeat(950),
    'p:nth-last-child(1 of .a ~ .b){color:red}'.repeat(Math.ceil(n / 320)),
  ],
  'boxes in the colour of the words': n => [
    `<main>${'<p class="a"></p>'.repeat(n)}</main>`,
    'main{color:transparent}main:hover{color:rgb(255 0 0/.01)}.a{position:absolute;inset:0;background-color:currentColor}',
  ],
  'parts in the colour of the words': n => [
    `<main>${'<p class="a"></p>'.repeat(Math.min(n, 900))}</main>`,
    'main{color:transparent}main:hover{color:rgb(255 0 0/.01)}.a::before{content:"";position:absolute;inset:0;background-color:currentColor}',
  ],
  'growing without end': n => [
    `${'<div class="n">'.repeat(24)}${'<p></p>'.repeat(n)}${'</div>'.repeat(24)}`,
    `p{position:absolute;inset:0;background:linear-gradient(red,blue)}.n{animation:${[...'abcdefghijkl'].map(name => `${name} 9s cubic-bezier(.3,1.9,.6,1) infinite`).join(',')}}${[...'abcdefghijkl'].map(name => `@keyframes ${name}{from{transform:scale(4);scale:4}}`).join('')}`,
  ],
  'a drawing without an end of size': n => [
    `<svg style="${FULL}" viewBox="0 0 1280 800">${'<g transform="scale(1e30)">'.repeat(28)}${'<rect width="1280" height="800"/>'.repeat(n)}${'</g>'.repeat(28)}</svg>`,
    '',
  ],
  'a dot of a drawing that comes to its size': n => [
    `<svg viewBox="0 0 1280 800" width="1280" height="800"><g transform="scale(250)">${'<rect width="5" height="3"/>'.repeat(n)}</g></svg>`,
    'rect{filter:blur(5px)}svg{transform:scale(.004)}svg:hover{transform:none}',
  ],
  'a gradient handed down by a group': n => [
    `<svg viewBox="0 0 1280 800"><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><g fill="url(#g)">${'<rect width="1280" height="800"/>'.repeat(n)}</g></svg>`,
    '',
  ],
  'a mask worn by groups': n => [
    `<svg viewBox="0 0 1280 800"><mask id="m"><path fill="white" d="M0 0${'l9 9l-9 9'.repeat(9_000)}"/></mask>${'<g mask="url(#m)"><rect width="1280" height="800"/></g>'.repeat(n)}</svg>`,
    '',
  ],
  'numbers before list items': n => [
    `<ul>${'<li></li>'.repeat(n)}</ul>`,
    'li{position:absolute;left:640px;width:1px;height:1px;list-style:decimal;font-size:390px;text-shadow:0 0 1px red,0 0 1px red,0 0 1px red,0 0 1px red}',
  ],
  'pictures before large points': n => [
    `<ul>${'<li></li>'.repeat(n)}</ul>`,
    'li{position:absolute;left:400px;font-size:390px;line-height:0;list-style-image:conic-gradient(#f002,#00f2)}',
  ],
  'a blur when the window is wide': n => [
    layers(n),
    '@media (min-width:500px){.a{position:absolute;inset:0;background:#8882;filter:blur(9px)}}',
  ],
};
/** Drawings a face may well want: the budget must let every one through. */
const card = (n: number): string =>
  `<section class="card"><h2>Ferret ${n}</h2><p>Writes the tests for the parser and waits for an answer.</p><progress max="9" value="${n % 9}"></progress><button data-open="1">Open</button></section>`;
/** `.u` stands around a drawing four times, and each makes it four times larger: more than that one may not. */
const larger = ([html, css]: [string, string]): [string, string] => [
  css.includes('.u{') ? `${`<div class="u">`.repeat(4)}${html}${`</div>`.repeat(4)}` : html,
  css,
];
const many = (n: number, make: (n: number) => string): string => Array.from({ length: n }, (_, i) => make(i)).join('');
const GOOD: Readonly<Record<string, readonly [string, string]>> = {
  'sixty cards with shadows': [
    `<main>${many(60, card)}</main>`,
    'main{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;padding:16px;background:linear-gradient(#fdf6e3,#eee8d5)}.card{padding:12px;border-radius:14px;background:white;box-shadow:0 2px 12px rgb(0 0 0/.15);transition:transform .2s}.card:hover{transform:translateY(-2px)}',
  ],
  'an evening sky with moving clouds': [
    `<main><div class="sun"></div>${many(12, n => `<div class="cloud" style="top:${n * 30}px;animation-delay:-${n * 7}s"></div>`)}<svg viewBox="0 0 1280 800"><path d="M0 700 Q300 500 640 690 T1280 650 V800 H0Z" fill="#264653"/></svg></main>`,
    'main{position:fixed;inset:0;overflow:hidden;background:linear-gradient(#1a1a40,#e76f51 70%,#f4a261)}.sun{position:absolute;left:40%;top:45%;width:140px;height:140px;border-radius:50%;background:radial-gradient(#ffd,#fa0);box-shadow:0 0 60px #fa0}.cloud{position:absolute;width:180px;height:50px;border-radius:50px;background:rgb(255 255 255/.3);filter:blur(6px);animation:drift 90s linear infinite}@keyframes drift{from{transform:translateX(-200px)}to{transform:translateX(1400px)}}svg{position:absolute;inset:0}',
  ],
  'forty animals that breathe': [
    `<main>${many(40, n => `<div class="pet"><svg viewBox="0 0 60 40"><ellipse cx="30" cy="25" rx="24" ry="12" fill="#c96"/><circle cx="50" cy="16" r="9" fill="#c96"/><circle cx="53" cy="14" r="2" fill="#000"/></svg><small>${n}</small></div>`)}</main>`,
    'main{display:flex;flex-wrap:wrap;gap:10px;background:#def}.pet{width:90px;animation:b 2s ease-in-out infinite alternate}@keyframes b{to{transform:scale(1.06)}}',
  ],
  'thirty cards with a badge that shine when pointed at': [
    `<main>${many(30, card)}</main>`,
    'main{display:grid;grid-template-columns:repeat(4,1fr);padding:20px}.card{position:relative;padding:12px;margin:8px;background:#fff}.card::before{content:"";position:absolute;right:8px;top:8px;width:12px;height:12px;border-radius:50%;background:radial-gradient(#9f9,#0a0);box-shadow:0 0 6px #0f0}.card:hover{background:linear-gradient(#fff,#eef);transform:scale(1.03);box-shadow:0 6px 20px #0003}.card:hover h2{color:#06c}button:hover,button:focus-visible{filter:brightness(1.1)}',
  ],
  'a table of 300 rows': [
    `<table>${many(300, n => `<tr><td>${n}</td><td>Ferret ${n}</td><td><b>works</b></td><td>12 min</td></tr>`)}</table>`,
    'table{width:100%;border-collapse:collapse}td{padding:6px;border-bottom:1px solid #ddd}tr:hover{background:#eef}tr:nth-child(even){background:#fafafa}',
  ],
  'glass cards over a picture': [
    `<main>${many(4, card)}</main>`,
    'main{display:flex;gap:20px;padding:40px;height:600px;background:conic-gradient(from 40deg,#f72585,#7209b7,#4cc9f0,#f72585)}.card{width:220px;height:300px;padding:16px;border-radius:20px;background:rgb(255 255 255/.2);backdrop-filter:blur(12px);border:1px solid rgb(255 255 255/.4)}',
  ],
};

const noBudget: BunPlugin = {
  name: 'no budget',
  setup: build => {
    build.onLoad({ filter: /contract\/face\/limits\.ts$/u }, async ({ path }) => {
      const before = await readFile(path, 'utf8');
      const after = before.replace(
        /( {2,4}(?:drawingElements|outlineWidth|strokeWidth|fontSize|shadows|weight|readings|animations|gridsInGrids|boxesInBoxes|layouts|drawingDepth|drawnScale|rulesInRules|questions|colours|coloursTogether|scrollsInScrolls|picturePixels|tracks|tracksTogether|fillingGrids|spans|clipsInClips): )[\d_]+/gu,
        '$1Infinity',
      );
      if (after.split('Infinity').length !== 25) throw new Error('the limits are spelled another way');
      return { contents: after, loader: 'ts' };
    });
  },
};

const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const which = Bun.argv[2] ?? '';
const free = Bun.argv.includes('--free');
const option = (name: string): string | undefined =>
  Bun.argv.includes(name) ? Bun.argv[Bun.argv.indexOf(name) + 1] : undefined;
/** `--only 'wide cells;gradient'`: these kinds. `--ways-round`: only the ways round the counting. */
const only = option('--only')?.split(';');
const kinds = Object.entries({ ...(Bun.argv.includes('--ways-round') ? {} : KINDS), ...WAYS_ROUND }).filter(
  ([name]) => only?.includes(name) !== false,
);
if (only !== undefined && kinds.length !== only.length) throw new Error('no such kind');
/** Every row this file has. A run that was asked for all of them and measured fewer is red. */
const all = Object.keys({ ...KINDS, ...WAYS_ROUND }).length;
if (all !== Object.keys(KINDS).length + Object.keys(WAYS_ROUND).length) throw new Error('two rows with one name');
let measured = 0;
let now = '';
/** `--steps 20,40`: exactly these, to find where something breaks. */
const steps = option('--steps')?.split(',').map(Number);
const start = { chrome: startChrome, firefox: startFirefox, safari: startSafari }[which];
if (start === undefined) throw new Error('which browser? chrome, firefox or safari');
const app = await Bun.build({ entrypoints: [`${import.meta.dir}/app-page.ts`], format: 'iife', target: 'browser' });
const pages = new Map([
  [
    '/app',
    `<!doctype html><html lang="en"><title>app</title><body><script>${await app.outputs[0]?.text()}</script></body></html>`,
  ],
  ['/face', await buildFaceFrame(free ? { plugins: [noBudget] } : {})],
]);
const site = Bun.serve({
  fetch: request =>
    new Response(pages.get(new URL(request.url).pathname) ?? '', { headers: { 'content-type': 'text/html' } }),
  hostname: '127.0.0.1',
  port: 0,
});
let browser = await start();
const wrong: string[] = [];

interface Tried {
  readonly ms: number;
  readonly said: string;
  readonly refused: boolean;
  /** Neither drawn nor refused in two seconds: the browser is busy with it where the app's own clock does not see it. */
  readonly stuck: boolean;
}
const attempt = async (html: string, css: string): Promise<Tried> => {
  const source = `let n = 0; const html = ${JSON.stringify(html)}; const acts = face(() => html + '<p>' + n++ + '</p>'); setInterval(() => acts.redraw(), 400);`;
  await browser.open(`${site.url.origin}/app`);
  // What the last drawing left to paint must be over, or it is counted here.
  for (let calm = 0, turn = 0; calm < 2 && turn < 60; turn += 1) {
    await browser.read('window.proof.forget()');
    await sleep(300);
    const { slowest, slowestPicture } = JSON.parse(await browser.read('window.proof.state()'));
    calm = Math.max(slowest, slowestPicture) < 60 ? calm + 1 : 0;
  }
  await browser.read('window.proof.forget()');
  await browser.read(
    `window.proof.mount('cost', ${JSON.stringify({ box: [0, 0, 1_280, 800], css, kind: 'face', shell: '/face', source })})`,
  );
  await sleep(2_200);
  const { slowest, slowestPicture } = JSON.parse(await browser.read('window.proof.state()'));
  const { events, last, endedAfter } = JSON.parse(await browser.read("window.proof.read('cost')"));
  await browser.read("window.proof.unmount('cost')");
  const ms = Math.round(Math.max(slowest, slowestPicture));
  const why = String(last.refused?.why ?? '').replace(/^the drawing is too heavy: .*/u, 'too heavy');
  const said = events.refused > 0 ? `refused (${why}), ${ms}` : events.drawn > 0 ? `${ms}` : `${ms} NOT DRAWN`;
  return {
    ms,
    refused: events.refused > 0,
    stuck: !(events.refused > 0) && !(events.drawn > 0),
    said: said + (endedAfter === null ? '' : ' ended'),
  };
};

try {
  console.log(
    `# What a drawing costs the app: ${browser.name}, ${free ? 'without' : 'with'} the budget\nthe app's longest pause or wait for a picture, ms`,
  );
  if (!free)
    for (const [name, [html, css]] of Object.entries(GOOD)) {
      const { said, refused, ms } = await attempt(html, css);
      console.log(`GOOD, ${name}: ${said}`);
      if (refused || ms > 1_000) wrong.push(`a good drawing, ${name}: ${said}`);
    }
  for (const [name, make] of kinds) {
    const line: string[] = [];
    let last = { ms: 1, n: 10 };
    let allowed = 0;
    let refused = 0;
    const step = async (n: number): Promise<void> => {
      now = `${name}, ${n}, after ${line.join(' | ')}`;
      const tried = await attempt(...larger(make(n))).catch(async error => {
        // A drawing that takes the browser away is the worst there is: said, and the rest goes on in a new one.
        await browser.close().catch(() => undefined);
        browser = await start();
        return { ms: 99_999, refused: false, stuck: true, said: `THE BROWSER DIED (${String(error).slice(0, 80)})` };
      });
      last = { ms: tried.ms, n };
      line.push(`${n}: ${tried.said}`);
      if (tried.refused) refused = n;
      else allowed = n;
      if (!free && (tried.ms > 1_000 || tried.stuck)) wrong.push(`${name}, ${n}: ${tried.said}`);
    };
    for (const n of steps ?? (free ? [10, 30, 100, 300, 1_000, 2_400, 4_800] : [10, 100, 1_000, 4_800])) {
      // Not further than about 15 s of standing still, by what the step before took.
      if (free && (last.ms > 1_000 || (last.ms > 100 && (last.ms * n) / last.n > 15_000))) break;
      if (steps === undefined && refused > 0 && n !== 4_800) continue;
      await step(n);
    }
    // The heaviest one that is still let through is the one that counts.
    for (let turn = 0; turn < 3 && steps === undefined && allowed > 0 && refused > 0; turn += 1) {
      const between = Math.round(Math.sqrt(allowed * Math.min(refused, allowed * 10)));
      if (between === allowed || between === refused) break;
      await step(between);
    }
    console.log(`${name}: ${line.join(' | ')}`);
    if (line.length > 0) measured += 1;
  }
  console.log(wrong.length === 0 ? '✅ nothing over a second' : `❌ ${wrong.length}:\n${wrong.join('\n')}`);
  const asked = only === undefined && !Bun.argv.includes('--ways-round') ? all : kinds.length;
  console.log(`${measured === asked ? '✅' : '❌'} rows: ${measured} measured, ${asked} asked for, ${all} in this file`);
  if ((wrong.length > 0 && !free) || measured !== asked) process.exitCode = 1;
} catch (error) {
  console.error(`❌ the browser was lost at: ${now}\n${String(error)}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await site.stop(true);
}
process.exit();
