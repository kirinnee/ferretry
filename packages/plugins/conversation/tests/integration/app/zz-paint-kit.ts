/**
 * THROWAWAY (website pictures, round 6, never merged): THE PAINT KIT. Draws ANY scene in the app's own PAINT style with its
 * WATERCOLOUR palette, light and dark, with the pack's own fonts. Nothing in a scene is edited: the page does it all.
 *
 * HOW (facts of the app at 6e391bc0d5c3e0bfbe984870357b90aa1956f785):
 *  - A page is drawn by THREE root attributes, `<html data-style data-palette data-mode>` (`packages/app/src/theme/preferences.ts`).
 *    No stylesheet rule reads the old `data-theme`. A page with none of the three draws the base tokens, and the base tokens are
 *    Studio's (`packages/app/src/styles/tokens/base-style.css`, `base-palette.css`): that is why every picture of rounds 1 to 5 is plain.
 *  - PAINT is the default style and WATERCOLOUR its palette, and the default palette too
 *    (`theme/packs/style/paint/style.ts`: `default: true`, `defaultPalette: 'watercolour'`; `theme/packs/palette/watercolour/palette.ts`:
 *    `default: true`). It is the look a device that never chose one gets (`studio-start.ts`: "a device that never chose a look now
 *    starts on Paint with Watercolour").
 *  - The fonts and the paper textures are FILES the stylesheet names. `sceneBuilder` writes them beside `app.css`; a page gets them
 *    only when its server answers them. The rounds' servers answered `/` and `/app.js` only, so every font fell back to the system's
 *    (that is what FONTCONFIG_FILE's Inter stood in for).
 *  - Every scene bundle starts with the app's legacy shim (`tests/support/browser/legacy-theme-shim.ts`): a scene that writes
 *    `data-theme="studio-light"` (or `dataset.style = 'studio'`) makes the shim write the Studio axes. `paintGuard` keeps the root in Paint.
 */
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Browser, BrowserContext } from 'playwright-core';
import { sceneBuilder } from '@ferretry/app/testing/browser';

export type Mode = 'light' | 'dark';

/** Paint's own look: the style pack `paint` and the palette it brings, `watercolour`. */
export const PAINT = { style: 'paint', palette: 'watercolour' } as const;

/** The `<html …>` opening tag: the three axes the real app's `public/pre-paint.js` writes before first paint. */
export const paintHtml = (mode: Mode): string =>
  `<html data-style="paint" data-palette="watercolour" data-mode="${mode}" data-theme="watercolour-${mode}">`;

/**
 * A classic script for the page head, so it runs before the scene's module. On the root element, a write of `data-style`, `data-palette`,
 * `data-mode` or `data-theme` (by `setAttribute` or by `dataset`) is answered with Paint's values and the mode this page was opened in.
 * Whatever look a scene asks for by habit, it is drawn in Paint.
 */
export const paintGuard = (mode: Mode): string =>
  `(function(){var root=document.documentElement,MODE=${JSON.stringify(mode)},S=${JSON.stringify(PAINT.style)},P=${JSON.stringify(PAINT.palette)},T=P+"-"+MODE,set=Element.prototype.setAttribute;` +
  `function fix(el,name,value){if(el!==root)return value;name=String(name).toLowerCase();` +
  `if(name==="data-style")return S;if(name==="data-palette")return P;if(name==="data-mode")return MODE;if(name==="data-theme")return T;return String(value);}` +
  `Element.prototype.setAttribute=function(name,value){return set.call(this,name,fix(this,name,value));};` +
  `var real=root.dataset,mine=new Proxy(real,{set:function(t,key,value){t[key]=fix(root,"data-"+String(key),value);return true;}});` +
  `Object.defineProperty(root,"dataset",{configurable:true,get:function(){return mine;}});})();`;

/**
 * `chat-page`: the paper of the REAL chat page's column over the painted ground. In the app it is two rules on `.fy-frame .fy-main`
 * (`theme/packs/style/paint/style.css`: the text veil, then `[data-chat-chrome] .fy-main { background-color: color-mix(in srgb, var(--bg) 42%, transparent) }`).
 * A scene has no frame, so the kit wraps `#root` in one block that carries the same two declarations (re-check them against that file).
 */
const PAPER_CSS =
  '.fy-paint-paper{min-height:100vh;background-color:color-mix(in srgb,var(--bg) 42%,transparent);background-image:linear-gradient(var(--veil),var(--veil))}';

export interface Built {
  /** The entry as it was asked for: the key of its page settings. */
  readonly entry: string;
  readonly css: string;
  readonly js: string;
  /** Where `sceneBuilder` wrote the page's two files AND the fonts and textures the stylesheet names. */
  readonly directory: string;
}

/** One scene through `sceneBuilder`: the app's real stylesheet (Tailwind, design system, every theme pack) and the scene's bundle. */
export const buildScene = async (packageRoot: string, out: string, entry: string): Promise<Built> => {
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', out, '--entry', entry], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`build failed ${code}\n${stderr.slice(-2400)}\n${stdout.slice(-800)}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return {
    entry,
    css: await readFile(manifest.css, 'utf8'),
    js: await readFile(manifest.js, 'utf8'),
    directory: dirname(manifest.css),
  };
};

export interface PaintPage {
  /** The scene's own page styles (the `CSS` string a round's test put in its page). */
  readonly css?: string;
  /** Whole sheets after the app's own (the hypermedia sheet a chat scene needs). */
  readonly sheets?: readonly string[];
  /** `chat-page` for a chat scene. `&paper=0` on the URL leaves it out for one shot. */
  readonly paper?: 'chat-page';
  /** The page the app's own test support serves: no Paint attributes and no guard, so the REAL app picks its look itself from the URL. */
  readonly real?: true;
}

export interface PaintServerOptions {
  readonly built: readonly Built[];
  /** Per entry (the key is `Built.entry`); the first entry's settings stand for an entry with none. */
  readonly pages: Readonly<Record<string, PaintPage>>;
  /** `packages/app/src/theme/packs/style/paint`: the textures, answered by name when the build folder has none. */
  readonly packFolder: string;
  /** One line of proof (to a file: bun prints a passing test's console output to nobody). */
  readonly note: (line: string) => void;
}

export interface PaintServer {
  readonly origin: string;
  /** What the page asked for beside the two files: name → `status where (count)`. */
  readonly served: () => string;
  readonly stop: () => void;
}

/** The mode a URL asks for: `theme=<palette>-dark`, or `mode=dark`. */
export const modeOf = (url: URL): Mode =>
  url.searchParams.get('mode') === 'dark' || (url.searchParams.get('theme') ?? '').endsWith('-dark') ? 'dark' : 'light';

/**
 * The scene's page server. `/app.js` and the page for any path without a dot (the real app's router paths included); any other name is a
 * file the stylesheet names (a font, a texture), answered from the build folder and, failing that, from the Paint pack's own folder.
 */
export const startPaintServer = (options: PaintServerOptions): PaintServer => {
  const first = options.built[0];
  if (first === undefined) throw new Error('no scene was built');
  const asked = new Map<string, number>();
  /** Every request the page made (path only), in order: what the page asked its server for, answered or not. */
  const requests: string[] = [];
  const count = (name: string, line: string): void => asked.set(`${name} → ${line}`, (asked.get(`${name} → ${line}`) ?? 0) + 1);

  const page = (one: Built, mode: Mode, url: URL): string => {
    const settings = options.pages[one.entry] ?? options.pages[first.entry] ?? {};
    const paper = settings.paper === 'chat-page' && url.searchParams.get('paper') !== '0';
    const sheets = (settings.sheets ?? []).map(sheet => `<style>${sheet}</style>`).join('');
    const own = settings.css === undefined ? '' : `<style>${settings.css}</style>`;
    return (
      `<!doctype html>${settings.real === true ? '<html>' : paintHtml(mode)}<head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1">` +
      `${settings.real === true ? '' : `<script>${paintGuard(mode)}</script>`}` +
      `<style>${one.css}</style>${sheets}${own}${paper ? `<style>${PAPER_CSS}</style>` : ''}</head>` +
      `<body class="bg-bg text-fg">${paper ? '<div class="fy-paint-paper">' : ''}<div id="root"></div>${paper ? '</div>' : ''}` +
      `<script type="module" src="/app.js?e=${encodeURIComponent(one.entry)}"></script></body></html>`
    );
  };

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const url = new URL(request.url);
      if (requests.length < 200) requests.push(`${request.method} ${url.pathname}`);
      const entry = url.searchParams.get('e') ?? first.entry;
      const one = options.built.find(each => each.entry === entry) ?? first;
      if (url.pathname === '/app.js') return new Response(one.js, { headers: { 'content-type': 'text/javascript' } });
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      const name = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
      if (name.includes('.')) {
        const file = basename(name);
        for (const each of options.built) {
          const built = Bun.file(join(each.directory, file));
          if (await built.exists()) {
            count(file, `200 build folder`);
            return new Response(built);
          }
        }
        const pack = Bun.file(join(options.packFolder, file));
        if (await pack.exists()) {
          count(file, '200 paint pack folder');
          return new Response(pack);
        }
        count(file, '404 NOT FOUND');
        return new Response('not here', { status: 404 });
      }
      return new Response(page(one, modeOf(url), url), { headers: { 'content-type': 'text/html' } });
    },
  });
  return {
    origin: server.url.origin,
    served: () =>
      `${[...asked].map(([name, times]) => `${name} x${times}`).join(' | ') || 'no file was asked for by name'} || REQUESTS ${[...new Set(requests)].join('  ')}`,
    stop: () => server.stop(true),
  };
};

/** A phone window (touch, dpr 2) on one mode. `height` is the window's: the sky and the hills are sized by it, so a picture of a phone is shot in a phone's window. */
export const paintContext = (
  browser: Browser,
  options: { readonly mode: Mode; readonly width?: number; readonly height?: number; readonly touch?: boolean },
): Promise<BrowserContext> => {
  const touch = options.touch ?? true;
  return browser.newContext({
    viewport: { width: options.width ?? 390, height: options.height ?? 844 },
    colorScheme: options.mode,
    deviceScaleFactor: 2,
    locale: 'en-US',
    timezoneId: 'UTC',
    ...(touch ? { hasTouch: true, isMobile: true } : {}),
  });
};

/** What the page says about its look and its fonts: the root's three axes, and every `@font-face` of the stylesheet with its load state. */
export const lookReport = (page: { evaluate: <R>(fn: () => R) => Promise<R> }): Promise<string> =>
  page.evaluate(() => {
    const root = document.documentElement;
    const faces = [...document.fonts].map(
      face => `${face.family.replace(/["']/gu, '')} ${face.weight}:${face.status}`,
    );
    const style = getComputedStyle(root);
    return [
      `root style=${root.dataset.style} palette=${root.dataset.palette} mode=${root.dataset.mode} theme=${root.dataset.theme}`,
      `body font=${getComputedStyle(document.body).fontFamily.split(',').slice(0, 2).join(',')} size=${getComputedStyle(document.body).fontSize} bg=${style.getPropertyValue('--bg').trim()} fg=${style.getPropertyValue('--fg').trim()} accent=${style.getPropertyValue('--accent').trim()}`,
      `font-faces loaded [${faces.filter(face => face.endsWith(':loaded')).join('; ')}]`,
      `font-faces error or unloaded [${faces.filter(face => !face.endsWith(':loaded')).join('; ')}]`,
    ].join('\n  ');
  });
