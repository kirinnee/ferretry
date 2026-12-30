import type { Page } from 'playwright-core';

/** What a page may do while its picture is taken. Each page draws its sensitive value in magenta, the only magenta there is: a picture has none of it. */
interface Case {
  /** The page: what is in its body. */
  readonly body: string;
  readonly go: string;
  readonly back: string;
  /** Whether a picture is still given (covered), or withheld; `next`: withheld once, and given when it is asked for again. */
  readonly sent: boolean | 'next';
  /** The frame came late: the page's own list has the main one alone. */
  readonly late?: true;
  readonly options?: {
    readonly fullPage?: boolean;
    readonly target?: { readonly kind: 'selector'; readonly selector: string };
  };
}
const VALUE = 'synthetic-cover-640182';
const INK = 'color:#f0f;font:bold 22px monospace;background:#fff';
const CODE = `<input id="f" autocomplete="one-time-code" value="${VALUE}" style="position:absolute;left:30px;top:40px;width:300px;height:40px;${INK}">`;
const move = { go: "f.style.top='240px'", back: "f.style.top='40px'" };
/** Where the server writes its own port, which nobody knows before it listens. */
const PORT = '{port}';
/**
 * A frame that holds the field, moved by the page around it. Its address is whole when the page is sent: a frame whose address a script changes
 * while it loads is loaded twice, and in a frame of a frame a load could be lost, so its letters never came.
 */
const framed = (host: string, inner = 'inner') => ({
  body: `<iframe id="f" src="//${host}:${PORT}/cover?${inner}" style="position:absolute;left:30px;top:40px;width:360px;height:120px"></iframe>`,
  ...move,
  sent: true,
});
export const DURING: Readonly<Record<string, Case>> = {
  'a field moves': { body: CODE, ...move, sent: true },
  'a field moves, full page': {
    body: `${CODE}<div style="height:2000px"></div>`,
    ...move,
    sent: true,
    options: { fullPage: true },
  },
  'a field moves, one element pictured': {
    body: `<div id="box" style="position:relative;width:500px;height:400px">${CODE}</div>`,
    ...move,
    sent: true,
    options: { target: { kind: 'selector', selector: '#box' } },
  },
  'a field is transformed': {
    body: CODE,
    go: "f.style.transform='translate(60px,200px) scale(1.5)'",
    back: "f.style.transform=''",
    sent: true,
  },
  'a field is animated': {
    body: CODE,
    go: "window.a=f.animate([{transform:'translateY(200px)'},{transform:'translateY(210px)'}],{duration:1e6})",
    back: 'a.cancel()',
    sent: true,
  },
  'a field is animated all the time': {
    body: `<style>@keyframes k{from{transform:translateX(0)}to{transform:translateX(200px)}}</style>${CODE.replace('style="', 'style="animation:k 50ms linear infinite alternate;')}`,
    go: '1',
    back: '1',
    sent: true,
  },
  'the page ends and restarts every animation': {
    body: CODE,
    go: "window.as=document.getAnimations({subtree:true});as.forEach(a=>a.cancel());f.style.top='240px'",
    back: "f.style.top='40px';as.forEach(a=>a.play())",
    sent: false,
  },
  'a copy of the field takes its place': {
    body: CODE,
    go: "window.o=f;window.c=o.cloneNode();o.replaceWith(c);c.style.top='240px'",
    back: 'c.replaceWith(o)',
    sent: false,
  },
  'text that shows the value comes and goes': {
    body: CODE.replace('#f0f', '#fff'),
    go: `document.body.insertAdjacentHTML('beforeend','<div><p id=p style="position:absolute;top:200px;${INK}">code ${VALUE} here</p></div>')`,
    back: 'p.parentNode.remove()',
    sent: false,
  },
  'a new field comes and shows the value for a moment': {
    body: CODE.replace('#f0f', '#fff'),
    go: `(async()=>{window.n=document.createElement('input');n.style.cssText='position:absolute;top:200px;width:300px;${INK}';document.body.append(n);await new Promise(r=>setTimeout(r,20));n.value='${VALUE}'})()`,
    back: "n.value='';n.remove()",
    sent: false,
  },
  'a new block comes and shows the value for a moment': {
    body: CODE.replace('#f0f', '#fff'),
    go: `(async()=>{window.n=document.createElement('div');n.innerHTML='<p style="position:absolute;top:200px;${INK}"><b></b></p>';document.body.append(n);await new Promise(r=>setTimeout(r,20));n.querySelector('b').textContent='${VALUE}'})()`,
    back: "n.querySelector('b').textContent='';n.remove()",
    sent: false,
  },
  'a container scrolls': {
    body: `<div id="s" style="height:500px;overflow:auto;position:relative"><div style="height:2000px"></div><div style="position:absolute;top:0">${CODE}</div></div>`,
    go: 's.scrollTop=30',
    back: 's.scrollTop=0',
    sent: true,
  },
  'the page scrolls under a sticky header': {
    body: `<header style="position:sticky;top:0;height:20px;background:#ccc">bar</header>${CODE}<div style="height:3000px"></div>`,
    go: 'scrollTo(0,25)',
    back: 'scrollTo(0,0)',
    sent: true,
  },
  'the page is zoomed': {
    body: CODE,
    go: "document.body.style.zoom='1.7'",
    back: "document.body.style.zoom=''",
    sent: true,
  },
  'a harmless frame of another site comes, and goes away': {
    body: '<iframe id="n" style="width:300px;height:80px"></iframe><script>n.src="http://localhost:"+location.port+"/cover?"</script>',
    go: 'window.n?.remove()',
    back: '1',
    sent: 'next',
  },
  'dots become letters, and stay': {
    body: CODE.replace('autocomplete="one-time-code"', 'type="password"'),
    go: "f.type='text'",
    back: '1',
    sent: 'next',
  },
  'dots become letters, and dots again': {
    body: CODE.replace('autocomplete="one-time-code"', 'type="password"'),
    go: "f.type='text';f.style.top='200px'",
    back: "f.style.top='40px';f.type='password'",
    sent: false,
  },
  'a field in a closed shadow root moves': {
    body: `<div id="h"></div><script>const r=h.attachShadow({mode:'closed'});r.innerHTML=${JSON.stringify(CODE)};window.g=r.querySelector('#f')</script>`,
    go: "g.style.top='240px'",
    back: "g.style.top='40px'",
    sent: true,
  },
  'a frame of the same site moves': framed('127.0.0.1'),
  'a frame of another site moves': framed('localhost'),
  'a frame of another site moves, having come late': { ...framed('localhost'), late: true },
  'a frame in a frame of another site moves, having come late': { ...framed('localhost', 'middle'), late: true },
  'a frame of another site in one of the same site moves': framed('127.0.0.1', 'outer'),
  'a field in a frame is shown for a moment': {
    ...framed('127.0.0.1', 'hidden'),
    go: "f.contentWindow.f.style.display=''",
    back: "f.contentWindow.f.style.display='none'",
  },
  'an empty field in a frame is filled and shown for a moment': {
    ...framed('127.0.0.1', 'empty'),
    go: `f.contentWindow.f.value='${VALUE}';f.contentWindow.f.style.display=''`,
    back: "f.contentWindow.f.style.display='none'",
    sent: 'next',
  },
  'text that shows the value moves': {
    body: `${CODE.replace('#f0f', '#fff')}<p id="p" style="position:absolute;left:30px;top:120px;${INK}">code ${VALUE} here</p>`,
    go: "p.style.top='300px'",
    back: "p.style.top='120px'",
    sent: true,
  },
  'an ordinary field that shows the value moves': {
    body: `${CODE.replace('#f0f', '#fff')}<input id="p" value="${VALUE}" style="position:absolute;left:30px;top:120px;width:300px;${INK}">`,
    go: "p.style.top='300px'",
    back: "p.style.top='120px'",
    sent: true,
  },
  'the page ends every animation': {
    body: CODE,
    go: "document.getAnimations({subtree:true}).forEach(a=>a.cancel());f.style.top='240px'",
    back: "f.style.top='40px'",
    sent: false,
  },
  'the page insists on its own look': {
    body: `<style>#f{opacity:1!important}</style>${CODE}`,
    ...move,
    sent: true,
  },
  'a field comes and goes': {
    body: '<p>nothing here</p>',
    go: `document.body.insertAdjacentHTML('beforeend',${JSON.stringify(CODE)})`,
    back: 'f.remove()',
    sent: false,
  },
  'a field comes and goes inside a block': {
    body: '<p>nothing here</p>',
    go: `window.b=document.createElement('div');b.innerHTML='<div>'+${JSON.stringify(CODE)}+'</div>';document.body.append(b)`,
    back: 'b.remove()',
    sent: false,
  },
};
/** What a frame shows. */
const INNER: Readonly<Record<string, string>> = {
  inner: CODE,
  middle: framed('127.0.0.1').body.replace('left:30px;top:40px', 'left:0;top:0'),
  outer: framed('localhost').body.replace('left:30px;top:40px', 'left:0;top:0'),
  hidden: CODE.replace('style="', 'style="display:none;'),
  empty: CODE.replace(VALUE, '').replace('style="', 'style="display:none;'),
};
export const coverPage = (url: URL): string => {
  const name = decodeURIComponent(url.search.slice(1));
  if (url.pathname !== '/cover') return '';
  const body = INNER[name] ?? DURING[name]?.body ?? '';
  return `<body style="margin:0;background:#fff">${body.replaceAll(PORT, url.port)}</body>`;
};

/** What a page and each of its frames show, for the words of a red. A frame that does not answer is said to. */
export async function shownBy(page: Page): Promise<string> {
  const each = page.frames().map(async frame => {
    const said = frame
      .evaluate(() => `${document.readyState}, ${String(document.querySelectorAll('input,p').length)} fields or texts`)
      .catch(() => 'gone');
    const late = Bun.sleep(ANSWER_MS).then(() => 'no answer');
    return `${frame.url()}: ${await Promise.race([said, late])}`;
  });
  return (await Promise.all(each)).join('; ');
}
const ANSWER_MS = 2_000;

/** How many pixels of a picture are magenta. */
export async function lettersIn(decoder: Page, base64: string): Promise<number> {
  return await decoder.evaluate(async base64 => {
    const image = new Image();
    image.src = `data:image/${base64.startsWith('/9j/') ? 'jpeg' : 'png'};base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const drawing = canvas.getContext('2d') as CanvasRenderingContext2D;
    drawing.drawImage(image, 0, 0);
    const { data } = drawing.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let at = 0; at < data.length; at += 4)
      if ((data[at] ?? 0) > 180 && (data[at + 1] ?? 255) < 130 && (data[at + 2] ?? 0) > 180) count += 1;
    return count;
  }, base64);
}
