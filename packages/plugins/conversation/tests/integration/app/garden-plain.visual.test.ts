/** THROWAWAY (never merged): runs a face file's code with a tiny stand-in for the words and draws its HTML + CSS in Chrome, for pictures. */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(120_000);
const SHOTS = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/face-plain-shots';
const FILE = process.env.FY_FACE_FILE ?? resolve(import.meta.dir, 'fixtures/cheap-garden.html');
let browser: Browser;

const NAMES = ['Wren', 'Otter', 'Pip', 'Moss', 'Juniper', 'Basil', 'Clover', 'Sage', 'Fern', 'Hazel'];
const STATES = ['working', 'needs-you', 'idle', 'waits', 'starting', 'stopped', 'working', 'idle'] as const;
const ferrets = (n: number) =>
  Array.from({ length: n }, (_u, at) => ({
    asks: 0,
    harness: 'claude',
    id: at + 1,
    minutes: (at * 7) % 50,
    name: at < NAMES.length ? (NAMES[at] as string) : `Ferret ${at + 1}`,
    state: STATES[at % STATES.length] as string,
  }));
const TOKENS = {
  light: '--fg:#1d1d1f;--fg-soft:#3a3a3f;--muted:#6b6b73;--faint:#a0a0a8;--bg:#fbfbfc;--surface:#ffffff;--surface-2:#f1f1f4;--border:#d6d6dc;--accent:#4f46e5;--ok:#1f8f4e;--warn:#c2570c;--err:#b3261e',
  dark: '--fg:#ececf1;--fg-soft:#c4c4cc;--muted:#9a9aa5;--faint:#6a6a75;--bg:#15161a;--surface:#1f2026;--surface-2:#2a2b33;--border:#3a3b45;--accent:#8b83ff;--ok:#4cc38a;--warn:#f0a35c;--err:#ff7b72',
};

beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(SHOTS, { recursive: true });
}, 120_000);

it('draws the face at every size', async () => {
  const text = await readFile(FILE, 'utf8');
  const css = /<style>([\s\S]*?)<\/style>/u.exec(text)?.[1] ?? '';
  const code = /<script type="fy\/face">([\s\S]*?)<\/script>/u.exec(text)?.[1] ?? '';
  const cells: [number, number, number, boolean][] = [];
  for (const n of [0, 3, 12, 40]) cells.push([n, 390, 640, true], [n, 1280, 720, true]);
  cells.push([12, 390, 640, false], [12, 1280, 720, false], [3, 390, 640, false]);
  const lines: string[] = [];
  for (const [n, w, h, dark] of cells) {
    let draw: (world: unknown) => string = () => '';
    const store = new Map<string, unknown>();
    const words = {
      face: (fn: typeof draw) => {
        draw = fn;
      },
      state: (name: string, start: unknown) => [
        store.has(name) ? store.get(name) : start,
        (next: unknown) => store.set(name, typeof next === 'function' ? (next as (x: unknown) => unknown)(store.get(name) ?? start) : next),
      ],
      every: () => {},
      glide: (_name: string, target: number) => target,
      steady: (t: string) => {
        let a = 7;
        for (const c of t) a = (a * 31 + c.charCodeAt(0)) % 100003;
        return (a % 1000) / 1000;
      },
      tap: () => {},
      key: () => {},
      open: () => {},
      close: () => {},
      go: () => {},
    };
    new Function(...Object.keys(words), code)(...Object.values(words));
    const list = ferrets(n);
    const out = draw({ dark, ferrets: list, height: h, needsYou: list.filter(f => f.state === 'needs-you').length, phone: w < 600, still: false, width: w });
    const page = await browser.newPage({ viewport: { height: h, width: w } });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>:root{${dark ? TOKENS.dark : TOKENS.light}}html,body{margin:0;height:100%;font:14px system-ui,sans-serif;background:var(--bg);color:var(--fg)}</style><style>${css}</style></head><body>${out}</body></html>`);
    await Bun.sleep(900);
    const name = `garden-${n}-${w}-${dark ? 'dark' : 'light'}`;
    await page.screenshot({ fullPage: true, path: join(SHOTS, `${name}.png`) });
    const count = await page.evaluate(() => document.querySelectorAll('*').length);
    lines.push(`${name}: elements=${count} html=${out.length} errors=${errors.length}`);
    await page.close();
  }
  console.log(`GARDEN PLAIN\n${lines.join('\n')}`);
  expect(lines.length).toBe(cells.length);
});
