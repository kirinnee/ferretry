/**
 * THE SAME SITE, as one pure function (a sign-in's landing, docs/input-requests.md "A sign-in is one request", fact 4): a sign-in
 * that began at `login.example.com` may land on `app.example.com` and still be the owner's site. Never a guess about who owns a
 * name: only the shape of the name.
 *
 * - `https` only, and `http` only on this very machine.
 * - A numeric address, `localhost` or a name without a dot is only ever the very same address (same origin).
 * - Otherwise the same last two parts of the name, or three where the ending has two parts (`co.uk`, `com.au`).
 * - Where strangers live side by side (`pages.dev`, `github.io`) the part before the ending belongs to the name: `a.pages.dev` and
 *   `b.pages.dev` are two sites. The repo keeps no list of public endings, so this is one short fixed list, never a lookup.
 * - Ports are part of the site: another port is another site.
 */

/** Two-part endings of a country, where the registered name is three parts. */
const TWO_PART_ENDINGS: readonly string[] = [
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'ltd.uk',
  'plc.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'co.nz',
  'org.nz',
  'net.nz',
  'co.jp',
  'ne.jp',
  'or.jp',
  'ac.jp',
  'com.br',
  'net.br',
  'org.br',
  'com.cn',
  'net.cn',
  'org.cn',
  'com.mx',
  'co.in',
  'net.in',
  'org.in',
  'co.za',
  'com.sg',
  'com.hk',
  'com.tw',
  'co.kr',
  'com.tr',
  'com.ar',
  'co.il',
  'com.ua',
];

/** Where strangers live side by side: the part before the ending is the site's own name. */
const SHARED_HOSTING: readonly string[] = [
  'pages.dev',
  'workers.dev',
  'github.io',
  'gitlab.io',
  'vercel.app',
  'now.sh',
  'netlify.app',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'azurewebsites.net',
  'azurestaticapps.net',
  'cloudfront.net',
  'blogspot.com',
  'myshopify.com',
  'appspot.com',
  'onrender.com',
  'fly.dev',
  'glitch.me',
  'repl.co',
  'replit.app',
  'surge.sh',
  'ngrok.io',
  'ngrok-free.app',
  'trycloudflare.com',
  'wixsite.com',
  'weebly.com',
  'wordpress.com',
  'tumblr.com',
];

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);
const NUMERIC = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/iu;

/** The registered name of a host, or the host itself where it has none the rule can find (numeric, localhost, no dot). */
function siteOf(host: string): { readonly name: string; readonly alone: boolean } {
  if (NUMERIC.test(host) || LOCAL_HOSTS.has(host) || !host.includes('.')) return { name: host, alone: true };
  const parts = host.split('.');
  const long = [...TWO_PART_ENDINGS, ...SHARED_HOSTING].some(ending => host === ending || host.endsWith(`.${ending}`));
  const keep = long ? 3 : 2;
  return { name: parts.slice(-keep).join('.'), alone: false };
}

/** Whether two web origins are the same site by the rules above. Anything that is not an exact web origin is never the same. */
export function sameSite(a: string, b: string): boolean {
  let x: URL;
  let y: URL;
  try {
    x = new URL(a);
    y = new URL(b);
  } catch {
    return false;
  }
  for (const url of [x, y]) {
    const local = LOCAL_HOSTS.has(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return false;
  }
  if (x.origin === y.origin) return true;
  if (x.protocol !== y.protocol || x.port !== y.port) return false;
  const left = siteOf(x.hostname.toLowerCase());
  const right = siteOf(y.hostname.toLowerCase());
  if (left.alone || right.alone) return false;
  return left.name === right.name;
}
