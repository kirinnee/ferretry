/**
 * D7 STEP 1, ONLY MEASURING (throwaway): for each PLACE a text is drawn in, which references of ONE text (every kind once, `fixtures/d7-daemon.ts`) are
 * links, and what a press does. Real app, fake machine, Paint dark. Printed as `D7 <width> <place> ...` lines; nothing is asserted but that the page drew.
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const say = (line: string): void => {
  process.stdout.write(line);
  if (process.env.D7_OUT) appendFileSync(process.env.D7_OUT, line);
};

const sceneHost = visualScene({ entry: new URL('./fixtures/d7-scene.tsx', import.meta.url).pathname, shots: 'D7' });

const TOKENS: Record<string, string> = {
  agent: ':kai',
  file: '@src/guard.ts',
  task: '&F12',
  item: '^A60',
  topic: '#T40',
  project: '+docs-hub',
  skill: '/babysit-pr',
  terminal: '%terminal:dev',
  page: '%browser:app',
};

const PLACES: Record<string, string> = {
  chat: '/d/ws/ferrets/zoe/chat',
  'item-open': '/d/ws/agenda/zoe/A60',
  'item-answered': '/d/ws/agenda/zoe/A61',
  topic: '/d/ws/topic/A40',
  'topic-beside-chat': '/d/ws/ferrets/zoe/chat?topic=A40',
  task: '/d/ws/board/F12',
  'task-page': '/d/ws/task/F12',
  inbox: '/d/ws/agenda',
  home: '/d/ws',
};

const only = (process.env.D7_PLACES ?? '').split(',').filter(Boolean);
const widths = (process.env.D7_WIDTHS ?? '390,1440').split(',').map(Number);

for (const width of widths) {
  describe(`D7 at ${width}`, () => {
    for (const [place, path] of Object.entries(PLACES)) {
      if (only.length > 0 && !only.includes(place)) continue;
      it(`${place}`, () =>
        sceneHost.open({ width, scheme: 'dark' }, async (page, run) => {
          const url = `${path}${path.includes('?') ? '&' : '?'}theme=watercolour-dark&style=paint`;
          const load = async () => {
            await run.goto(url);
            await page.waitForTimeout(3500);
            await settled(page, { within: 30_000 }).catch(() => undefined);
          };
          await load();
          const survey = await page.evaluate(tokens => {
            const refs = [...document.querySelectorAll('[data-fy-reference]')].map(el => ({
              ident: el.getAttribute('data-fy-reference') ?? '',
              text: (el.textContent ?? '').trim().slice(0, 40),
              tag: el.tagName.toLowerCase(),
              href: el.getAttribute('href'),
              closed: el.hasAttribute('data-fy-reference-closed'),
              under: (() => {
                const box = el.getBoundingClientRect();
                if (box.width === 0) return 'hidden';
                const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                return top !== null && (el === top || el.contains(top)) ? 'visible' : 'covered';
              })(),
            }));
            const body = document.body.innerText;
            const drawn = ['guard.ts', 'F12', 'A60', 'T40', 'docs-hub', 'babysit-pr', 'dev', 'kai'].filter(word => body.includes(word));
            const prose = Object.entries(tokens).filter(([, token]) => {
              const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
                if ((node.textContent ?? '').includes(token) && node.parentElement?.closest('[data-fy-reference]') === null) return true;
              return false;
            });
            return { refs, proseKinds: prose.map(([kind]) => kind), drawn, sawWords: true, unanswered: [...new Set((window as unknown as { __fakeRequests: string[] }).__fakeRequests)], headings: [...document.querySelectorAll('h1,h2')].map(h => (h.textContent ?? '').trim().slice(0, 30)).slice(0, 6), where: location.pathname };
          }, TOKENS);
          say(`D7 ${width} ${place} linked=${survey.refs.map(r => `${r.ident.split(':')[0]}/${r.tag}/${r.under}${r.closed ? '/closed' : ''}`).join(',')} prose=${JSON.stringify(survey.proseKinds)} drawn=${JSON.stringify(survey.drawn)} headings=${JSON.stringify(survey.headings)} unanswered=${JSON.stringify(survey.unanswered)}\n`);
          if (process.env.D7_SHOTS === '1') await run.shot(page, `${width}-${place}-load`);
          const count = process.env.D7_NOPRESS === '1' ? 0 : survey.refs.length;
          for (let index = 0; index < count; index += 1) {
            if (index > 0) await load();
            const before = await page.evaluate(() => location.pathname + location.search);
            const probe = await page.evaluate((i: number) => {
              const el = document.querySelectorAll('[data-fy-reference]')[i] as HTMLElement | undefined;
              if (el === undefined) return null;
              el.scrollIntoView({ block: 'center' });
              const box = el.getBoundingClientRect();
              return { x: box.left + box.width / 2, y: box.top + box.height / 2, text: (el.textContent ?? '').trim().slice(0, 30) };
            }, index);
            if (probe === null) continue;
            await page.mouse.click(probe.x, probe.y);
            await page.waitForTimeout(900);
            const after = await page.evaluate(() => {
              const all = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')];
              const name = (tab: Element) => (tab.textContent ?? '').trim().slice(0, 24);
              const tabs = all.filter(tab => tab.closest('[role="dialog"]') === null).map(name).filter(Boolean);
              const tabsIn = all.filter(tab => tab.closest('[role="dialog"]') !== null).map(name).filter(Boolean);
              const dialog = document.querySelector('[role="dialog"]');
              return {
                where: location.pathname + location.search,
                tabs,
                tabsIn,
                dialog: dialog === null ? null : (dialog.getAttribute('aria-label') ?? (dialog.textContent ?? '').trim().slice(0, 40)),
                heading: (document.querySelector('main h1, [data-slot="main"] h1, h1')?.textContent ?? '').trim().slice(0, 40),
              };
            });
            say(`D7 ${width} ${place} press[${index}] ${survey.refs[index]?.ident ?? ''} "${probe.text}" before=${before} -> ${JSON.stringify(after)}\n`);
            if (process.env.D7_SHOTS === '1') await run.shot(page, `${width}-${place}-${index}`);
          }
          expect(page.url().length > 0, `${place}: the page drew`).toBe(true);
        }));
    }
  });
}
