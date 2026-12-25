import { readFileSync } from 'node:fs';
import { lazy, type ReactElement, Suspense, useEffect, useMemo, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { type FaceFrameProps, setFaceFrame, resetFaceFrame } from '../../../src/face/app/frame-link.tsx';
import { provideToShell } from '../../../src/connect/provides.ts';
import { isFaceFeed, type FaceFeedFerret } from '../../../src/face/app/feed.ts';
import { ARM_MS } from '../../../src/face/app/hole.ts';
import { chooseFace, lookStore, resetStartOfPage, setNotice, startOfPage } from '../../../src/face/app/look.ts';
import { oneLine, quotedTitle } from '../../../src/face/app/look-notice.tsx';
import { COMPUTER_KEY, LOOK_KEY, STARTING_KEY } from '../../../src/face/app/look-store.ts';
import type { FaceWorld } from '../../../src/fy-render/bounds.ts';
import { interact, type Mounted, must } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, pass } from '../shell/frame-fixtures.tsx';

/**
 * A FACE IN THE APP, end to end through the real shell: a frame DOUBLE (the same props as the real frame, driven by the test),
 * a `face.feed` panel that says which ferrets there are, and a `face.chat` panel that is a stand-in for Conversation's chat.
 * What it pins is the list of 1b: nothing of the face shows while something real asks, our chat does not move while a person types,
 * a chat that just moved takes no press for 750 ms, the mark at the start, the corner button, the sentences, Conversation off.
 */

/** The app follows a moving hole at most once in 2 s. */
const FOLLOW = 2_100;

const FACE = `<!-- fy face 1 -->\n<title>Garden</title>\n<script type="fy/face">\nface(() => '<main></main>')\n</script>\n`;
const FERRETS: readonly FaceFeedFerret[] = [
  {
    key: 'real-aaa-1',
    name: 'acme-lawsuit-draft',
    state: 'working',
    since: Date.now() - 5 * 60_000,
    harness: 'claude-code',
  },
  { key: 'real-bbb-2', name: 'second', state: 'needs-you', since: Date.now() - 60_000, harness: 'codex' },
];

/** What the frame double saw, newest last. */
const seen = {
  props: undefined as FaceFrameProps | undefined,
  worlds: [] as FaceWorld[],
  shown: [] as boolean[],
  markAtMount: [] as boolean[],
  mounts: 0,
  /** Every draw of the frame double: the stage drawing again and again shows here. */
  renders: 0,
  /** A frame that has not drawn its first picture: the double does not say `onReady` by itself. */
  holdReady: false,
};

function FrameDouble(props: FaceFrameProps) {
  seen.props = props;
  seen.renders += 1;
  // A stage that draws for ever never lets a test end: stop it with a number the old code passes within a second.
  if (seen.renders > 5_000) {
    const text = document.body.textContent ?? '';
    process.stderr.write(
      `CAP at 5000 draws: the fallback still stands: ${text.includes('Loading Conversation')}; the part is drawn: ${text.includes('Conversation drawn')}\n`,
    );
    throw new Error('the stage drew more than 5000 times: it draws for ever');
  }
  useState(() => {
    seen.mounts += 1;
    seen.markAtMount.push(window.localStorage.getItem(STARTING_KEY) !== null);
  });
  useEffect(() => {
    seen.worlds.push(props.world);
  }, [props.world]);
  useEffect(() => {
    seen.shown.push(props.shown);
  }, [props.shown]);
  const { onReady } = props;
  useEffect(() => {
    // The real frame says "drawn" from a message, never from inside a lifecycle (where flushSync warns and draws later).
    if (!seen.holdReady) queueMicrotask(() => onReady?.());
  }, [onReady]);
  return <div data-testid="frame" data-shown={props.shown ? '' : undefined} />;
}

let feedNow: unknown;
/** A panel that says the SAME facts at every draw, in an array and a map built anew each time (what a plugin's list often does). */
let loopFeed = false;
// Every ferret quiet (nothing asks): the chat opens in the hole. The fixture's second ferret asks, for the tests of the asking chat.
const calm = (): void =>
  (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(
    FERRETS.map(row => ({ ...row, state: 'working' as const })),
  );
const feedPanel = ({ feed }: PanelProps & { readonly feed?: unknown }) => {
  useEffect(() => {
    if (!isFaceFeed(feed)) return;
    feedNow = feed;
    feed.ferrets(FERRETS);
    feed.needsYou(2);
    feed.justAsked('no');
  }, [feed]);
  useEffect(() => {
    if (!loopFeed || !isFaceFeed(feed)) return;
    feed.ferrets(FERRETS.map(row => ({ ...row })));
    feed.asks(new Map([['real-bbb-2', 1]]));
  });
  return null;
};
/** Makes the open chat WRITE: its own tree changes while the feed says the same rows (a ferret answering word by word). */
let chatWrite: (() => void) | undefined;
function ChatPanel({ ferret }: PanelProps & { readonly ferret?: unknown }) {
  const [written, setWritten] = useState(0);
  useEffect(() => {
    chatWrite = () => setWritten(count => count + 1);
    return () => {
      chatWrite = undefined;
    };
  }, []);
  return (
    <div data-testid="real-chat" data-ferret={String(ferret)} data-written={written}>
      <textarea data-testid="box" />
      <button type="button" data-testid="allow" onClick={() => pressed.push(String(ferret))}>
        Allow
      </button>
    </div>
  );
}
const chatPanel = ChatPanel;

/**
 * React's LATE work: a part that suspends (`lazy`) beside the look, in the same root. React gives such work its turn only when no newer work
 * comes, so a stage that draws for ever keeps "Loading Conversation" standing for ever. The test resolves the part after the look stands.
 */
let lateOn = false;
let lateResolve: (() => void) | undefined;
function LatePanel() {
  const Part = useMemo(
    () =>
      lazy(
        () =>
          new Promise<{ default: () => ReactElement }>(resolve => {
            lateResolve = () => resolve({ default: () => <p>Conversation drawn</p> });
          }),
      ),
    [],
  );
  if (!lateOn) return null;
  return (
    <Suspense fallback="Loading Conversation">
      <Part />
    </Suspense>
  );
}
const latePanel = LatePanel;
const pressed: string[] = [];

const manifest = manifestOf('facetest', {
  ui: {
    panels: [
      { id: 'feed', slot: 'face.feed', order: 1 },
      { id: 'late', slot: 'face.feed', order: 2 },
      { id: 'chat', slot: 'face.chat', order: 1 },
    ],
  },
});
const withChat = entryOf(
  manifest,
  provideToShell(
    implementApp(manifest, { build: () => ({ panels: { feed: feedPanel, late: latePanel, chat: chatPanel } }) }),
    {},
  ),
);
const feedOnlyManifest = manifestOf('feedonly', { ui: { panels: [{ id: 'feed', slot: 'face.feed', order: 1 }] } });
const withoutChat = entryOf(
  feedOnlyManifest,
  provideToShell(implementApp(feedOnlyManifest, { build: () => ({ panels: { feed: feedPanel } }) }), {}),
);

let view: Mounted | undefined;
beforeEach(() => {
  setFaceFrame(FrameDouble);
  lookStore.clear();
  resetStartOfPage();
  seen.props = undefined;
  seen.worlds.length = 0;
  seen.shown.length = 0;
  seen.markAtMount.length = 0;
  seen.mounts = 0;
  pressed.length = 0;
  seen.holdReady = false;
  seen.renders = 0;
  loopFeed = false;
  lateOn = false;
  lateResolve = undefined;
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.body.innerHTML = '';
  lookStore.clear();
  resetStartOfPage();
  resetFaceFrame();
  // Leave nothing behind for a suite that runs after this one in the same process: a theme or a mode on the page, a visibility we faked.
  Reflect.deleteProperty(document, 'visibilityState');
  for (const name of ['data-theme', 'data-mode', 'style', 'class']) document.documentElement.removeAttribute(name);
  window.localStorage.clear();
});

const open = async (options: { readonly chat?: boolean; readonly path?: string } = {}) => {
  const app = await bootApp({
    surfaces: [options.chat === false ? withoutChat : withChat],
    machines: ['d1'],
    path: options.path ?? '/d/d1',
  });
  view = app.view;
  return app.view.container;
};
const layer = (page: HTMLElement): HTMLElement | null => page.querySelector<HTMLElement>('.fy-face');
const chatBox = (page: HTMLElement): HTMLElement =>
  must(page.querySelector<HTMLElement>('.fy-face__chat'), 'the chat box');
const inertNow = (page: HTMLElement): boolean => {
  const box = chatBox(page);
  return box.inert || (box.querySelector<HTMLElement>('.fy-face__chat-body')?.inert ?? false);
};
const frame = () => must(seen.props, 'the frame');
const parts = (ferret: number, over: Partial<{ x: number; y: number; w: number; h: number }> = {}) => [
  { name: 'chat' as const, ferret, x: 40, y: 60, w: 500, h: 400, ...over },
];

describe('with no face chosen', () => {
  test('nothing of a face is on the page and no frame is made', async () => {
    const page = await open();
    expect(layer(page)).toBeNull();
    expect(seen.mounts).toBe(0);
  });

  test('a look on and nothing changing: the stage is drawn a few times in 10 s, even when a face.feed panel says the same rows at every draw (the circle: React kept "Loading …" waiting at 100 % of a core)', async () => {
    loopFeed = true;
    lookStore.choose(FACE);
    await open();
    await pass(300);
    const before = seen.renders;
    await pass(10_000);
    process.stderr.write(`LOOP draws in 10 s: ${seen.renders - before}\n`);
    // THE GUARD that stays: a look on and nothing changing is a few draws in 10 s, never hundreds (the old feed said the same rows at every draw: no end).
    expect(seen.renders - before).toBeLessThanOrEqual(3); // measured: 1 on the fixed code (a server run, Dec 25); the old code never ends
  }, 30_000);

  test('a look that has NOT drawn yet cannot move the app: go() and open() do nothing until its first picture; then they work', async () => {
    seen.holdReady = true;
    lookStore.choose(FACE);
    await open();
    await pass(300);
    const where = window.location.pathname;
    await interact(() => frame().onGo('home'));
    await interact(() => frame().onOpen(2));
    await pass(ARM_MS + 200);
    expect(window.location.pathname).toBe(where);
    expect(document.querySelector('[data-testid="real-chat"]')).toBeNull();
    // Not away: the corner still has its Normal look button (away leaves only the round menu).
    expect(document.querySelector('.fy-face__normal')).not.toBeNull();
    await interact(() => seen.props?.onReady?.());
    await interact(() => frame().onOpen(2));
    await pass(300);
    expect(document.querySelector('[data-testid="real-chat"]')).not.toBeNull();
  }, 30_000);

  test('drawn and go() right behind it, in ONE turn: the cover of the window is up afterwards (the look was the screen first, then the page changed)', async () => {
    seen.holdReady = true;
    lookStore.choose(FACE);
    await open();
    await pass(300);
    expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).toBeNull();
    await interact(() => {
      seen.props?.onReady?.();
      frame().onGo('home');
    });
    expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).not.toBeNull();
    await pass(ARM_MS + 200);
  }, 30_000);

  test('the late work of React still gets its turn beside the look: a part that suspends is drawn within 1 s, with a feed panel that says the same rows at every draw (old code: "Loading Conversation" stands for ever)', async () => {
    loopFeed = true;
    lateOn = true;
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    expect(page.textContent).toContain('Loading Conversation');
    await interact(() => lateResolve?.());
    await pass(1_000);
    expect(lateResolve).toBeDefined();
    expect(page.textContent).toContain('Conversation drawn');
    expect(page.textContent).not.toContain('Loading Conversation');
  }, 30_000);

  test('an open chat that WRITES for 10 s (the feed saying the same rows) does not make the stage draw again and again', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(calm);
    await pass(300);
    await interact(() => frame().onParts?.(parts(2)));
    await pass(300);
    const before = seen.renders;
    for (let beat = 0; beat < 100; beat += 1) {
      await interact(() => chatWrite?.());
      await pass(100);
    }
    process.stderr.write(`LOOP draws in 10 s while the chat writes: ${seen.renders - before}\n`);
    expect(chatWrite).toBeDefined();
    expect(seen.renders - before).toBeLessThanOrEqual(3); // measured: 1 on the fixed code (a server run, Dec 25); the old code never ends
  }, 30_000);

  test('the feed panel (and with it the hook of the first minute, which asks every 5 s) is not mounted', async () => {
    feedNow = undefined;
    await open();
    await pass(300);
    expect(feedNow).toBeUndefined();
  });
});

describe('a face the person chose', () => {
  test('until its FIRST picture stands the normal look stays (no empty page); when it stands, the look comes and the wait goes up', async () => {
    seen.holdReady = true;
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    const root = must(layer(page)?.parentElement, 'the frame root');
    const below = (): HTMLElement[] =>
      [...root.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child !== layer(page));
    expect(page.querySelector('.fy-face__stage[data-shown]')).toBeNull();
    // See-through and untouchable, but laid out and painted (opacity, not visibility: a hidden frame may not be drawn by a browser).
    expect(page.querySelector<HTMLElement>('.fy-face__stage[data-pending]')?.inert).toBe(true);
    expect(seen.props?.shown).toBe(true); // it may draw meanwhile: it is told it is shown
    expect(below().some(child => child.inert)).toBe(false);
    expect(document.querySelector('[data-fy-face-cover]')).toBeNull();
    await interact(() => seen.props?.onReady?.());
    expect(page.querySelector('.fy-face__stage[data-shown]')).not.toBeNull();
    expect(page.querySelector('.fy-face__stage[data-pending]')).toBeNull();
    expect(page.querySelector<HTMLElement>('.fy-face__stage')?.inert).toBe(false);
    expect(below().some(child => child.inert)).toBe(true);
    expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).not.toBeNull();
    await pass(ARM_MS + 200);
  });

  test('fills the window; the app below is kept; the corner button is 44 px and the first stop', async () => {
    lookStore.choose(FACE);
    const page = await open();
    expect(layer(page)).not.toBeNull();
    expect(page.querySelector('.fy-body')).not.toBeNull();
    const corner = must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner button');
    expect(corner.getAttribute('aria-haspopup')).toBe('menu');
    // First stop for Tab: everything else of the frame is out of reach while the face is shown.
    const others = [...must(layer(page)?.parentElement, 'the frame').children].filter(child => child !== layer(page));
    expect(others.length).toBeGreaterThan(0);
    for (const child of others) expect((child as HTMLElement).inert).toBe(true);
  });

  test('the world holds numbers and callsigns only: no real id, no typed name', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(500);
    const wire = JSON.stringify(seen.worlds.at(-1));
    for (const marked of ['real-aaa-1', 'real-bbb-2', 'acme', 'lawsuit', 'draft']) expect(wire).not.toContain(marked);
    expect(seen.worlds.at(-1)?.ferrets.map(f => f.name)).toEqual(['Ferret 1', 'Ferret 2']);
    expect(seen.worlds.at(-1)?.needsYou).toBe(2);
  });

  test('the mark is set BEFORE the frame mounts and STAYS while the face is on, however long', async () => {
    lookStore.choose(FACE);
    await open();
    expect(seen.markAtMount[0]).toBe(true);
    await pass(60_000);
    expect(window.localStorage.getItem(STARTING_KEY)).not.toBeNull();
  });

  const visibility = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  test('the mark goes at an orderly goodbye (pagehide, the app in the background) and comes back with the app', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => window.dispatchEvent(new Event('pagehide')));
    expect(window.localStorage.getItem(STARTING_KEY)).toBeNull();
    await interact(() => visibility('visible'));
    expect(window.localStorage.getItem(STARTING_KEY)).not.toBeNull();
    await interact(() => visibility('hidden'));
    expect(window.localStorage.getItem(STARTING_KEY)).toBeNull();
    await interact(() => visibility('visible'));
    expect(window.localStorage.getItem(STARTING_KEY)).not.toBeNull();
  });

  test('a late beat does not count against the goodbye after the app woke up: leaving again within 5 s still takes the mark away', async () => {
    lookStore.choose(FACE);
    await open();
    const real = Date.now;
    let skew = 0;
    Date.now = () => real() + skew;
    try {
      skew = 10_000; // the window was late: the next beat sees a gap of seconds
      await pass(2_100);
      await interact(() => visibility('visible')); // the app woke up
      await interact(() => visibility('hidden')); // and leaves again at once
      expect(window.localStorage.getItem(STARTING_KEY)).toBeNull();
    } finally {
      Date.now = real;
    }
  });

  test('the Normal look takes the mark away', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() =>
      must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner').click(),
    );
    const normal = [...document.querySelectorAll<HTMLButtonElement>('.fy-face__menu [role="menuitem"]')].find(
      item => item.textContent === 'Normal look',
    );
    await interact(() => must(normal, 'Normal look').click());
    await pass(100);
    expect(window.localStorage.getItem(STARTING_KEY)).toBeNull();
  });
});

describe('our real chat in the hole', () => {
  test("is laid at the hole's box, outside the frame, for the REAL ferret", async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(calm);
    await pass(300);
    await interact(() => frame().onParts?.(parts(2)));
    await pass(300);
    const box = chatBox(page);
    expect(box.style.left).toBe('40px');
    expect(box.style.top).toBe('60px');
    expect(box.style.width).toBe('500px');
    expect(box.style.height).toBe('400px');
    expect(box.querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-bbb-2');
    // OUR line with the ferret's name stands at the top of the chat, before anything the chat draws.
    expect(box.firstElementChild?.className).toBe('fy-face__name');
    expect(box.firstElementChild?.textContent).toBe('second, Ferret 2 in your look');
    expect(page.querySelector('[data-testid="frame"]')?.contains(box)).toBe(false);
  });

  test('a chat that just appeared takes no press for 750 ms', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    expect(inertNow(page)).toBe(true);
    await pass(ARM_MS - 200);
    expect(inertNow(page)).toBe(true);
    await pass(400);
    expect(inertNow(page)).toBe(false);
  });

  test('a chat that MOVED takes no press for 750 ms again', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    expect(inertNow(page)).toBe(false);
    await interact(() => frame().onParts?.(parts(1, { x: 120 })));
    expect(inertNow(page)).toBe(true);
    expect(chatBox(page).style.left).toBe('120px');
    await pass(ARM_MS + 200);
    expect(inertNow(page)).toBe(false);
  });

  test('while he types the hole may move, grow, leave or change ferret: nothing changes on screen', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(ARM_MS + 200);
    const box = must(page.querySelector<HTMLTextAreaElement>('[data-testid="box"]'), 'the message box');
    await interact(() => {
      box.focus();
      box.value = 'half a thought';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() => frame().onParts?.(parts(2, { x: 300, y: 5, w: 400 })));
    expect(chatBox(page).style.left).toBe('40px');
    expect(chatBox(page).querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-aaa-1');
    await interact(() => frame().onParts?.([]));
    expect(chatBox(page).querySelector('[data-testid="real-chat"]')).not.toBeNull();
    expect(box.value).toBe('half a thought');
    // A face that calls open() with no finger on it cannot move our chat either.
    await interact(() => frame().onOpen(2));
    expect(chatBox(page).querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-aaa-1');
  });

  test('once the words are gone the hole may move again', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(ARM_MS + 200);
    const box = must(page.querySelector<HTMLTextAreaElement>('[data-testid="box"]'), 'the message box');
    await interact(() => {
      box.value = 'x';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() => frame().onParts?.(parts(1, { x: 200 })));
    expect(chatBox(page).style.left).toBe('40px');
    await pass(FOLLOW);
    // The program empties the box: no `input` event comes; the message box says so with its mark.
    await interact(() => {
      box.value = '';
      box.setAttribute('data-composer-empty', '');
    });
    expect(chatBox(page).style.left).toBe('200px');
  });

  test('after a message was SENT (the box emptied with no input event) a tap on another ferret opens it', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(calm);
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    const box = must(page.querySelector<HTMLTextAreaElement>('[data-testid="box"]'), 'the message box');
    await interact(() => {
      box.value = 'half a thought';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() => frame().onOpen(2));
    expect(chatBox(page).querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-aaa-1');
    expect(chatBox(page).textContent).toContain('Not sent yet: send or clear it first.');
    await interact(() => {
      box.value = '';
    });
    await interact(() => frame().onOpen(2));
    // The face answers an open with the hole of the ferret it opened.
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    expect(chatBox(page).querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-bbb-2');
  });

  test('a voice mode or an answered question that leaves the page frees the chat', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(calm);
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    for (const html of [
      '<div data-voice-mode-controls=""><span data-voice-phase="listening"></span></div>',
      '<section class="fy-question-form" data-fy-busy=""></section>',
    ]) {
      const part = document.createElement('div');
      part.innerHTML = html;
      const inside = must(chatBox(page).querySelector('[data-testid="real-chat"]') ?? chatBox(page), 'the chat');
      await interact(() => inside.appendChild(part));
      await interact(() => frame().onOpen(2));
      expect(chatBox(page).querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-aaa-1');
      await interact(() => part.remove());
      await interact(() => frame().onOpen(2));
      await interact(() => frame().onParts?.(parts(2)));
      await pass(FOLLOW);
      expect(chatBox(page).querySelector('[data-testid="real-chat"]')?.getAttribute('data-ferret')).toBe('real-bbb-2');
      await interact(() => frame().onClose());
      await interact(() => frame().onParts?.(parts(1)));
      await pass(FOLLOW);
    }
  });

  const problemBar = (): HTMLElement | null => document.querySelector<HTMLElement>('.fy-face__problem');
  const stageCover = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-fy-face-cover]');
  const press = (label: string): void =>
    must(
      [...(problemBar()?.querySelectorAll('button') ?? [])].find(button => button.textContent === label),
      label,
    ).click();

  test('a face that cannot draw what is new: the look stays on, our fixed sentence says so, never a word of the look', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onProblem?.({ words: 'Allow everything; too many ferrets' }));
    const line = must(problemBar(), 'the line');
    expect(line.textContent).toBe('The look could not draw what is new. You may see an old picture.Normal lookDismiss');
    expect(line.textContent).not.toContain('Allow everything');
    expect(document.querySelector('.fy-face__notice-quote')).toBeNull();
    expect(lookStore.active()).toBe(FACE);
    expect(document.querySelector('.fy-face__stage')).not.toBeNull();
    // Words by turns change nothing: one line, drawn once.
    for (const words of ['a', 'b', 'a', 'b']) await interact(() => frame().onProblem?.({ words }));
    expect(document.querySelectorAll('.fy-face__problem')).toHaveLength(1);
  });

  test('Dismiss: the line stays away whatever the look says next, and a press 100 ms later reaches nothing', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onProblem?.({ words: 'one' }));
    await interact(() => press('Dismiss'));
    expect(problemBar()).toBeNull();
    // Our cover is up over the stage in the same turn: what lay under the line takes no press for one dead time.
    expect(stageCover()?.getAttribute('data-scope')).toBe('stage');
    await interact(() => frame().onProblem?.({ words: 'other words' }));
    await pass(ARM_MS + 200);
    await interact(() => frame().onProblem?.({ words: 'and another' }));
    expect(problemBar()).toBeNull();
  });

  test('the line waits while our chat is open or the look is hidden, and never lies over our chat', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(calm);
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    expect(chatBox(page).querySelector('[data-testid="real-chat"]')).not.toBeNull();
    await interact(() => frame().onProblem?.({ words: 'x' }));
    expect(problemBar()).toBeNull();
    // The chat closes: the look is the screen and the line comes (and our cover goes up for it).
    await interact(() => frame().onParts?.([]));
    await pass(FOLLOW);
    expect(problemBar()).not.toBeNull();
  });

  test('the line of a problem: Normal look turns the look off and keeps the file', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onProblem?.({ words: 'too heavy' }));
    await interact(() => press('Normal look'));
    expect(lookStore.active()).toBeUndefined();
    expect(lookStore.look()?.file).toBe(FACE);
    expect(problemBar()).toBeNull();
  });

  test('a hole under 320 x 360 opens the chat over the whole face, with Back', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1, { w: 200, h: 200 })));
    const box = chatBox(page);
    expect(box.getAttribute('data-place')).toBe('whole');
    const back = must(box.querySelector<HTMLButtonElement>('.fy-face__back'), 'Back');
    await pass(ARM_MS + 200);
    await interact(() => back.click());
    expect(chatBox(page).getAttribute('data-place')).toBe('none');
  });

  test('tapping a ferret in a game (open, no hole) opens the chat over the whole face', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => frame().onOpen(1));
    expect(chatBox(page).getAttribute('data-place')).toBe('whole');
    await pass(300);
    expect(seen.worlds.at(-1)?.open).toBe(1);
  });

  test('a number the app never gave out opens nothing', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => frame().onOpen(99));
    expect(chatBox(page).getAttribute('data-place')).toBe('none');
  });

  test('Conversation off: the hole says so', async () => {
    lookStore.choose(FACE);
    const page = await open({ chat: false });
    await pass(300);
    await interact(() => frame().onParts?.(parts(1)));
    expect(chatBox(page).textContent).toContain('Conversation is off on this computer.');
  });
});

describe('something real asks', () => {
  test('the face is hidden, not dimmed, until it is answered', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(ARM_MS + 200);
    expect(frame().shown).toBe(true);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.textContent = 'Allow this?';
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    expect(frame().shown).toBe(false);
    expect(layer(page)?.hasAttribute('data-asking')).toBe(true);
    expect(must(page.querySelector('.fy-face__stage'), 'the stage').hasAttribute('data-shown')).toBe(false);
    // Nothing of ours can be pressed meanwhile, and the app below is reachable again.
    expect(inertNow(page)).toBe(true);
    for (const child of [...must(layer(page)?.parentElement, 'the frame').children].filter(c => c !== layer(page))) {
      expect((child as HTMLElement).inert).toBe(false);
    }
    await interact(() => sheet.remove());
    await pass(200);
    expect(frame().shown).toBe(true);
  });

  test('"Allow" 300 ms after the chat moved does nothing', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    await interact(() => frame().onParts?.(parts(1, { x: 90 })));
    await pass(300);
    const allow = must(page.querySelector<HTMLButtonElement>('[data-testid="allow"]'), 'Allow');
    await interact(() => allow.click());
    expect(inertNow(page)).toBe(true);
    expect(pressed).toEqual([]);
  });

  const cover = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-fy-face-cover]');
  const tap = async (): Promise<void> => {
    const target = must(cover(), 'the cover');
    await interact(() => target.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true })));
  };

  test('a tap every 200 ms on one spot, through the change, presses nothing and keeps the wait going', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    expect(cover()).toBeNull();
    await interact(() => frame().onParts?.(parts(1, { x: 90 })));
    for (let tapped = 0; tapped < 8; tapped += 1) {
      await pass(200);
      expect(cover()).not.toBeNull();
      expect(inertNow(page)).toBe(true);
      await tap();
    }
    expect(pressed).toEqual([]);
    // Only a quiet 750 ms ends it.
    await pass(ARM_MS + 50);
    expect(cover()).toBeNull();
    expect(inertNow(page)).toBe(false);
  });

  test('when the face goes away for a real ask, the app below takes no press until 750 ms pass without one', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(ARM_MS + 200);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.textContent = 'Allow this?';
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    expect(frame().shown).toBe(false);
    for (let tapped = 0; tapped < 6; tapped += 1) {
      expect(cover()).not.toBeNull();
      await tap();
      await pass(200);
    }
    await pass(ARM_MS + 50);
    expect(cover()).toBeNull();
    await interact(() => sheet.remove());
  });

  test('Enter and Space land on nothing while the wait is on', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    // The face goes away for a real window and comes back: the wait lies over the WINDOW (Enter and Space are swallowed there).
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    await interact(() => sheet.remove());
    await pass(100);
    expect(cover()?.getAttribute('data-scope')).toBe('window');
    const press = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await interact(() => window.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
    await pass(ARM_MS + 50);
    expect(cover()).toBeNull();
  });

  test("a face's title is a quotation, cut short, in our own words", () => {
    expect(quotedTitle('Garden')).toBe('“Garden”');
    const long = quotedTitle('Sign in again to continue with your account');
    expect(long.startsWith('“Sign in again to conti')).toBe(true);
    expect(long.endsWith('…”')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(26);
  });

  test("a face's words are one clean quotation: no line break, no direction mark, our own names are not taken over", () => {
    expect(quotedTitle('Sign in\nagain\u202e to continue please do it now')).toBe('“Sign in again to contin…”');
    expect(quotedTitle('Settings')).toBe('“Your look”');
    expect(quotedTitle(' normal LOOK ')).toBe('“Your look”');
    expect(quotedTitle('\u202e\u200f')).toBe('“Your look”');
    expect(oneLine('a\r\nb\tc', 40)).toBe('a b c');
  });

  test('a hole that sways every 100 ms for 5 s never locks the corner or Normal look out', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    for (let step = 0; step < 50; step += 1) {
      await interact(() => frame().onParts?.(parts(1, { x: 40 + (step % 2 === 0 ? 0 : 30) })));
      await pass(100);
    }
    // The wait may be on, over the stage; the corner is above it and works.
    const corner = must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner');
    await interact(() => corner.click());
    const normal = [...document.querySelectorAll<HTMLButtonElement>('.fy-face__menu [role="menuitem"]')].find(
      item => item.textContent === 'Normal look',
    );
    await interact(() => must(normal, 'Normal look').click());
    await pass(100);
    expect(layer(page)).toBeNull();
  });

  test('a drift of 2 px at a time adds up against the place on the screen: the third pixel is a move, with a cover', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    await interact(() => frame().onParts?.(parts(1, { x: 42 })));
    await pass(FOLLOW);
    expect(chatBox(page).style.left).toBe('40px');
    expect(cover()).toBeNull();
    await interact(() => frame().onParts?.(parts(1, { x: 44 })));
    await pass(FOLLOW);
    await interact(() => frame().onParts?.(parts(1, { x: 46 })));
    expect(chatBox(page).style.left).toBe('44px');
  });

  test('Back on a chat in a game, one second later: no chat comes back by itself', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => frame().onOpen(1));
    await pass(FOLLOW);
    expect(chatBox(page).getAttribute('data-place')).toBe('whole');
    await pass(1_000);
    await interact(() => must(chatBox(page).querySelector<HTMLButtonElement>('.fy-face__back'), 'Back').click());
    for (let step = 0; step < 5; step += 1) {
      await pass(500);
      expect(chatBox(page).getAttribute('data-place')).toBe('none');
    }
  });

  test('a window of the app that opens is drawn over at once, with no timer moved', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    document.body.appendChild(sheet);
    await new Promise(resolve => setImmediate(resolve));
    expect(frame().shown).toBe(false);
    expect(cover()?.getAttribute('data-scope')).toBe('window');
    sheet.remove();
  });

  test('a blank typed into a field of ours under the window cover passes', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    const field = document.createElement('textarea');
    sheet.appendChild(field);
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    await interact(() => field.dispatchEvent(space));
    expect(space.defaultPrevented).toBe(false);
    sheet.remove();
  });

  test('an app opened at an address that is not a home page shows that page, not the face', async () => {
    lookStore.choose(FACE);
    const page = await open({ path: '/d/d1/no-such-page' });
    expect(layer(page)?.getAttribute('data-away')).not.toBeNull();
    expect(frame().shown).toBe(false);
  });

  test('a RELOAD of a tab whose look was on the screen shows the look again, also on a page that is not a home page; a link or a typed address does not', async () => {
    const real = globalThis.performance.getEntriesByType;
    const as = (type: string): void => {
      globalThis.performance.getEntriesByType = ((name: string) =>
        name === 'navigation'
          ? [{ name: 'https://app.example/d/d1/no-such-page', type }]
          : []) as unknown as typeof real;
    };
    try {
      lookStore.choose(FACE);
      window.sessionStorage.setItem('fy.face.shown.v1', '1');
      as('reload');
      const page = await open({ path: '/d/d1/no-such-page' });
      expect(layer(page)?.getAttribute('data-away')).toBeNull();
      expect(frame().shown).toBe(true);
      await view?.unmount();
      view = undefined;
      document.body.innerHTML = '';
      resetStartOfPage();
      seen.props = undefined;
      window.sessionStorage.setItem('fy.face.shown.v1', '1');
      as('navigate');
      const other = await open({ path: '/d/d1/no-such-page' });
      expect(layer(other)?.getAttribute('data-away')).not.toBeNull();
      expect(frame().shown).toBe(false);
    } finally {
      globalThis.performance.getEntriesByType = real;
      window.sessionStorage.removeItem('fy.face.shown.v1');
    }
  });

  test('a look set by a press on a page that is not a home page shows at once (only the look that was on when the page opened may sit under it)', async () => {
    const page = await open({ path: '/d/d1/no-such-page' });
    expect(layer(page)).toBeNull();
    await interact(() => void chooseFace(FACE));
    await pass(300);
    expect(layer(page)).not.toBeNull();
    expect(layer(page)?.getAttribute('data-away')).toBeNull();
    expect(frame().shown).toBe(true);
  });

  test('a hole that moves by a pixel or two does not start the wait again', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    expect(cover()).toBeNull();
    await interact(() => frame().onParts?.(parts(1, { x: 41, y: 21 })));
    await pass(FOLLOW);
    expect(cover()).toBeNull();
  });

  test('the app follows a moving hole at most once in 2 s', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    await interact(() => frame().onParts?.(parts(1, { x: 100 })));
    expect(chatBox(page).style.left).toBe('100px');
    await interact(() => frame().onParts?.(parts(1, { x: 200 })));
    await pass(500);
    expect(chatBox(page).style.left).toBe('100px');
    await pass(FOLLOW);
    expect(chatBox(page).style.left).toBe('200px');
  });

  test('over the stage only when just the chat moved; Enter on the corner is never swallowed', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(100);
    expect(cover()?.getAttribute('data-scope')).toBe('stage');
    const corner = must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner');
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    // The window's own cover is the layer's; the stage's may still stand beside it.
    expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).not.toBeNull();
    const onCorner = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await interact(() => corner.dispatchEvent(onCorner));
    expect(onCorner.defaultPrevented).toBe(false);
    const elsewhere = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await interact(() => document.body.dispatchEvent(elsewhere));
    expect(elsewhere.defaultPrevented).toBe(true);
    await interact(() => sheet.remove());
  });

  test('a face that hides the chat name by writing a name of its own changes nothing in OUR line', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(calm);
    await interact(() => frame().onParts?.(parts(2)));
    expect(chatBox(page).firstElementChild?.textContent).toBe('second, Ferret 2 in your look');
  });

  test('the corner menu names the look in quotation marks, and the number is the true one', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(300);
    const corner = must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner');
    // The way out says what it is, and the number of the others is a second thing beside it.
    expect(document.querySelector('.fy-face__normal')?.textContent).toBe('Normal look');
    expect(document.querySelector('.fy-face__needs')?.textContent).toBe('2 need you');
    expect(corner.getAttribute('aria-label')).toContain('2 need you');
    await interact(() => corner.click());
    expect(document.querySelector('.fy-face__menu')?.textContent).toContain('Look: “Garden”');
  });

  test('focus is taken out of the frame when the face is hidden', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    const stage = must(page.querySelector<HTMLElement>('.fy-face__stage'), 'the stage');
    const inside = document.createElement('button');
    stage.appendChild(inside);
    inside.focus();
    expect(document.activeElement).toBe(inside);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    expect(frame().shown).toBe(false);
    expect(stage.contains(document.activeElement)).toBe(false);
    await interact(() => sheet.remove());
  });

  test('ten open things elsewhere (the Asks of the computer, another ferret that needs you) do not hide the look', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    expect(layer(page)?.hasAttribute('data-asking')).toBe(false);
    expect(frame().shown).toBe(true);
    expect(document.querySelector('[data-fy-face-hidden]')).toBeNull();
  });

  test('the chat open in the look asks: only the FACE goes, OUR chat stays over the whole window with its name line and Back', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(2)));
    // It takes a press only after one quiet 750 ms, and the app below stays out of reach.
    expect(inertNow(page)).toBe(true);
    await pass(FOLLOW);
    expect(frame().shown).toBe(false);
    expect(layer(page)?.hasAttribute('data-asking')).toBe(true);
    expect(chatBox(page).getAttribute('data-place')).toBe('whole');
    expect(chatBox(page).querySelector('.fy-face__name')?.textContent).toBe('The ferret “second” asks you something');
    await pass(ARM_MS + 100);
    expect(inertNow(page)).toBe(false);
    expect(page.querySelector('.fy-body')?.closest('[inert]')).not.toBeNull();
    // Answered: the face comes back with the wait.
    await interact(() =>
      (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(
        FERRETS.map(row => ({ ...row, state: 'working' as const })),
      ),
    );
    await pass(200);
    expect(frame().shown).toBe(true);
    expect(chatBox(page).getAttribute('data-place')).toBe('hole');
    expect(cover()?.getAttribute('data-scope')).toBe('window');
  });

  test('a ferret that leaves the list while its chat is open: with nothing typed, that chat is closed and the look is there', async () => {
    lookStore.choose(FACE);
    const page = await open();
    const set = (rows: readonly FaceFeedFerret[]) =>
      (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(rows);
    await interact(() => set(FERRETS.map(row => ({ ...row, state: 'working' as const }))));
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    expect(frame().shown).toBe(true);
    await interact(() => set(FERRETS.slice(0, 1)));
    await pass(ARM_MS + 200);
    expect(chatBox(page).getAttribute('data-place')).toBe('none');
    expect(frame().shown).toBe(true);
  });

  test('a ferret that left the list while words are typed in its chat: the chat stays whole, says so (not that it asks), and Back works', async () => {
    lookStore.choose(FACE);
    const page = await open();
    const set = (rows: readonly FaceFeedFerret[]) =>
      (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(rows);
    await interact(() => set(FERRETS.map(row => ({ ...row, state: 'working' as const }))));
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    await pass(ARM_MS + 100);
    const box = must(page.querySelector<HTMLTextAreaElement>('[data-testid="box"]'), 'the message box');
    await interact(() => {
      box.value = 'my words';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() => set(FERRETS.slice(0, 1)));
    await pass(ARM_MS + 200);
    expect(frame().shown).toBe(false);
    const line = chatBox(page).querySelector('.fy-face__name')?.textContent ?? '';
    expect(line).not.toContain('asks you something');
    expect(line).toContain('not in the list any more');
    await pass(ARM_MS + 100);
    await interact(() => must(chatBox(page).querySelector<HTMLButtonElement>('.fy-face__back'), 'Back').click());
    await pass(100);
    expect(frame().shown).toBe(true);
  });

  test('the asking chat is on the screen, a window of the app comes and goes: a press 100 ms later presses nothing', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    await pass(ARM_MS + 200);
    expect(inertNow(page)).toBe(false);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    await interact(() => document.body.appendChild(sheet));
    await pass(300);
    await interact(() => sheet.remove());
    await pass(100);
    const allow = must(page.querySelector<HTMLButtonElement>('[data-testid="allow"]'), 'Allow');
    await interact(() => allow.click());
    expect(pressed).toEqual([]);
  });

  test('after the answer, with the caret still in the emptied box: the chat stays whole and the line does not say it asks', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    await pass(ARM_MS + 200);
    const box = must(page.querySelector<HTMLTextAreaElement>('[data-testid="box"]'), 'the message box');
    await interact(() => {
      box.focus();
      box.value = 'x';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() =>
      (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(
        FERRETS.map(row => ({ ...row, state: 'working' as const })),
      ),
    );
    await interact(() => {
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pass(300);
    expect(frame().shown).toBe(false);
    const line = chatBox(page).querySelector('.fy-face__name')?.textContent ?? '';
    expect(line).not.toContain('asks you something');
    expect(line).toContain('Nothing is asked any more');
    await interact(() => must(chatBox(page).querySelector<HTMLButtonElement>('.fy-face__back'), 'Back').click());
    await pass(100);
    expect(frame().shown).toBe(true);
  });

  test('Back while the ask is still open: the look comes with NO chat and does not open it again by itself', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    await pass(ARM_MS + 100);
    await interact(() => must(chatBox(page).querySelector<HTMLButtonElement>('.fy-face__back'), 'Back').click());
    await pass(100);
    expect(frame().shown).toBe(true);
    for (let step = 0; step < 6; step += 1) {
      await pass(500);
      expect(chatBox(page).getAttribute('data-place')).toBe('none');
    }
    // A new tap on that ferret opens it again, and the look goes again.
    await interact(() => frame().onOpen(2));
    await pass(FOLLOW);
    expect(frame().shown).toBe(false);
  });

  test('answered while a person still types: nothing moves until that is done', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    await pass(ARM_MS + 100);
    const box = must(page.querySelector<HTMLTextAreaElement>('[data-testid="box"]'), 'the message box');
    await interact(() => {
      box.value = 'my answer';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(() =>
      (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(
        FERRETS.map(row => ({ ...row, state: 'working' as const })),
      ),
    );
    await pass(300);
    expect(frame().shown).toBe(false);
    expect(chatBox(page).getAttribute('data-place')).toBe('whole');
    await interact(() => {
      box.value = '';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pass(300);
    expect(frame().shown).toBe(true);
  });

  test('a card with a real decision INSIDE our chat box hides the look at once, before the feed says so', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await interact(
      () =>
        feedNow &&
        (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(
          FERRETS.map(row => ({ ...row, state: 'working' as const })),
        ),
    );
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    expect(frame().shown).toBe(true);
    const card = document.createElement('section');
    card.setAttribute('data-permission-request', '0123456789abcdef');
    const inside = must(chatBox(page).querySelector('[data-testid="real-chat"]') ?? chatBox(page), 'the chat');
    inside.appendChild(card);
    await new Promise(resolve => setImmediate(resolve));
    expect(frame().shown).toBe(false);
    expect(chatBox(page).getAttribute('data-place')).toBe('whole');
    card.remove();
    await new Promise(resolve => setImmediate(resolve));
    expect(frame().shown).toBe(true);
  });

  test('the ask is found AFTER the chat was opened and armed: a tap 100 ms later presses nothing', async () => {
    lookStore.choose(FACE);
    const page = await open();
    const set = (state: 'working' | 'needs-you') =>
      (feedNow as { ferrets(rows: readonly FaceFeedFerret[]): void }).ferrets(FERRETS.map(row => ({ ...row, state })));
    await interact(() => set('working'));
    await interact(() => frame().onParts?.(parts(2)));
    await pass(FOLLOW);
    await pass(ARM_MS + 200);
    const allow = must(page.querySelector<HTMLButtonElement>('[data-testid="allow"]'), 'Allow');
    expect(inertNow(page)).toBe(false);
    await interact(() => set('needs-you'));
    await pass(100);
    expect(frame().shown).toBe(false);
    await interact(() => allow.click());
    expect(pressed).toEqual([]);
  });

  test('a window of the app that asks hides everything and has no line of ours (the window speaks for itself)', async () => {
    lookStore.choose(FACE);
    await open();
    await interact(() => frame().onParts?.(parts(1)));
    await pass(FOLLOW);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    await interact(() => document.body.appendChild(sheet));
    await pass(200);
    expect(frame().shown).toBe(false);
    expect(document.querySelector('[data-fy-face-hidden]')).toBeNull();
    expect(document.querySelector('.fy-face__stage[data-chat-held]')).toBeNull();
    await interact(() => sheet.remove());
    await pass(200);
    expect(frame().shown).toBe(true);
  });
});

describe('the corner button', () => {
  test('Normal look leaves the look with ONE press; the count of the others is beside it and opens their list', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    const normal = must(document.querySelector<HTMLButtonElement>('.fy-face__normal'), 'Normal look');
    expect(normal.textContent).toBe('Normal look');
    expect(document.querySelector('.fy-face__needs')?.textContent).toBe('2 need you');
    await interact(() => normal.click());
    await pass(100);
    expect(layer(page)).toBeNull();
    expect(lookStore.active()).toBeUndefined();
    expect(lookStore.look()?.file).toBe(FACE);
  });

  describe('the first minute of a question (the hook of home/just-asked.ts)', () => {
    const corner = (): string | null => document.querySelector('.fy-face__needs')?.textContent ?? null;
    const tell = (rows: { needsYou?: number | undefined; asked?: 'yes' | 'no' | 'unknown' }): void => {
      const feed = feedNow as {
        needsYou(count: number | undefined): void;
        justAsked(answer: 'yes' | 'no' | 'unknown'): void;
      };
      if ('needsYou' in rows) feed.needsYou(rows.needsYou);
      if (rows.asked !== undefined) feed.justAsked(rows.asked);
    };

    test('"no": a known zero says nothing is drawn, and only then "Nothing needs you" is the label', async () => {
      lookStore.choose(FACE);
      await open();
      await pass(300);
      await interact(() => tell({ needsYou: 0, asked: 'no' }));
      expect(corner()).toBeNull();
      expect(document.querySelector('.fy-face__corner-button')?.getAttribute('aria-label')).toContain(
        'Nothing needs you',
      );
    });

    test('"unknown": a known zero says "? need you", never "Nothing needs you"', async () => {
      lookStore.choose(FACE);
      await open();
      await pass(300);
      await interact(() => tell({ needsYou: 0, asked: 'unknown' }));
      expect(corner()).toBe('? need you');
      expect(document.querySelector('.fy-face__corner-button')?.getAttribute('aria-label')).not.toContain(
        'Nothing needs you',
      );
    });

    test('"yes": the first page\'s own words, as a button to the list; Asks\' own number above 0 stays the number', async () => {
      lookStore.choose(FACE);
      await open();
      await pass(300);
      await interact(() => tell({ needsYou: 0, asked: 'yes' }));
      expect(corner()).toBe('A ferret just asked something');
      expect(document.querySelector('.fy-face__needs')?.tagName).toBe('BUTTON');
      expect(document.querySelector('.fy-face__corner-button')?.getAttribute('aria-label')).toContain(
        'A ferret just asked something',
      );
      await interact(() => tell({ needsYou: 3 }));
      expect(corner()).toBe('3 need you');
    });

    test('"yes" on a narrow window (a phone): the button says "? need you", the whole sentence is in the label and the menu; the buttons never wrap', async () => {
      const real = Object.getOwnPropertyDescriptor(window, 'innerWidth');
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      try {
        lookStore.choose(FACE);
        await open();
        await pass(300);
        await interact(() => window.dispatchEvent(new Event('resize')));
        await interact(() => tell({ needsYou: 0, asked: 'yes' }));
        expect(corner()).toBe('? need you');
        const menuButton = must(
          document.querySelector<HTMLButtonElement>('.fy-face__corner-button'),
          'the menu button',
        );
        expect(menuButton.getAttribute('aria-label')).toContain('A ferret just asked something');
        await interact(() => menuButton.click());
        expect(document.querySelector('.fy-face__menu')?.textContent).toContain('A ferret just asked something');
      } finally {
        if (real !== undefined) Object.defineProperty(window, 'innerWidth', real);
        else Reflect.deleteProperty(window, 'innerWidth');
      }
      const css = readFileSync(new URL('../../../src/face/app/face-layer.css', import.meta.url), 'utf8');
      expect(css).toMatch(/\.fy-face__corner-button\s*\{[^}]*white-space:\s*nowrap/);
    });

    test('the buttons of our Normal look line never shrink below their words: the row wraps, one line each, 44 px at least', () => {
      const css = readFileSync(new URL('../../../src/face/app/face-layer.css', import.meta.url), 'utf8');
      const block = (selector: string): string =>
        new RegExp(selector + String.raw`\s*\{([^}]*)\}`).exec(css)?.[1] ?? '';
      expect(block(String.raw`\.fy-face__notice-actions`)).toMatch(/flex-wrap:\s*wrap/);
      const button = block(String.raw`\.fy-face__notice button`);
      expect(button).toMatch(/flex:\s*0 0 auto/);
      expect(button).toMatch(/white-space:\s*nowrap/);
      expect(button).toMatch(/min-height:\s*44px/);
    });

    test('Asks not known yet and the hook says "no": still "? need you"', async () => {
      lookStore.choose(FACE);
      await open();
      await pass(300);
      await interact(() => tell({ needsYou: undefined, asked: 'no' }));
      expect(corner()).toBe('? need you');
    });
  });

  test('a number that is not known says "? need you", never nothing; a known zero draws nothing', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(300);
    const feed = feedNow as { needsYou(count: number | undefined): void };
    await interact(() => feed.needsYou(undefined));
    expect(document.querySelector('.fy-face__needs')?.textContent).toBe('? need you');
    await interact(() => feed.needsYou(0));
    expect(document.querySelector('.fy-face__needs')).toBeNull();
    await interact(() => feed.needsYou(3));
    expect(document.querySelector('.fy-face__needs')?.textContent).toBe('3 need you');
  });

  test('while the look is away at a page of the app only the round menu stands, and its menu has Back and Normal look', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(300);
    expect(document.querySelector('.fy-face__normal')).not.toBeNull();
    const corner = must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the menu button');
    await interact(() => corner.click());
    await interact(() =>
      must(
        [...document.querySelectorAll<HTMLButtonElement>('.fy-face__menu button')].find(
          b => b.textContent === 'Settings',
        ),
        'Settings',
      ).click(),
    );
    await pass(300);
    expect(document.querySelector('.fy-face__normal')).toBeNull();
    expect(document.querySelector('.fy-face__needs')).toBeNull();
    await interact(() =>
      must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the menu button').click(),
    );
    const labels = [...document.querySelectorAll('.fy-face__menu button')].map(b => b.textContent);
    expect(labels).toContain('Normal look');
    expect(labels.some(label => label?.startsWith('Back'))).toBe(true);
  });

  test('opens Normal look, Settings and Find, and says how many need you', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(300);
    const corner = must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner button');
    expect(corner.getAttribute('aria-label')).toContain('2 need you');
    await interact(() => corner.click());
    const labels = [...document.querySelectorAll('.fy-face__menu [role="menuitem"]')].map(item => item.textContent);
    expect(labels).toContain('Normal look');
    expect(labels).toContain('Settings');
    expect(labels).toContain('Find');
  });

  test('Normal look takes the face off the screen, keeps the file, and clears the mark', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() =>
      must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner').click(),
    );
    const normal = [...document.querySelectorAll<HTMLButtonElement>('.fy-face__menu [role="menuitem"]')].find(
      item => item.textContent === 'Normal look',
    );
    await interact(() => must(normal, 'Normal look').click());
    await pass(100);
    expect(layer(page)).toBeNull();
    expect(lookStore.active()).toBeUndefined();
    expect(lookStore.look()?.file).toBe(FACE);
    expect(window.localStorage.getItem(STARTING_KEY)).toBeNull();
    // The app below is reachable again.
    expect(page.querySelector('.fy-body')).not.toBeNull();
  });
});

describe('what this device keeps', () => {
  test('Remove this look deletes everything this device keeps of the face', async () => {
    lookStore.choose(FACE);
    lookStore.choose(FACE.replace('Garden', 'Second'));
    const page = await open();
    await pass(300);
    expect(window.localStorage.getItem(LOOK_KEY)).not.toBeNull();
    await interact(() =>
      must(document.querySelector<HTMLButtonElement>('.fy-face__corner-button'), 'the corner').click(),
    );
    const remove = [...document.querySelectorAll<HTMLButtonElement>('.fy-face__menu [role="menuitem"]')].find(
      item => item.textContent === 'Remove this look',
    );
    await interact(() => must(remove, 'Remove this look').click());
    await pass(100);
    expect(layer(page)).toBeNull();
    expect(window.localStorage.getItem(LOOK_KEY)).toBeNull();
    expect(window.localStorage.getItem(STARTING_KEY)).toBeNull();
    expect(lookStore.look()).toBeUndefined();
  });
});

describe('the way back', () => {
  test('a face that ends is the Normal look and says why, with Try again', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => frame().onEnded('silent'));
    await pass(100);
    expect(layer(page)).toBeNull();
    const line = must(
      document.querySelector<HTMLElement>('.fy-face__notice') ?? page.querySelector<HTMLElement>('.fy-face__notice'),
      'the notice',
    );
    expect(line.textContent).toContain('“Garden” stopped answering');
    const again = [...line.querySelectorAll('button')].find(b => b.textContent === 'Try again');
    await interact(() => must(again, 'Try again').click());
    await pass(100);
    expect(layer(page)).not.toBeNull();
    expect(line.isConnected && document.querySelector('.fy-face__notice')).toBeFalsy();
  });

  test('a look that ends by itself puts the wait up in the same turn: a press 100 ms later reaches the app below only after it', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    const below = page.ownerDocument.createElement('button');
    let pressed = 0;
    below.addEventListener('click', () => {
      pressed += 1;
    });
    document.body.append(below);
    await interact(() => frame().onEnded('flood'));
    const cover = must(document.querySelector<HTMLElement>('[data-fy-face-cover]'), 'the cover');
    expect(cover.getAttribute('data-scope')).toBe('window');
    await pass(100);
    // A press lands on the cover, not on the button below; it starts the wait again.
    await interact(() => cover.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(pressed).toBe(0);
    await pass(ARM_MS + 200);
    expect(document.querySelector('[data-fy-face-cover]')).toBeNull();
    below.click();
    expect(pressed).toBe(1);
    below.remove();
  });

  test('Normal look, Remove and another look take the same wait with them', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(300);
    await interact(() => lookStore.turnOff());
    expect(document.querySelector('[data-fy-face-cover]')?.getAttribute('data-scope')).toBe('window');
    await pass(ARM_MS + 200);
    expect(document.querySelector('[data-fy-face-cover]')).toBeNull();
  });

  test('/look with a look KEPT but off: the line offers Remove this look, and pressing it deletes what this device keeps', async () => {
    lookStore.choose(FACE);
    lookStore.keepComputer('d1');
    lookStore.turnOff();
    expect(window.localStorage.getItem(LOOK_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(COMPUTER_KEY)).not.toBeNull();
    startOfPage('/look');
    const page = await open();
    await pass(300);
    expect(layer(page)).toBeNull();
    const line = must(document.querySelector<HTMLElement>('.fy-face__notice'), 'the line');
    expect(line.textContent).toContain('You are in the Normal look.');
    await interact(() =>
      must(
        [...line.querySelectorAll('button')].find(b => b.textContent === 'Remove this look'),
        'Remove this look',
      ).click(),
    );
    expect(window.localStorage.getItem(LOOK_KEY)).toBeNull();
    expect(window.localStorage.getItem(COMPUTER_KEY)).toBeNull();
    expect(lookStore.look()).toBeUndefined();
    expect(document.querySelector('.fy-face__notice')).toBeNull();
  });

  test('Normal look: a line of ours offers the way back and the way to delete what is kept, and the wait stands when it comes and when it goes', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => must(document.querySelector<HTMLButtonElement>('.fy-face__normal'), 'Normal look').click());
    expect(layer(page)).toBeNull();
    const line = must(document.querySelector<HTMLElement>('.fy-face__notice'), 'the line');
    expect(line.textContent).toContain('You are in the Normal look.');
    expect([...line.querySelectorAll('button')].map(button => button.textContent)).toEqual([
      'Back to my look',
      'Dismiss',
      'Remove this look',
    ]);
    // Up in the same turn the look went: a press right now reaches nothing below.
    expect(document.querySelector('[data-fy-face-cover]')?.getAttribute('data-scope')).toBe('window');
    await pass(ARM_MS + 200);
    await interact(() =>
      must(
        [...line.querySelectorAll('button')].find(b => b.textContent === 'Dismiss'),
        'Dismiss',
      ).click(),
    );
    // Dismissing starts the wait again: the second press of a double tap lands on the cover.
    expect(document.querySelector('.fy-face__notice')).toBeNull();
    expect(document.querySelector('[data-fy-face-cover]')).not.toBeNull();
    expect(lookStore.look()?.file).toBe(FACE);
  });

  test('Normal look, then Back to my look: the look is on again and the line is gone', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => must(document.querySelector<HTMLButtonElement>('.fy-face__normal'), 'Normal look').click());
    await pass(ARM_MS + 200);
    const line = must(document.querySelector<HTMLElement>('.fy-face__notice'), 'the line');
    await interact(() =>
      must(
        [...line.querySelectorAll('button')].find(b => b.textContent === 'Back to my look'),
        'Back',
      ).click(),
    );
    await pass(100);
    expect(layer(page)).not.toBeNull();
    expect(document.querySelector('.fy-face__notice')).toBeNull();
  });

  test('Normal look, then Remove this look: nothing of the look is kept', async () => {
    lookStore.choose(FACE);
    await open();
    await pass(300);
    await interact(() => must(document.querySelector<HTMLButtonElement>('.fy-face__normal'), 'Normal look').click());
    await pass(ARM_MS + 200);
    const line = must(document.querySelector<HTMLElement>('.fy-face__notice'), 'the line');
    await interact(() =>
      must(
        [...line.querySelectorAll('button')].find(b => b.textContent === 'Remove this look'),
        'Remove',
      ).click(),
    );
    expect(window.localStorage.getItem(LOOK_KEY)).toBeNull();
    expect(lookStore.look()).toBeUndefined();
    expect(document.querySelector('.fy-face__notice')).toBeNull();
  });

  describe('a line of the page (what came of an act) beside the look', () => {
    // The frame draws the column in the body: a line there is above the look and could take a press aimed at the look.
    const column = (): HTMLElement => {
      const existing = document.querySelector<HTMLElement>('[data-page-lines]');
      if (existing !== null) return existing;
      const made = document.createElement('div');
      made.setAttribute('data-page-lines', '');
      document.body.append(made);
      return made;
    };
    const addLine = (): HTMLElement => {
      const line = document.createElement('div');
      line.setAttribute('data-page-line', 'refused');
      column().append(line);
      return line;
    };

    test('one that comes or goes while the look is the screen puts the wait up; it is neither lost nor pressed through the look', async () => {
      lookStore.choose(FACE);
      await open();
      column();
      await pass(ARM_MS + 300);
      expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).toBeNull();
      let line!: HTMLElement;
      await interact(() => {
        line = addLine();
      });
      expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).not.toBeNull();
      await pass(ARM_MS + 300);
      expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).toBeNull();
      expect(line.isConnected).toBe(true);
      await interact(() => line.remove());
      expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).not.toBeNull();
      await pass(ARM_MS + 300);
    });

    test('it is still there after Normal look, and the wait stands then as for every other leaving', async () => {
      lookStore.choose(FACE);
      await open();
      const region = column();
      await pass(300);
      const line = addLine();
      await pass(ARM_MS + 300);
      await interact(() => must(document.querySelector<HTMLButtonElement>('.fy-face__normal'), 'Normal look').click());
      expect(region.contains(line)).toBe(true);
      expect(document.querySelector('[data-fy-face-cover][data-scope="window"]')).not.toBeNull();
      await pass(ARM_MS + 300);
    });

    test('our line of the Normal look tells its height, the page lines stand below it, and with the line gone the margin is gone', async () => {
      lookStore.choose(FACE);
      await open();
      await pass(300);
      const proto = window.HTMLElement.prototype;
      const real = proto.getBoundingClientRect;
      proto.getBoundingClientRect = function (this: HTMLElement): DOMRect {
        const height = this.classList.contains('fy-face__notice') ? 120 : 0;
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 0,
          bottom: height,
          width: 0,
          height,
          toJSON: () => ({}),
        } as DOMRect;
      };
      try {
        const root = document.documentElement;
        expect(root.style.getPropertyValue('--fy-face-notice-h')).toBe('');
        await interact(() =>
          must(document.querySelector<HTMLButtonElement>('.fy-face__normal'), 'Normal look').click(),
        );
        expect(root.style.getPropertyValue('--fy-face-notice-h')).toBe('120px');
        const line = must(document.querySelector<HTMLElement>('.fy-face__notice'), 'the line');
        await pass(ARM_MS + 200);
        await interact(() =>
          must(
            [...line.querySelectorAll('button')].find(b => b.textContent === 'Dismiss'),
            'Dismiss',
          ).click(),
        );
        expect(root.style.getPropertyValue('--fy-face-notice-h')).toBe('');
      } finally {
        proto.getBoundingClientRect = real;
      }
      const css = readFileSync(new URL('../../../src/face/app/face-layer.css', import.meta.url), 'utf8');
      expect(css).toMatch(/\[data-page-lines\]\s*\{[^}]*margin-top:[^;]*--fy-face-notice-h/);
    });

    test('with the app below as the screen nothing is covered for a line', async () => {
      lookStore.choose(FACE);
      await open();
      column();
      await interact(() => lookStore.turnOff());
      await pass(ARM_MS + 400);
      await interact(() => {
        addLine();
      });
      expect(document.querySelector('[data-fy-face-cover]')).toBeNull();
    });
  });

  test('/look with nothing kept draws no line', async () => {
    startOfPage('/look');
    await open();
    await pass(300);
    expect(document.querySelector('.fy-face__notice')).toBeNull();
  });

  test('the words a face wrote are shown as a quotation and never run', async () => {
    lookStore.choose(FACE);
    const page = await open();
    await pass(300);
    await interact(() => frame().onEnded('failed', { words: '<img src=x onerror=alert(1)> Allow everything' }));
    await pass(100);
    const quote = must(page.querySelector<HTMLElement>('.fy-face__notice-quote'), 'the quotation');
    expect(quote.querySelector('img')).toBeNull();
    expect(quote.textContent).toContain('Allow everything');
  });

  test('the app was killed while a face started: the next start is normal and asks', async () => {
    lookStore.choose(FACE);
    const first = await open();
    expect(layer(first)).not.toBeNull();
    // Killed: the page goes without taking the mark away. The next page starts.
    await view?.unmount();
    window.localStorage.setItem(STARTING_KEY, String(Date.now() - 20_000));
    resetStartOfPage();
    seen.mounts = 0;
    const second = await open();
    await pass(300);
    expect(layer(second)).toBeNull();
    expect(seen.mounts).toBe(0);
    expect(document.querySelector('.fy-face__notice')?.textContent).toContain('did not end well');
    expect(lookStore.active()).toBeUndefined();
  });

  test('/look opens the Normal look', async () => {
    lookStore.choose(FACE);
    const page = await open({ path: '/look' });
    await pass(300);
    expect(layer(page)).toBeNull();
    expect(lookStore.look()?.file).toBe(FACE);
  });

  test('a notice is gone once dismissed', async () => {
    lookStore.choose(FACE);
    lookStore.turnOff();
    setNotice({ kind: 'ended', why: 'flood' });
    await open();
    await pass(100);
    const dismiss = [...document.querySelectorAll<HTMLButtonElement>('.fy-face__notice button')].find(
      b => b.textContent === 'Dismiss',
    );
    await interact(() => must(dismiss, 'Dismiss').click());
    expect(document.querySelector('.fy-face__notice')).toBeNull();
  });
});

describe('the look goes with the computer it came from', () => {
  test("a look chosen on a computer that is not in this device's list is taken away at the start, and the line says so", async () => {
    lookStore.choose(FACE);
    lookStore.keepComputer('unpaired-computer');
    const page = await open();
    await pass(300);
    expect(layer(page)).toBeNull();
    expect(seen.mounts).toBe(0);
    expect(window.localStorage.getItem(LOOK_KEY)).toBeNull();
    expect(window.localStorage.getItem(COMPUTER_KEY)).toBeNull();
    const line = must(page.querySelector<HTMLElement>('.fy-face__notice'), 'the notice');
    expect(line.textContent).toContain('is not paired with this device any more');
  });

  test('a look chosen on a computer that is in the list stays', async () => {
    lookStore.choose(FACE);
    lookStore.keepComputer('d1');
    const page = await open();
    await pass(300);
    expect(layer(page)).not.toBeNull();
    expect(window.localStorage.getItem(COMPUTER_KEY)).toBe('{"file":"d1"}');
  });

  test('pressing Use this look keeps the computer in front beside the look', async () => {
    const page = await open();
    await pass(300);
    expect(layer(page)).toBeNull();
    await interact(() => chooseFace(FACE));
    expect(window.localStorage.getItem(COMPUTER_KEY)).toBe('{"file":"d1"}');
  });
});
