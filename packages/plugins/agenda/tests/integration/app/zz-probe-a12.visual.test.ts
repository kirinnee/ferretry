import { it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'A12' });

for (const [width, height] of [
  [390, 844],
  [360, 640],
  [1280, 800],
] as const)
  it(`probe ${width}x${height}`, () =>
    scene.open({ width, height, scheme: 'light' }, async (page, run) => {
      await run.goto(`/?theme=${process.env.A12THEME ?? 'studio-light'}&item=5`);
      await page.waitForSelector('[data-item-overview]', { timeout: 45_000 }).catch(async () => {
        console.log('PROBE NO OVERVIEW', await page.evaluate(() => document.body.innerText.slice(0, 600)));
        throw new Error('no overview');
      });
      await settled(page);
      const counted = await page.evaluate(
        ({ above, below }) => {
          const limit = window.innerHeight - above - below;
          const panel = document.querySelector('[role="tabpanel"]');
          const spans: { top: number; bottom: number }[] = [];
          for (const block of panel?.querySelectorAll('p, li') ?? []) {
            const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
              if ((node.textContent ?? '').trim() === '') continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const rect of range.getClientRects()) if (rect.height > 0) spans.push({ top: rect.top, bottom: rect.bottom });
            }
          }
          spans.sort((a, b) => a.top - b.top);
          const lines: { top: number; bottom: number }[] = [];
          for (const span of spans) {
            const last = lines[lines.length - 1];
            if (last !== undefined && span.top < last.bottom - 3) last.bottom = Math.max(last.bottom, span.bottom);
            else lines.push({ ...span });
          }
          return { limit, all: lines.length, seen: lines.filter(line => line.bottom <= limit).length };
        },
        { above: 148, below: 176 },
      );
      const dom = await page.evaluate(() => {
        const out: string[] = [];
        for (const start of ['[data-item-overview]', '.fy-item__line', '[role="tablist"]', '[role="tabpanel"]']) {
          let node = document.querySelector(start) as Element | null;
          const chain: string[] = [];
          for (let depth = 0; node !== null && depth < 5; depth += 1) {
            const css = getComputedStyle(node);
            const box = node.getBoundingClientRect();
            chain.push(`${node.tagName.toLowerCase()}.${String(node.className).split(' ')[0]}[${Math.round(box.top)}-${Math.round(box.bottom)} d=${css.display} g=${css.rowGap} mt=${css.marginTop} mb=${css.marginBottom}]`);
            node = node.parentElement;
          }
          out.push(chain.join(' < '));
        }
        return out.join(' ## ');
      });
      for (let at = 0; at < dom.length; at += 340) console.log(`DOM ${width} ${dom.slice(at, at + 340)}`);
      const cardInfo = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-item-card]')].map(card => {
          const name = card.querySelector('.fy-item-card__name')?.getBoundingClientRect();
          const first = card.querySelector('p')?.getClientRects()[0];
          return [card.getAttribute('data-item-card'), card.scrollHeight > card.clientHeight + 1, Math.round(Number.parseFloat(getComputedStyle(card.querySelector('p') as Element).fontSize)), name === undefined ? null : [Math.round(name.top), Math.round(name.bottom)], first === undefined ? null : [Math.round(first.top), Math.round(first.bottom)], card.clientHeight, card.scrollHeight];
        }),
      );
      console.log(`CARDS ${JSON.stringify(cardInfo)}`);
      console.log(`LINES ${width}x${height} ${JSON.stringify(counted)}`);
      const info = await page.evaluate(() => {
        const rect = (selector: string) => {
          const found = document.querySelector(selector)?.getBoundingClientRect();
          return found === undefined ? null : { top: Math.round(found.top), bottom: Math.round(found.bottom), h: Math.round(found.height) };
        };
        const tree = (node: Element, depth: number): string[] =>
          depth > 4 ? [] : [`${'  '.repeat(depth)}${node.tagName.toLowerCase()}.${String(node.className).slice(0, 60)}`, ...[...node.children].slice(0, 12).flatMap(child => tree(child, depth + 1))];
        return {
          overview: rect('[data-item-overview]'),
          cards: [...document.querySelectorAll('[data-item-card]')].map(node => ({ name: node.getAttribute('data-item-card'), ...(() => { const r = node.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height) }; })() })),
          line: rect('.fy-item__line'),
          text: document.body.innerText.slice(0, 900),
          tree: tree(document.querySelector('.fy-main') as Element, 0).slice(0, 70),
        };
      });
      const { readFileSync } = await import('node:fs');
      await page.screenshot({ path: '/tmp/probe.jpg', type: 'jpeg', quality: 45, scale: 'css' });
      const b64 = readFileSync('/tmp/probe.jpg').toString('base64');
      const part = Number(process.env.A12PART ?? '0');
      for (let at = part * 45 * 370; at < Math.min(b64.length, (part + 1) * 45 * 370); at += 370)
        console.log(`PNG ${width}x${height} ${String(at / 370).padStart(5, '0')} ${b64.slice(at, at + 370)}`);
      console.log(`PNGTOTAL ${width}x${height} ${Math.ceil(b64.length / 370)}`);
      console.log(`PROBE ${width}x${height} ${JSON.stringify(info)}`);
    }),
  );
