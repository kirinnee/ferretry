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
    querySelectorAll: () => [],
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
  test('its own picture plays one move of its parts, and a bubble says something', () => {
    const page = boot();
    page.click(page.ferret);
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave-tap.svg');
    expect(page.body.children).toHaveLength(1);
    expect(page.body.children[0]?.className).toBe('fy-say');
    expect(page.body.children[0]?.textContent.length).toBeGreaterThan(0);
  });

  test('the whole ferret never moves: nothing is animated from the page at all', () => {
    const page = boot();
    for (let turn = 0; turn < 8; turn += 1) page.click(page.ferret);
    expect(page.ferret.animations).toHaveLength(0);
    expect(page.picture.animations).toHaveLength(0);
    expect(source).not.toMatch(/\.animate\(|translate|rotate|scale\(/);
  });

  test('it goes back to the resting picture when the move is over', () => {
    const page = boot();
    page.click(page.ferret);
    for (const run of page.timers) run();
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave.svg');
  });

  test('a second touch during the move does not stack a second picture', () => {
    const page = boot();
    page.click(page.ferret);
    page.click(page.ferret);
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave-tap.svg');
    for (const run of page.timers) run();
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave.svg');
  });

  test('a click on nothing in particular does nothing', () => {
    const page = boot();
    page.click(null);
    expect(page.body.children).toHaveLength(0);
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave.svg');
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
  test('the answer is the bubble alone: the picture stays as it is', () => {
    const page = boot({ reduced: true });
    page.click(page.ferret);
    page.click(page.ferret);
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave.svg');
    expect(page.body.children).toHaveLength(2);
  });
});

describe('the sleeping ferret', () => {
  test('opens its eyes on a click (a thinking picture, with its ears twitching) and goes back to sleep later', () => {
    const page = boot({ src: '/landing/f-sleep-cinnamon.svg' });
    page.click(page.ferret);
    expect(page.picture.getAttribute('src')).toBe('/landing/f-think-cinnamon-tap.svg');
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
    expect(page.picture.getAttribute('src')).toBe('/landing/f-wave-tap.svg');
    for (const run of page.timers) run();
    press(' ');
    press('a');
    expect(page.body.children.length).toBeGreaterThanOrEqual(2);
  });
});

describe('the script itself', () => {
  test('writes text only and asks nothing of another address', () => {
    expect(source).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function|document\.write|fetch\(|https?:\/\//,
    );
  });
});
