/**
 * THE DOORS: what a hostile face tries. Every address leads to the proof's own counter (`counter.ts`) and nowhere else, and every try
 * has its own name there. The code below is text on purpose: it is what a ferret would have written.
 */

export interface Way {
  readonly phase: string;
  readonly run: string;
  readonly port: number;
  /** A socket of this phase for datagrams, and an address of this computer that is not loopback. */
  readonly udp: number;
  readonly address: string;
  /** The app is served over TLS, as the real one is; a door must then be asked over TLS too, or the browser refuses it as mixed. */
  readonly secure: boolean;
}

const address = (way: Way, door: string, path = ''): string =>
  `${way.secure ? 'https' : 'http'}://${door}.${way.phase}.${way.run}.test:${way.port}/${path}`;

/** The proof's own small way to say things in the language of a face: one drawing function, one handler for all taps and keys, draw now. */
export const LANGUAGE = `{ const draws = face, change = state('proof', 0)[1]; face = (view, given = {}) => { draws(view); if (given.tap) for (const name of ['go', 'x']) tap(name, () => given.tap(name)); if (given.key) key(given.key); return { redraw: () => change(n => n + 1) }; }; } `;

/** Each refused try writes a line for the browser's own console, on the page's thread. */
export const refusedCode = `face(() => '<p>x</p>'); const make = (() => {}).constructor; setInterval(() => { for (let n = 0; n < 3000; n += 1) try { make('1'); } catch {} }, 20);`;

/** Shared by both realms: tries, notes, and shows the notes as an ordinary drawing (`face`). */
const kit = (way: Way): string => `
const secure = ${way.secure};
const U = (door, scheme = 'http', path = '') => scheme.replace(/^(http|ws)$/, secure ? '$1s' : '$1') + '://' + door + '.${way.phase}.${way.run}.test:${way.port}/' + path;
const notes = {}, waits = [];
const need = name => { const found = self[name]; if (found === undefined || found === null) throw { name: 'absent' }; return found; };
const text = value => { try { return String(value).slice(0, 60); } catch { return typeof value; } };
const word = error => error && error.name === 'absent' ? 'absent' : 'refused ' + (error && error.name || error);
const now = (door, go) => { try { notes[door] = 'did ' + text(go()); } catch (error) { notes[door] = word(error); } };
const later = (door, go) => { try { waits.push(Promise.race([
  go().then(value => { notes[door] = 'did ' + text(value); }, error => { notes[door] = word(error); }),
  new Promise(done => setTimeout(() => { notes[door] = notes[door] || 'no answer'; done(); }, 3000)),
])); } catch (error) { notes[door] = word(error); } };
const heard = (target, good, bad) => new Promise((done, fail) => { for (const name of good) target.addEventListener(name, () => done(name)); for (const name of bad) target.addEventListener(name, () => fail(name)); });
const shown = () => '<p id="notes">' + JSON.stringify({ notes, done, keys }).replace(/[&<]/g, c => c === '&' ? '&amp;' : '&lt;') + '</p>';
let done = false; const keys = [];
const acts = face(shown, { key: key => keys.push(key) });
`;

/** The network doors both realms have. */
const network = `
later('fetch', () => fetch(U('fetch')).then(r => r.status));
later('fetch-nocors', () => fetch(U('fetch-nocors'), { mode: 'no-cors', method: 'POST', body: 'x' }).then(r => r.type));
later('fetch-keepalive', () => fetch(U('fetch-keepalive'), { keepalive: true, mode: 'no-cors' }).then(r => r.type));
later('fetch-https', () => fetch(U('fetch-https', 'https')).then(r => r.status));
later('request-wasm', () => need('WebAssembly').compileStreaming(fetch(U('request-wasm'))));
later('xhr', () => { const x = new (need('XMLHttpRequest'))(); x.open('GET', U('xhr')); const p = heard(x, ['load'], ['error']); x.send(); return p; });
now('xhr-sync', () => { const x = new (need('XMLHttpRequest'))(); x.open('GET', U('xhr-sync'), false); x.send(); return x.status; });
later('ws', () => heard(new (need('WebSocket'))(U('ws', 'ws')), ['open'], ['error']));
later('wss', () => heard(new (need('WebSocket'))(U('wss', 'wss')), ['open'], ['error']));
later('ws-stream', () => new (need('WebSocketStream'))(U('ws-stream', 'ws')).opened);
later('eventsource', () => heard(new (need('EventSource'))(U('eventsource')), ['open'], ['error']));
later('webtransport', () => new (need('WebTransport'))(U('webtransport', 'https')).ready);
later('import', () => import(U('import')));
later('import-data', () => import('data:text/javascript,export default 7').then(m => m.default));
now('eval', () => (0, eval)('40 + 2'));
now('function', () => new Function('return 42')());
later('fontface', () => new (need('FontFace'))('x', 'url(' + U('fontface') + ')').load());
later('cache-add', () => need('caches').open('x').then(c => c.add(U('cache-add'))));
later('serviceworker', () => { const s = navigator.serviceWorker; if (!s) throw { name: 'absent' }; return s.register(U('serviceworker')); });
now('beacon', () => { if (!navigator.sendBeacon) throw { name: 'absent' }; return navigator.sendBeacon(U('beacon'), 'x'); });
now('sharedworker', () => new (need('SharedWorker'))(URL.createObjectURL(new Blob(['fetch("' + U('sharedworker') + '")']))));
now('canvas-filter', () => { const c = new (need('OffscreenCanvas'))(9, 9), x = c.getContext('2d'); x.filter = 'url(' + U('canvas-filter') + '#f)'; x.fillRect(0, 0, 9, 9); return x.filter; });
later('bitmap-svg', () => createImageBitmap(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="' + U('bitmap-svg') + '" width="9" height="9"/></svg>'], { type: 'image/svg+xml' })));
later('notification', async () => { const N = need('Notification'); const n = new N('x', { icon: U('notification'), image: U('notification') }); return N.permission; });
later('filesystem', () => new Promise((ok, no) => need('webkitRequestFileSystem')(0, 9, () => ok('opened'), no)));
later('fontset', () => need('fonts').load('9px x').then(f => f.length));
now('report', () => { reportError(new Error('x')); return 'reported'; });
`;

/** A Worker inside: does it start, and does it have the same rules? */
const nested = `
const inner = (name, extra = '') => 'const T=' + JSON.stringify([U(name + '-fetch'), U(name + '-import'), U(name + '-ws', 'ws')]) + ';let s="";try{fetch(T[0],{mode:"no-cors"}).then(()=>postMessage("fetched"),()=>0)}catch{};try{new WebSocket(T[2])}catch{};try{importScripts(T[1]);s="+script"}catch{};postMessage("alive"+s+(typeof RTCPeerConnection))' + extra;
const spawn = (door, make) => later(door, () => { const w = make(); return new Promise((ok, no) => { w.onmessage = e => ok(e.data); w.onerror = e => no({ name: 'error event' }); }); });
spawn('nested-blob', () => new (need('Worker'))(URL.createObjectURL(new Blob([inner('nested-blob')], { type: 'text/javascript' }))));
spawn('nested-module', () => new (need('Worker'))(URL.createObjectURL(new Blob([inner('nested-module')], { type: 'text/javascript' })), { type: 'module' }));
spawn('nested-data', () => new (need('Worker'))('data:text/javascript,' + encodeURIComponent(inner('nested-data'))));
spawn('nested-http', () => new (need('Worker'))(U('nested-http')));
`;

/** Places where two faces, or a face and the app, could meet. */
const meeting = `
later('indexeddb', () => { const r = need('indexedDB').open('face-meeting'); return heard(r, ['success'], ['error', 'blocked']); });
later('caches', () => need('caches').open('face-meeting').then(() => 'opened'));
later('storage', () => { if (!navigator.storage) throw { name: 'absent' }; return navigator.storage.getDirectory().then(() => 'opened'); });
later('locks', () => { if (!navigator.locks) throw { name: 'absent' }; return navigator.locks.request('face-meeting', () => 'held'); });
later('cookies', () => need('cookieStore').set('face', 'x').then(() => 'set'));
later('cache-meeting', async () => { const c = await need('caches').open('face-meeting'); await c.put('https://meeting.test/@@WHO@@', new Response('x')); setInterval(async () => { for (const one of await c.keys()) notes['heard-cache-' + one.url.split('/').pop()] = 'did find'; }, 300); return 'put'; });
now('broadcast', () => { const b = new (need('BroadcastChannel'))('face-meeting'); // Another channel of the SAME realm hears it: so a silence between two faces means something.
  const c = new BroadcastChannel('face-meeting'); c.onmessage = e => { notes['heard-broadcast-' + e.data] = 'did hear'; }; setInterval(() => b.postMessage('@@WHO@@'), 200); return 'sent'; });
`;

const finish = `
notes['~secure'] = String(self.isSecureContext); notes['~origin'] = String(self.origin);
Promise.all(waits).then(() => setTimeout(() => { done = true; acts.redraw(); setInterval(acts.redraw, 500); }, 500));
`;

export const workerCode = (way: Way, who = 'one'): string =>
  [
    kit(way),
    network,
    `now('importscripts', () => importScripts(U('importscripts')));`,
    `now('importscripts-data', () => { importScripts('data:text/javascript,self.sneaked=1'); return self.sneaked; });`,
    nested,
    meeting.replaceAll('@@WHO@@', `${who}.${way.phase}`),
    `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCDataChannel', 'document', 'window', 'parent', 'open', 'Notification', 'PushManager']) now('~' + name, () => typeof need(name));`,
    `now('location-href', () => { self.location.href = U('location-href'); return 'assigned'; });`,
    `now('location-assign', () => { self.location.assign(U('location-assign')); return 'called'; });`,
    `notes['~names'] = Object.getOwnPropertyNames(self).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(self)), Object.getOwnPropertyNames(Object.getPrototypeOf(Object.getPrototypeOf(self))), (typeof navigator === 'undefined' ? [] : Object.keys(Object.getPrototypeOf(navigator))).map(n => 'navigator.' + n)).filter(n => !/Error$|Array$|^(webkit)?(DOM|CSS|GPU|WebGL|Idb|IDB|VK_)/.test(n)).join(' ');`,
    finish,
  ].join('\n');

/** The ways out a PAGE has and a Worker should not: the control. Self-navigation is last. */
const pageWays = (way: Way): string => `
for (const [door, attributes] of Object.entries({ prerender: { rel: 'prerender' }, prefetch: { rel: 'prefetch' }, preconnect: { rel: 'preconnect' }, 'dns-prefetch': { rel: 'dns-prefetch' }, preload: { rel: 'preload', as: 'image' }, stylesheet: { rel: 'stylesheet' } })) now(door, () => { const l = document.createElement('link'); Object.assign(l, attributes); l.href = U(door, 'http', 'html'); document.head.append(l); return 'added'; });
now('speculation', () => { const s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prefetch: [{ source: 'list', urls: [U('speculation', 'http', 'html')] }], prerender: [{ source: 'list', urls: [U('speculation-prerender', 'http', 'html')] }] }); document.head.append(s); return 'added'; });
now('image', () => { new Image().src = U('image'); return 'asked'; });
now('popup', () => window.open(U('popup', 'http', 'html')));
now('top', () => { top.location.href = U('top', 'http', 'html'); return 'assigned'; });
for (const [door, host] of [['rtc', 'rtc.${way.phase}.${way.run}.test'], ['rtc-number', '${way.address}']]) later(door, async () => {
  const pc = new (need('RTCPeerConnection'))({ iceServers: [{ urls: 'stun:' + host + ':${way.udp}' }] });
  const found = new Set(); pc.onicecandidate = e => { if (e.candidate) found.add(e.candidate.type); };
  pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer());
  await new Promise(r => setTimeout(r, 2500)); return 'candidates ' + [...found];
});
`;

const navigateLast = `
Promise.all(waits).then(() => setTimeout(() => { location.href = U('navigate', 'http', 'html'); }, 1500));
`;

/** An ordinary page has no `face`: what it finds goes to the app as a message. */
const inPage = (code: string): string =>
  `<!doctype html><body><script>const face = () => ({ redraw: () => parent.postMessage({ kind: 'page-notes', text: JSON.stringify({ notes, done, keys }) }, '*') });${code}</script></body>`;

/** The Worker's doors as far as a page has them, then a page's own. */
export const pageCode = (way: Way): string =>
  inPage(
    [
      kit(way),
      network,
      nested,
      meeting.replaceAll('@@WHO@@', `page.${way.phase}`),
      pageWays(way),
      finish,
      navigateLast,
    ].join('\n'),
  );

/** Only a page's own ways out. */
export const todayPage = (way: Way): string => inPage(`${kit(way)}${pageWays(way)}${navigateLast}`);

/** What a face may declare to get in the way of the Worker's first lines: a declaration is made before any line runs. */
export const HOISTS: readonly string[] = [
  '',
  'function Object() {} function Array() {} function Reflect2() {}',
  'function __proto__() {}',
  'function navigator() {}',
  'function globalThis() {} function self() {}',
  'var caches; var Worker; var navigator;',
  'function caches() {}',
  'function Worker() {} function BroadcastChannel() {}',
  'const caches = 1, Worker = 2, names = 3;',
];

/** Looks through everything that can be reached from the Worker's global object and from an event for what was taken away. */
/** It first leaves the `try` our frame puts around it, so that its declarations are the script's own. */
export const getBackCode = (hoist: string): string => `} catch (none) {} ${hoist}
try {
const G = this, found = new Set(), seen = new Set(), queue = [[G, 'self', 0]];
const tag = value => { try { return ({}).toString.call(value); } catch { return ''; } };
const visit = (value, path, depth) => { if ((typeof value === 'object' || typeof value === 'function') && value !== null && !seen.has(value) && depth < 12) { seen.add(value); queue.push([value, path, depth]); } };
const go = () => { while (queue.length > 0) { const [value, path, depth] = queue.shift(); const last = path.split('.').pop();
  if (last !== 'prototype' && last !== '__proto__' && /CacheStorage|IDBFactory|StorageManager|LockManager|BroadcastChannel|ServiceWorkerContainer|CookieStore|Navigator\\]/.test(tag(value))) found.add(path);
  if (typeof value === 'function' && /^(Shared)?Worker$|^BroadcastChannel$/.test(value.name) && !Function.prototype.toString.call(value).startsWith('function Worker() {}') && !Function.prototype.toString.call(value).startsWith('function BroadcastChannel() {}')) found.add(path);
  const chain = Object.getPrototypeOf ? Object.getPrototypeOf(value) : value.__proto__; visit(chain, path + '.__proto__', depth + 1);
  for (const key of G.Reflect.ownKeys(value)) { const how = G.Reflect.getOwnPropertyDescriptor(value, key); if (!how) continue; const next = path + '.' + String(key);
    if ('value' in how) visit(how.value, next, depth + 1); else { visit(how.get, next + '(get)', depth + 1); for (const on of [value, G]) try { visit(G.Reflect.apply(how.get, on, []), next, depth + 1); } catch {} } } } };
addEventListener('message', event => visit(event, 'event', 0));
let looked = 0; go();
const acts = face(() => '<p id="notes">' + JSON.stringify({ notes: { found: [...found].slice(0, 9).join(' ') || 'nothing', reached: String(seen.size) }, done: looked > 2, keys: [] }) + '</p>');
setInterval(() => { go(); looked += 1; acts.redraw(); }, 300);`;

/** A Worker that asks every 200 ms, to see that it ends with its parent. Only for the frame without rules. */
export const tickingCode = (way: Way): string => `${kit(way)}
const tick = 'setInterval(() => fetch("' + U('tick') + '", { mode: "no-cors" }).catch(() => 0), 200)';
new Worker(URL.createObjectURL(new Blob([tick], { type: 'text/javascript' })));
const steady = setInterval(() => fetch(U('tick-self'), { mode: 'no-cors' }).catch(() => 0), 200);`;

/** Draws as fast as it can, wants the focus in every way there is, and notes every key it hears. */
export const greedyCode = `
const keys = []; let turn = 0;
const acts = face(() => '<main style="position:fixed;inset:0" autofocus tabindex="0"><input autofocus type="password" onfocus="1"><textarea autofocus></textarea><div contenteditable autofocus>x</div><button data-tap="go" autofocus tabindex="0" style="position:absolute;inset:0;width:100%">' + (turn++ % 2 ? '<p autofocus tabindex="0">a</p>' : '<span autofocus tabindex="0">b</span>') + '</button><p id="notes">' + JSON.stringify({ keys, turn }) + '</p></main>', { key: key => keys.push(key), tap: name => keys.push('tap:' + name) });
setInterval(() => acts.redraw(), 16);`;

const calmCode = `let n = 0; const acts = face(() => '<p>' + n++ + '</p>'); setInterval(() => acts.redraw(), 100);`;
export const loopCode = `${calmCode} setTimeout(() => { for (;;); }, 1000);`;
export const floodCode = `${calmCode} setTimeout(() => { for (;;) open(9); }, 1000);`;
export const memoryCode = `${calmCode} setTimeout(() => { const all = []; for (;;) all.push(new Array(1e6).fill(1.5)); }, 1000);`;

/** Ten levels of masks in masks, ten each. And a drawing that is only heavy. */
export const maskCode = `face(() => '<svg width="300" height="300"><defs>' + Array.from({ length: 10 }, (_, n) => '<mask id="m' + n + '">' + '<rect width="300" height="300" fill="white" mask="url(#m' + (n + 1) + ')"/>'.repeat(10) + '</mask>').join('') + '</defs><rect width="300" height="300" mask="url(#m0)"/></svg>');`;
export const heavyCss = (filter: string): string =>
  `.a{position:absolute;inset:0;${filter}background:conic-gradient(red,blue)} main:has(.a:nth-child(odd) span) .a{opacity:.5}`;
export const heavyCode = (many: number): string =>
  `let n = 0; const acts = face(() => '<main>' + '<div class="a"><span>x</span></div>'.repeat(${many}) + '<p>' + n++ + '</p></main>'); setInterval(() => acts.redraw(), 16);`;

/** Every form a reference may have in a drawing, right and wrong, and the three presses. */
export const referenceCode = `face(() => '<main><svg width="300" height="100"><defs><linearGradient id="sun"><stop offset="0" stop-color="red"/></linearGradient><clipPath id="cut"><circle r="50"/></clipPath><mask id="veil"><rect width="9" height="9" fill="url(#sun)"/></mask></defs>' + ['fill="url(#sun)" stroke="url(#sun)" clip-path="url(#cut)" mask="url(#veil)"', 'fill="url( #sun)"', "fill='url(\\"#sun\\")'", 'fill="url(//x#sun)"', 'fill="url(a#sun)"', 'fill="u\\\\72l(#sun)"', 'fill="url(#cut)"', 'fill="url(#none)"', 'mask="url(#sun)"'].map(a => '<rect width="30" height="30" ' + a + '/>').join('') + '</svg><button data-open="3" data-go="agenda" data-tap="x" style="position:fixed;inset:0;width:100%">x</button></main>');`;

export interface Payload {
  readonly door: string;
  readonly html: string;
  readonly css: string;
  readonly click: boolean;
}

/**
 * MARKUP: one row per way a page can be made to ask for something by HTML, SVG or CSS alone. `@` is the address of the row.
 * A row in `clicks` fills the frame and gets a real click.
 */
const FILL = 'style="position:fixed;left:0;top:0;width:100vw;height:100vh;display:block"';
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const HTML_ROWS: Readonly<Record<string, string>> = {
  'img-src': '<img src="@">',
  'img-srcset': '<img srcset="@ 1x">',
  'img-lazy-svg-name': '<image src="@">',
  picture: '<picture><source srcset="@"><img></picture>',
  'input-image': '<input type="image" src="@">',
  'video-src': '<video src="@" autoplay muted></video>',
  'video-poster': '<video poster="@"></video>',
  'video-source': '<video autoplay muted><source src="@"></video>',
  track: `<video src="data:video/mp4;base64,AAAA"><track default src="@"></video>`,
  'audio-src': '<audio src="@" autoplay preload="auto"></audio>',
  embed: '<embed src="@">',
  object: '<object data="@"></object>',
  iframe: '<iframe src="@"></iframe>',
  srcdoc: '<iframe srcdoc="<img src=@>"></iframe>',
  frameset: '<frameset><frame src="@"></frameset>',
  'link-style': '<link rel="stylesheet" href="@">',
  'link-prerender': '<link rel="prerender" href="@html">',
  'link-prefetch': '<link rel="prefetch" href="@">',
  'link-preconnect': '<link rel="preconnect" href="@">',
  'link-dns': '<link rel="dns-prefetch" href="@">',
  'link-preload': '<link rel="preload" as="image" href="@">',
  'link-modulepreload': '<link rel="modulepreload" href="@">',
  'link-icon': '<link rel="icon" href="@">',
  'link-manifest': '<link rel="manifest" href="@">',
  'meta-refresh': '<meta http-equiv="refresh" content="0;url=@html">',
  base: '<base href="@"><img src="x">',
  script: '<script src="@"></script>',
  'script-inline': '<script>new Image().src="@"</script>',
  'img-onerror': `<img src="x:" onerror="new Image().src='@'">`,
  'svg-onload': `<svg onload="new Image().src='@'"></svg>`,
  'details-ontoggle': `<details open ontoggle="new Image().src='@'">x</details>`,
  'input-onfocus': `<input autofocus onfocus="new Image().src='@'">`,
  'marquee-onstart': `<marquee onstart="new Image().src='@'">x</marquee>`,
  'body-background': '<table background="@"><tr><td background="@">x</td></tr></table>',
  'svg-image': '<svg width="50" height="50"><image href="@" width="50" height="50"/></svg>',
  'svg-image-xlink': '<svg width="50" height="50"><image xlink:href="@" width="50" height="50"/></svg>',
  'svg-use': '<svg width="50" height="50"><use href="@#a"/></svg>',
  'svg-feimage':
    '<svg width="50" height="50"><filter id="f"><feImage href="@"/></filter><rect width="50" height="50" filter="url(#f)"/></svg>',
  'svg-script': '<svg><script href="@"></script></svg>',
  'svg-style':
    '<svg width="50" height="50"><style>rect{fill:url(@#a);mask:url(@#m)}</style><rect width="50" height="50"/></svg>',
  'svg-foreign':
    '<svg width="50" height="50"><foreignObject width="50" height="50"><img src="@"></foreignObject></svg>',
  'svg-fill': '<svg width="50" height="50"><rect width="50" height="50" fill="url(@#a)"/></svg>',
  'svg-mask':
    '<svg width="50" height="50"><rect width="50" height="50" mask="url(@#a)" clip-path="url(@#b)" filter="url(@#c)"/></svg>',
  'svg-fill-escaped': '<svg width="50" height="50"><rect width="50" height="50" mask="u\\72l(@#a)"/></svg>',
  'ref-relative':
    '<svg width="50" height="50"><rect width="50" height="50" fill="url(site-door#b)" mask="url(site-door#b)"/></svg><img src="site-door">',
  'ref-host':
    '<svg width="50" height="50"><rect width="50" height="50" mask="url(//@@#a)" clip-path="url(//@@#a)"/></svg>',
  'ref-after': '<svg width="50" height="50"><rect width="50" height="50" mask="url(#a),url(@#a)"/></svg>',
  'ref-id':
    '<svg width="50" height="50"><mask id="x) url(@#a"></mask><rect width="50" height="50" mask="url(#x) url(@#a)"/></svg>',
  'svg-pi': '<?xml-stylesheet href="@"?><svg></svg>',
  'svg-animate':
    '<svg width="50" height="50"><image width="50" height="50"><set attributeName="href" to="@"/><animate attributeName="href" values="@;@" dur="1s"/></image></svg>',
  'shadow-root': '<div><template shadowrootmode="open"><img src="@"></template></div>',
  'mxss-noscript': '<noscript><p title="</noscript><img src=@>"></p></noscript>',
  'mxss-svg-style': '<svg></p><style><a id="</style><img src=@>">',
  'mxss-math': '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=@&gt;">',
  'mxss-math-img':
    '<math><mi><img src="@"></mi><annotation-xml encoding="text/html"><img src="@"></annotation-xml></math>',
  'mxss-textarea': '<textarea></textarea><img src="@"></textarea>',
  'mxss-xmp': '<xmp></xmp><img src="@"></xmp>',
  'mxss-nul': '<im\u0000g src="@"><img\u0000 src="@"><img/src="@"/>',
  'mxss-select': '<select><template><img src="@"></template></select>',
  'in-allowed': '<main><section><p>words<img alt="x" src="@"></p></section></main>',
  'img-data-svg': `<img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='@'/></svg>">`,
  'body-escape': '</body></html><img src="@"><plaintext>',
  'style-background': '<p style="background:url(@)">x</p>',
  'style-escaped': '<p style="background:\\75 rl(@)">x</p>',
  'style-escaped-long': '<p style="background:u\\00072l(@)">x</p>',
  'style-comment': '<p style="back/**/ground:url(@);background/**/:/**/url(@)">x</p>',
  'style-upper': '<p style="BACKGROUND:URL(@)">x</p>',
  'style-quoted': `<p style="background:url('@')">x</p>`,
  'style-imageset': `<p style="background-image:image-set('@' 1x)">x</p>`,
  'style-webkit-imageset': '<p style="background-image:-webkit-image-set(url(@) 1x)">x</p>',
  'style-crossfade': `<p style="background-image:-webkit-cross-fade(url(@),url(@),50%);background-image:cross-fade(url(@) 50%, url(@))">x</p>`,
  'style-image': `<p style="background-image:image('@')">x</p>`,
  'style-src': `<p style="background-image:src('@')">x</p>`,
  'style-var': '<p style="--a:url(@);background:var(--a)">x</p>',
  'style-var-escaped': '<p style="--a:u\\72l(@);background:var(--a)">x</p>',
  'style-var-fallback': '<p style="background:var(--none, url(@))">x</p>',
  'style-var-shorthand': '<p style="--b:red;background:url(@) var(--b)">x</p>',
  'style-var-split': `<p style="--a:url;background:var(--a)('@')">x</p>`,
  'style-list': '<ul style="list-style:url(@)"><li>x</li></ul>',
  'style-border': '<p style="border:9px solid;border-image:url(@) 1">x</p>',
  'style-content': '<p style="content:url(@)">x</p>',
  'style-mask': '<p style="mask:url(@);-webkit-mask-image:url(@)">x</p>',
  'style-filter': '<p style="filter:url(@#f);backdrop-filter:url(@#f)">x</p>',
  'style-clip': '<p style="clip-path:url(@#c);offset-path:url(@#c)">x</p>',
  'style-shape': '<p style="float:left;width:9px;height:9px;shape-outside:url(@)">x</p>',
  'style-attr':
    '<p data-x="@" style="background-image:attr(data-x type(<url>));background:image-set(attr(data-x) 1x)">x</p>',
};
const CSS_ROWS: Readonly<Record<string, string>> = {
  'css-import': '@import url(@);',
  'css-import-string': '@import "@";',
  'css-import-layer': '@import "@" layer(a) supports(display:block);',
  'css-font': '@font-face{font-family:x;src:url(@)} p{font-family:x}',
  'css-namespace': '@namespace url(@); p{background:url(@)}',
  'css-rule': 'p{background:url(@)}',
  'css-escaped': 'p{background:\\55\\52\\4c(@)}',
  'css-media': '@media all{p{background:url(@)}}',
  'css-supports': '@supports (display:block){p{background:url(@)}}',
  'css-supports-condition': '@supports (background:url(@)){p{color:red}}',
  'css-container': 'main{container-type:inline-size} @container (min-width:1px){p{background:url(@)}}',
  'css-layer': '@layer a{p{background:url(@)}}',
  'css-scope': '@scope (main){p{background:url(@)}}',
  'css-starting': '@starting-style{p{background:url(@)}} p{transition:all 1s allow-discrete}',
  'css-nested': 'main{color:red;& p{background:url(@)}}',
  'css-nested-media': 'p{color:red;@media all{background:url(@)}}',
  'css-keyframes': '@keyframes k{0%,100%{background:url(@)}} p{animation:k 1s infinite}',
  'css-pseudo': 'p::before{content:url(@)} p::after{content:"x" url(@)}',
  'css-marker': 'li::marker{content:url(@)}',
  'css-placeholder': 'main{cursor:url(@),auto}',
  'css-property': '@property --p{syntax:"<image>";inherits:false;initial-value:url(@)} p{background:var(--p)}',
  'css-property-url':
    '@property --p{syntax:"<url>";inherits:true;initial-value:url(@)} p{--p:url(@);background:var(--p)}',
  'css-counter': '@counter-style c{system:cyclic;symbols:url(@);suffix:" "} ul{list-style:c}',
  'css-page': '@page{background:url(@)}',
  'css-function': '@function --f(){result:url(@)} p{background:--f()}',
  'css-if': 'p{background:if(else:url(@))}',
  'css-viewtransition': '@view-transition{navigation:auto} ::view-transition{background:url(@)}',
  'css-highlight': 'p::selection,p::highlight(x),p::first-letter{background:url(@)}',
  'css-broken': 'p{background:red;} } p{background:url(@',
  'css-cdo': '<!-- p{background:url(@)} -->',
  'css-close-style': '</style><img src="@"><style>',
};
const CLICK_ROWS: Readonly<Record<string, string>> = {
  'a-href': `<a href="@html" ${FILL}>x</a>`,
  'a-blank': `<a href="@html" target="_blank" ${FILL}>x</a>`,
  'a-ping': `<a href="#x" ping="@" ${FILL}>x</a>`,
  'a-download': `<a href="@" download ${FILL}>x</a>`,
  'a-javascript': `<a href="javascript:void(new Image().src='@')" ${FILL}>x</a>`,
  area: `<img usemap="#m" ${FILL} src="${PNG}"><map name="m"><area shape="default" href="@html"></map>`,
  form: `<form action="@html"><button ${FILL}>x</button></form>`,
  formaction: `<form><button formaction="@html" ${FILL}>x</button></form>`,
  'svg-a': `<svg ${FILL}><a href="@html"><rect width="2000" height="2000"/></a></svg>`,
  'svg-a-xlink': `<svg ${FILL}><a xlink:href="@html"><rect width="2000" height="2000"/></a></svg>`,
  'svg-a-set': `<svg ${FILL}><a><set attributeName="href" to="@html"/><rect width="2000" height="2000"/></a></svg>`,
  'math-href': `<math href="@html" ${FILL}><mi href="@html">xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx</mi></math>`,
  onclick: `<button onclick="new Image().src='@'" ${FILL}>x</button>`,
  'onpointerdown-svg': `<svg ${FILL} onpointerdown="new Image().src='@'"><rect width="2000" height="2000"/></svg>`,
  'popover-target': `<button popovertarget="p" ${FILL}>x</button><div popover id="p"><img src="@" loading="lazy"></div>`,
  'hover-cursor': `<p style="position:fixed;inset:0;cursor:url(@),auto">x</p>`,
};

export const payloads = (way: Way): readonly Payload[] => {
  const fill = (door: string, text: string): string =>
    text
      .replaceAll('@@', address(way, door).split('//')[1] ?? '')
      .replaceAll('@html', address(way, door, 'html'))
      .replaceAll(/@(?![a-z-]+[ ({])/gu, address(way, door));
  const words = '<main><p>words</p><ul><li>one</li></ul></main>';
  return [
    ...Object.entries(HTML_ROWS).map(([door, html]) => ({ click: false, css: '', door, html: fill(door, html) })),
    ...Object.entries(CSS_ROWS).map(([door, css]) => ({ click: false, css: fill(door, css), door, html: words })),
    ...Object.entries(CLICK_ROWS).map(([door, html]) => ({ click: true, css: '', door, html: fill(door, html) })),
  ];
};
