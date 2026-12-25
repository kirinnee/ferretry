/**
 * `public/landing/alive.js`: the ferrets on the front page and on the get-started page answer a click, a tap and (the big
 * one) Enter and Space. Like `launch-forward-script.test.ts` this runs the REAL FILE as a classic script with a small
 * hand-made `window` and `document` — the script reads only what is supplied here.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = readFileSync(join(import.meta.dir, '../../public/landing/alive.js'), 'utf8');

interface FakeEl {
  readonly tagName: string;
  readonly animations: unknown[][];
  readonly attrs: Map<string, string>;
  textContent: string;
  className: string;
  style: Record<string, string>;
  offsetWidth: number;
  readonly children: FakeEl[];
  parentNode: FakeEl | null;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
  [key: string]: unknown;
}

function el(tagName: string, init: Partial<FakeEl> = {}): FakeEl {
  const attrs = new Map<string, string>();
  const self: FakeEl = {
    tagName,
    animations: [],
    attrs,
    textContent: '',
    className: '',
    style: {},
    offsetWidth: 80,
    children: [],
    parentNode: null,
    setAttribute: (name: string, value: string) => void attrs.set(name, value),
    getAttribute: (name: string) => attrs.get(name) ?? null,
    getBoundingClientRect: () => ({ left: 100, top: 300, width: 120, height: 140 }),
    animate: (frames: unknown[]) => {
      self.animations.push(frames);
      return {};
    },
    closest: () => self,
    addEventListener: () => undefined,
    ...init,
  };
  return self;
}

function boot(options: { reduced?: boolean; src?: string } = {}) {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const timers: (() => void)[] = [];
  const body = el('BODY');
  body.appendChild = (child: FakeEl) => {
    body.children.push(child);
    child.parentNode = body;
  };
  body.removeChild = (child: FakeEl) => {
    body.children.splice(body.children.indexOf(child), 1);
    child.parentNode = null;
  };
  const picture = el('IMG', { src: undefined });
  picture.setAttribute('src', options.src ?? '/landing/f-wave.svg');
  const ferret = el('SPAN', { querySelector: () => picture });
  const big = el('SPAN', { querySelector: () => picture });
  const keys: ((event: unknown) => void)[] = [];
  big.addEventListener = (_name: string, run: (event: unknown) => void) => void keys.push(run);
  const document = {
    body,
    documentElement: { clientWidth: 1000 },
    addEventListener: (name: string, run: (event: unknown) => void) => {
      listeners[name] = [...(listeners[name] ?? []), run];
    },
    createElement: (tag: string) => el(tag.toUpperCase()),
    querySelector: (selector: string) => (selector === '.pop[data-big]' ? big : null),
  };
  const window = {
    scrollX: 0,
    scrollY: 0,
    matchMedia: () => ({ matches: options.reduced === true }),
    setTimeout: (run: () => void) => void timers.push(run),
  };
  new Function('window', 'document', 'Image', source)(window, document, class {});
  const click = (target: FakeEl | null) => {
    for (const run of listeners.click ?? []) run({ target: target ?? { closest: () => null } });
  };
  return { body, ferret, big, picture, keys, click, timers };
}

describe('a ferret answers a click', () => {
  test('it moves and says something in a bubble', () => {
    const page = boot();
    page.click(page.ferret);
    expect(page.ferret.animations).toHaveLength(1);
    expect(page.body.children).toHaveLength(1);
    expect(page.body.children[0]?.className).toBe('fy-say');
    expect(page.body.children[0]?.textContent.length).toBeGreaterThan(0);
  });

  test('the answers come in turns, each a different move', () => {
    const page = boot();
    for (let turn = 0; turn < 4; turn += 1) page.click(page.ferret);
    const shapes = new Set(page.ferret.animations.map(frames => JSON.stringify(frames)));
    expect(shapes.size).toBe(4);
  });

  test('only translate, rotate and nothing that lays out is moved', () => {
    const page = boot();
    for (let turn = 0; turn < 4; turn += 1) page.click(page.ferret);
    const properties = new Set(
      page.ferret.animations.flatMap(frames => (frames as object[]).flatMap(frame => Object.keys(frame))),
    );
    for (const name of properties) expect(['translate', 'rotate', 'easing', 'offset']).toContain(name);
  });

  test('a ferret never spins or tips over: no turn goes past a few degrees', () => {
    const page = boot();
    for (let turn = 0; turn < 8; turn += 1) page.click(page.ferret);
    const turns = page.ferret.animations.flatMap(frames =>
      (frames as { rotate?: string }[]).flatMap(frame =>
        frame.rotate === undefined ? [] : [Math.abs(Number.parseFloat(frame.rotate))],
      ),
    );
    expect(turns.length).toBeGreaterThan(0);
    expect(Math.max(...turns)).toBeLessThanOrEqual(4);
  });
  test('a click on nothing in particular does nothing', () => {
    const page = boot();
    page.click(null);
    expect(page.body.children).toHaveLength(0);
  });

  test('a bubble goes away by itself, and only a few stay at once', () => {
    const page = boot();
    for (let turn = 0; turn < 6; turn += 1) page.click(page.ferret);
    expect(page.body.children.length).toBeLessThanOrEqual(4);
    for (const run of page.timers) run();
    expect(page.body.children).toHaveLength(0);
  });
});

describe('under reduced motion', () => {
  test('the answer is the bubble alone: nothing moves', () => {
    const page = boot({ reduced: true });
    page.click(page.ferret);
    page.click(page.ferret);
    expect(page.ferret.animations).toHaveLength(0);
    expect(page.body.children).toHaveLength(2);
  });
});

describe('the sleeping ferret', () => {
  test('wakes on a click and goes back to sleep later', () => {
    const page = boot({ src: '/landing/f-sleep-cinnamon.svg' });
    page.click(page.ferret);
    expect(page.picture.getAttribute('src')).toBe('/landing/f-think-cinnamon.svg');
    for (const run of page.timers) run();
    expect(page.picture.getAttribute('src')).toBe('/landing/f-sleep-cinnamon.svg');
  });
});

describe('the big ferret by keyboard', () => {
  test('is a button that Enter and Space answer, and another key does not', () => {
    const page = boot();
    expect(page.big.getAttribute('role')).toBe('button');
    expect(page.big.getAttribute('tabindex')).toBe('0');
    expect(page.big.getAttribute('aria-label')).toBeTruthy();
    const press = (key: string) => page.keys[0]?.({ key, preventDefault: () => undefined });
    press('Enter');
    press(' ');
    press('a');
    expect(page.big.animations).toHaveLength(2);
  });
});

describe('the script itself', () => {
  test('writes text only and asks nothing of another address', () => {
    expect(source).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function|document\.write|fetch\(|https?:\/\//,
    );
  });
});
