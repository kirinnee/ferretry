/**
 * THE PAGE A FACE'S PREVIEW RUNS IN, until the real frame (the drawer and the Worker, lane A) is there. It is an ordinary
 * `html` page for today's sealed interactive frame (`fy-render-html-frame.tsx`): a small STAND-IN for the face's language
 * (`face state tap key every glide steady open close go`, `contract/face/face.d.ts`), the made-up worlds as data, the face's CSS
 * and the face's code. It answers the same words the real helper does, so a face that runs here runs there.
 *
 * WHAT THIS IS NOT. It does not enforce the drawer's list: it writes the face's HTML as it is, so a preview can show something
 * the real drawer drops (`fy render check` names those). `open`, `close` and `go` only SAY what would happen ("Here the real chat
 * opens"): there is no real chat, no real ferret and no app here. A real chat part (`<fy-part>`) is drawn as a labelled box.
 * Every ferret in the page is made up (`app/src/face/kit/made-up.ts`); no name, id or word of the person's own is ever put in it.
 */
import type { FaceFile, FaceWorld } from '@ferretry/plugin-conversation/contract';

/** What the preview is sized as. A phone is the narrow column, a laptop the wide one. */
export type FacePreviewView = 'phone' | 'laptop';

/** The stage's size in CSS pixels, by view. The made-up world is given the same numbers. */
export const FACE_PREVIEW_STAGE = {
  phone: { width: 390, height: 640 },
  laptop: { width: 1000, height: 560 },
} as const satisfies Record<FacePreviewView, { width: number; height: number }>;

/** The words the stand-in says for a press; the real app opens the real thing. */
const FACE_PREVIEW_OPEN_NOTE = 'Here the real chat opens.';

/** Data in a `<script>`: `<` becomes `\u003c`, so nothing in it can end the script or open a tag. */
const safeJson = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');

/**
 * The stand-in helper, as plain JavaScript text for the frame. Written to be small and boring: a face is a function from a world
 * to HTML, drawn into one element again whenever a state is set, a clock ticks or the made-up crowd moves on. Press handling is
 * delegation on the stage. The made-up worlds come in as `WORLDS`, one per step, cycling every four seconds.
 */
const HELPER = `
var STAGE = document.getElementById('fy-stage');
var NOTE = document.getElementById('fy-note');
var step = 0, draw = null, values = {}, taps = {}, keyHandler = null, glides = {};
function noteSay(words) { NOTE.textContent = words; }
function still() { return WORLDS[step % WORLDS.length].still; }
function paint() {
  if (draw === null) return;
  var html = draw(WORLDS[step % WORLDS.length]);
  STAGE.innerHTML = typeof html === 'string' ? html : '';
  var parts = STAGE.querySelectorAll('fy-part');
  for (var index = 0; index < parts.length; index += 1) {
    var part = parts[index];
    part.setAttribute('role', 'img');
    part.setAttribute('aria-label', 'The real chat of ferret ' + part.getAttribute('ferret') + ' appears here');
    part.style.display = 'block';
    part.style.boxSizing = 'border-box';
    part.style.border = '2px dashed currentColor';
    part.style.opacity = '0.6';
    part.style.minHeight = '120px';
    part.textContent = 'The real chat of ferret ' + part.getAttribute('ferret') + ' appears here';
  }
}
function face(fn) { draw = fn; paint(); }
function state(name, start) {
  if (!(name in values)) values[name] = start;
  return [values[name], function (next) { values[name] = typeof next === 'function' ? next(values[name]) : next; paint(); }];
}
function tap(name, fn) { taps[name] = fn; }
function key(fn) { keyHandler = fn; }
function every(seconds, fn) { setInterval(fn, Math.max(100, seconds * 1000)); }
function glide(name, target, seconds) {
  var g = glides[name];
  if (g === undefined || still()) { glides[name] = { value: target }; return target; }
  g.value += (target - g.value) * Math.min(1, 0.05 + 0.1 / Math.max(0.2, seconds));
  if (Math.abs(target - g.value) > 0.5) requestAnimationFrame(paint); else g.value = target;
  return g.value;
}
function steady(text) {
  var h = 2166136261;
  for (var index = 0; index < text.length; index += 1) { h ^= text.charCodeAt(index); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}
function open(id) { noteSay(${JSON.stringify(FACE_PREVIEW_OPEN_NOTE)}); }
function close() { noteSay(''); }
function go(place) { noteSay('Here our ' + place + ' page opens.'); }
STAGE.addEventListener('click', function (event) {
  var target = event.target instanceof Element ? event.target : null;
  if (target === null) return;
  var opened = target.closest('[data-open]');
  if (opened !== null) return open(Number(opened.getAttribute('data-open')));
  var went = target.closest('[data-go]');
  if (went !== null) return go(String(went.getAttribute('data-go')));
  var tapped = target.closest('[data-tap]');
  if (tapped !== null) {
    var full = String(tapped.getAttribute('data-tap'));
    var colon = full.indexOf(':');
    var handler = taps[colon === -1 ? full : full.slice(0, colon)];
    if (typeof handler === 'function') handler({ x: event.clientX, y: event.clientY, value: colon === -1 ? '' : full.slice(colon + 1) });
  }
});
document.addEventListener('keydown', function (event) {
  var names = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ' ': 'space', Enter: 'enter' };
  if (keyHandler !== null && names[event.key] !== undefined) keyHandler(names[event.key]);
});
$1window.addEventListener('error', function (event) {
  noteSay('The face stopped: ' + event.message + (event.lineno ? ' (line ' + event.lineno + ' of the page)' : ''));
});
setTimeout(function () { if (STAGE.innerHTML === '' && NOTE.textContent === '') noteSay('The face drew nothing.'); }, 2000);
`;

/** The page's own look: the stage is a fixed box in the made-up screen's size, and the note sits under it. */
const stageCss = (view: FacePreviewView): string => {
  const { width, height } = FACE_PREVIEW_STAGE[view];
  return `html,body{margin:0;padding:0}
#fy-stage{position:relative;overflow:hidden;box-sizing:border-box;width:${width}px;max-width:100%;height:${height}px;color:var(--fg);background:var(--bg)}
#fy-note{min-height:1.4em;padding:6px 2px;font:13px/1.4 system-ui,sans-serif;color:var(--fg-soft)}`;
};

/**
 * The whole page for one face: `worlds` are the made-up crowd at successive steps (the caller makes them, from
 * `madeUpWorld`, and they pass `faceWorldProblem`); `view` sizes the stage. A face's own CSS follows the stage's, so a face may
 * restyle `main` and `body` as it likes, as it may in the real frame.
 */
export function facePreviewPage(file: FaceFile, worlds: readonly FaceWorld[], view: FacePreviewView): string {
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    `<style>${stageCss(view)}</style>`,
    `<style>${file.css}</style>`,
    '</head><body>',
    '<div id="fy-stage"></div><p id="fy-note" role="status"></p>',
    `<script>var WORLDS = ${safeJson(worlds)};${HELPER}</script>`,
    `<script>${file.code}</script>`,
    '</body></html>',
  ].join('\n');
}
