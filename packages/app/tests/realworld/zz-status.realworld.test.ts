import { describe, setDefaultTimeout, test } from 'bun:test';
import { startWorld } from './bad-network/world.ts';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { MOCK_CSS_ALL, PAGES } from './mock2.ts';

setDefaultTimeout(1_200_000);
const SHOTS = process.env.WALK_SHOTS ?? '';
const ONLY = (process.env.WALK_ONLY ?? '').split(',').filter(Boolean);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

// Browser side: parse the made-up markup into real elements (no innerHTML), as the first mock did.
const BUILD = `(markup) => {
  const mk = document.createElement('div'); mk.className = 'mk';
  const stack = [mk];
  for (const [, close, tag, attrs, words] of markup.matchAll(/<(\\/)?([a-z0-9]+)((?:\\s+[\\w-]+="[^"]*")*)\\s*>|([^<]+)/gu)) {
    const top = stack[stack.length - 1];
    if (words !== undefined) { top.append(document.createTextNode(words)); continue; }
    if (close) { stack.pop(); continue; }
    const made = document.createElement(tag);
    for (const [, k, v] of (attrs ?? '').matchAll(/([\\w-]+)="([^"]*)"/gu)) made.setAttribute(k, v);
    top.append(made); stack.push(made);
  }
  return mk;
}`;

type Pic = { key: string; route: string; long?: boolean };
const PICS: Pic[] = [
  { key: 'a-status', route: '/insights', long: true },
  { key: 'b1-insights', route: '/insights' },
  { key: 'b2-menu', route: '' },
  { key: 'b3-home', route: '', long: true },
  { key: 'c-logins', route: '/settings/runtimes/runtimes', long: true },
  { key: 'd1-agents', route: '/settings/runtimes/runtimes', long: true },
  { key: 'd2-new', route: '/new', long: true },
  { key: 'd3-picker', route: '/new', long: true },
];

describe('status pictures', () => {
  test('drawn into the real app', async () => {
    const world = await startWorld({ seed: 7, talk: true, board: false });
    const browser = await sharedChromium();
    for (const mode of ['light', 'dark'] as const) {
      for (const [name, width, height] of [['390', 390, 844], ['1280', 1280, 900]] as const) {
        const context = await browser.newContext({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390, colorScheme: mode });
        await context.addInitScript(m => {
          try { localStorage.setItem('fy:app:theme', JSON.stringify({ format: 1, value: { style: 'paint', palette: 'watercolour', mode: m, textScale: 'default' } })); } catch { /* none */ }
        }, mode);
        const page = await context.newPage();
        const target = await world.pairTarget();
        await page.goto(target.url);
        await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
        await pageSettled(page);
        await page.getByRole('button', { name: 'Connect' }).click();
        const offer = page.locator('[data-first-passkey-offer]');
        await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
        if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
        const d = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
        for (const pic of PICS) {
          if (ONLY.length > 0 && !ONLY.includes(pic.key)) continue;
          await page.goto(`${d}${pic.route}`);
          await sleep(5000);
          if (pic.key === 'b3-home' || pic.key === 'b2-menu') {
            const skip = page.getByRole('button', { name: 'Skip for now' });
            if (await skip.count()) { await skip.click().catch(() => undefined); await sleep(800); }
            const naming = page.locator('section,div').filter({ hasText: 'Name this machine' }).getByRole('button', { name: 'Not now' }).first();
            if (await naming.count()) { await naming.click().catch(() => undefined); await sleep(800); }
          }
          if (name === '390' && pic.key === 'b2-menu') {
            const menu = page.locator('button[aria-label*="enu" i], button[aria-label*="rawer" i], button[aria-label*="idebar" i]').first();
            if (await menu.count()) { await menu.click(); await sleep(900); }
          }
          const markup = pic.key === 'a-status' ? PAGES.status : pic.key === 'b1-insights' || pic.key === 'b2-menu' ? '' : pic.key === "b3-home" ? PAGES.homecard : pic.key === 'c-logins' ? PAGES.logins : pic.key === 'd1-agents' ? PAGES.agents : pic.key === 'd2-new' ? PAGES.newferret : PAGES.picker;
          const where = await page.evaluate(
            ([key, html, css, build, w]) => {
              const out: string[] = [];
              const build_ = (markup: string): HTMLElement => {
                const mk = document.createElement("div"); mk.className = "mk";
                const stack: Element[] = [mk];
                for (const [, close, tag, attrs, words] of markup.matchAll(/<(\/)?([a-z0-9]+)((?:\s+[\w-]+="[^"]*")*)\s*>|([^<]+)/gu)) {
                  const top = stack[stack.length - 1] as Element;
                  if (words !== undefined) { top.append(document.createTextNode(words)); continue; }
                  if (close) { stack.pop(); continue; }
                  const made = document.createElement(tag as string);
                  for (const [, k, v] of (attrs ?? "").matchAll(/([\w-]+)="([^"]*)"/gu)) made.setAttribute(k as string, v as string);
                  top.append(made); stack.push(made);
                }
                void build;
                return mk;
              };
              const sheet = new CSSStyleSheet();
              sheet.replaceSync(css as string);
              document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
              // text clean-up as in the first mock
              const rename = (): void => {
                const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
                  const v = n.nodeValue ?? '';
                  let nv = v.replaceAll(/ip-\d+-\d+-\d+-\d+/giu, 'studio');
                  void 0;
                  if (key === 'c-logins' && /^Runtimes$/u.test(nv) && (n.parentElement?.closest('nav,aside,a,[role=tablist]') ?? null) === null) nv = 'Logins';
                  if (key === 'a-status' && nv.trim() === 'Insights' && (n.parentElement?.closest('nav,aside,a,button,[role=tablist],[aria-label]') ?? null) === null) nv = 'Status';
                  if (nv !== v) n.nodeValue = nv;
                }
                for (const e of document.querySelectorAll('[role=status],[data-paired-toast]')) (e as HTMLElement).style.visibility = 'hidden';
              };
              // the rail entry: a copy of Insights' icon, named Status
              const railEntry = (active: boolean): void => {
                const plainBtn = [...document.querySelectorAll("a,button")].find(e => ((e.getAttribute("aria-label") ?? e.getAttribute("title") ?? "").trim() === "Settings") && e.querySelector("svg")) as HTMLElement | undefined;
                const cands = [...document.querySelectorAll('a,button')].filter(e => ((e.getAttribute('aria-label') ?? e.getAttribute('title') ?? e.textContent ?? '').trim() === 'Insights') && e.querySelector('svg')) as HTMLElement[];
                out.push(`rail:${cands.length}`);
                for (const orig of cands) {
                  const clone = orig.cloneNode(true) as HTMLElement;
                  clone.setAttribute('aria-label', 'Status'); clone.setAttribute('title', 'Status'); clone.removeAttribute('href');
                  const svg = clone.querySelector('svg') as SVGElement;
                  const ns = 'http://www.w3.org/2000/svg';
                  svg.replaceChildren();
                  const p1 = document.createElementNS(ns, 'path'); p1.setAttribute('d', 'M12 14l4-4');
                  const p2 = document.createElementNS(ns, 'path'); p2.setAttribute('d', 'M3.34 19a10 10 0 1 1 17.32 0');
                  svg.append(p1, p2);
                  if (active) {
                    const cls = orig.className; const cur = orig.getAttribute('aria-current');
                    const aa = [...orig.attributes].filter(a => /^(data-active|data-current|aria-current|aria-selected|aria-pressed)$/u.test(a.name));
                    for (const a of aa) { clone.setAttribute(a.name, a.value); orig.removeAttribute(a.name); }
                    clone.className = cls; orig.className = cls.replace(/\bactive\b|\bis-active\b/gu, '');
                    void cur;
                  }
                  if (!active && plainBtn !== undefined) { clone.className = plainBtn.className; for (const a of [...clone.attributes]) if (/^(data-active|data-current|aria-current|aria-selected|aria-pressed)$/u.test(a.name)) clone.removeAttribute(a.name); }
                  orig.before(clone);
                }
              };
              if (key === 'a-status') {
                const frame = document.querySelector('[data-insights]') as HTMLElement | null;
                out.push(`frame:${frame === null ? 'none' : frame.className.slice(0, 60)}`);
                if (frame !== null) {
                  const wrap = document.createElement('div'); wrap.className = 'px-4 sm:px-5 pt-3';
                  wrap.style.cssText = 'height:100%;overflow:auto;box-sizing:border-box';
                  wrap.append(build_(html as string));
                  frame.replaceChildren(wrap);
                }
                railEntry(true);
              } else if (key === 'b1-insights') {
                const heads = [...document.querySelectorAll('h1,h2,h3,h4,[role=heading],div,span,p')].filter(e => e.childElementCount === 0 && (e.textContent ?? '').trim() === 'What is left') as HTMLElement[];
                out.push(`heads:${heads.length}`);
                const h = heads[0];
                if (h !== undefined) {
                  let top: HTMLElement = h;
                  while (top.parentElement !== null && !(top.parentElement.textContent ?? '').includes('Running now')) top = top.parentElement;
                  out.push(`chain:${top.tagName}.${String(top.className).slice(0, 40)} kids:${top.parentElement?.children.length}`);
                  // remove the block holding the heading, up to (not including) the sibling that holds "Running now"
                  const parent = top.parentElement as HTMLElement;
                  for (const kid of [...parent.children]) if (kid !== top) continue; else kid.remove();
                  // anything between heading block and Running now line
                  for (const e of [...document.querySelectorAll('p,div,section')]) if (e.childElementCount === 0 && /No login has a week measured yet/u.test(e.textContent ?? '')) (e as HTMLElement).remove();
                }
                railEntry(false);
              } else if (key === 'b2-menu') {
                railEntry(false);
                const cands = [...document.querySelectorAll('[aria-label=Status]')] as HTMLElement[];
                const c = cands.find(e => e.getBoundingClientRect().width > 0);
                if (c !== undefined) {
                  const r = c.getBoundingClientRect();
                  const lab = document.createElement('div'); lab.className = 'callout'; lab.textContent = 'New: Status, below ▼';
                  lab.style.left = `${Math.max(4, r.left - 30)}px`; lab.style.top = `${Math.max(2, r.top - 150)}px`;
                  c.style.outline = '3px solid var(--accent)'; c.style.outlineOffset = '2px'; c.style.borderRadius = '10px';
                  document.body.append(lab);
                  out.push(`status@${Math.round(r.left)},${Math.round(r.top)}`);
                }
              } else if (key === 'b3-home') {
                const heads = [...document.querySelectorAll('h1,h2,h3,div,span')].filter(e => e.childElementCount === 0 && (e.textContent ?? '').trim() === 'What is left') as HTMLElement[];
                out.push('leftheads:' + String(heads.length));
                const h = heads[0];
                if (h !== undefined) {
                  let card: HTMLElement = h;
                  while (card.parentElement !== null && !(card.parentElement.textContent ?? '').includes('Spent today')) card = card.parentElement;
                  out.push('card:' + card.tagName + '.' + String(card.className).slice(0, 40));
                  const mk = build_(html as string);
                  mk.style.cssText = 'padding:14px 16px;gap:8px;max-width:none;border:1px solid var(--border-soft);border-radius:var(--radius-panel);background:var(--panel,var(--surface))';
                  card.replaceChildren(mk);
                }
                railEntry(false);
              } else if (key === 'd2-new' || key === 'd3-picker') {
                const label = [...document.querySelectorAll('div,span,label,h2,h3,p')].find(e => e.childElementCount === 0 && (e.textContent ?? '').trim() === 'Runtime') as HTMLElement | undefined;
                out.push(`rtlabel:${label === undefined ? 'none' : label.parentElement?.tagName}`);
                if (label?.parentElement) {
                  const box = label.parentElement;
                  for (const kid of [...box.children]) if (kid !== label) kid.remove();
                  box.append(build_(html as string));
                }
              } else {
                // settings page: replace the box that holds Add runtime (as the first mock did)
                const add = [...document.querySelectorAll('button, a')].find(e => (e.textContent ?? '').trim() === 'Add runtime');
                let box = add as HTMLElement | null;
                while (box !== null && box.parentElement !== null && box.scrollHeight < 300) box = box.parentElement;
                out.push(`box:${box === null ? 'none' : `${box.tagName}.${String(box.className).slice(0, 50)}`}`);
                if (box !== null) {
                  box.setAttribute('data-mock', '');
                  box.replaceChildren(build_(html as string));
                  let up: HTMLElement | null = box;
                  while (up !== null) { up.scrollTop = 0; up = up.parentElement; }
                }
                if (key === 'c-logins') {
                  const links = [...document.querySelectorAll('a.fy-tab')].map(a => `${(a.textContent ?? '').trim()}=${a.getAttribute('href')}`).join(' ; ');
                  out.push(`rail:${links.slice(0, 700)}`);
                  for (const a2 of document.querySelectorAll('a.fy-tab')) { const w2 = document.createTreeWalker(a2, NodeFilter.SHOW_TEXT); for (let n2 = w2.nextNode(); n2 !== null; n2 = w2.nextNode()) if ((n2.nodeValue ?? '').trim() === 'Runtimes') n2.nodeValue = 'Logins'; }
                }
              }
              rename();
              void w;
              return out.join(' ## ');
            },
            [pic.key, markup, MOCK_CSS_ALL, BUILD, width] as const,
          );
          console.log(`WALK|mock|${mode}|${name}|${pic.key}|${where}|wide ${await page.evaluate(() => document.documentElement.scrollWidth)}`);
          await sleep(500);
          await page.screenshot({ path: `${SHOTS}/${mode}-${name}-${pic.key}.jpg`, type: 'jpeg', quality: 50 });
          if (pic.long === true && (width === 390 || pic.key === 'a-status')) {
            await page.setViewportSize({ width, height: 1600 });
            await sleep(500);
            await page.screenshot({ path: `${SHOTS}/${mode}-${name}-${pic.key}-long.jpg`, type: 'jpeg', quality: 50 });
            await page.setViewportSize({ width, height });
          }
        }
        await context.close();
      }
    }
    await world.stop();
  });
});
