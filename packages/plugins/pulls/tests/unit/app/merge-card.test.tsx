/** The merge card in the page: what a person sees at each stand, and that a press by chance, or on something that has changed, merges nothing. */
import { afterEach, describe, expect, it } from 'bun:test';
import { type Authority, LinkPlaceProvider, STOOD_STILL } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  settleUntil,
  WithViewPlace,
} from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { createMergeCard, NOT_THIS_PROJECT } from '../../../app/features/merge/screen.tsx';
import {
  MOVED_WORDS,
  NOT_THIS_DEVICE,
  TOO_SOON_WORDS,
  UNREVIEWED_WORDS,
} from '../../../app/features/merge/merge-card-view.tsx';
import type { ReactNode } from 'react';
import type { PullsClient } from '../../../app/lib/client.ts';
import { CARD_STANDS, CARD_WORDS, type MergeCard } from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const HEAD = 'b'.repeat(40);
const card = (over: Partial<MergeCard> = {}): MergeCard => ({
  repo: { provider: 'github', owner: 'octo', name: 'demo' },
  number: 7,
  title: 'Sort the baskets',
  author: { login: 'alice-fake' },
  state: 'open',
  headRef: 'feat/baskets',
  baseRef: 'main',
  headSha: HEAD,
  changedFiles: 6,
  additions: 214,
  deletions: 38,
  checks: { total: 14, failed: 0, waiting: 0 },
  method: 'squash',
  account: { id: 'github-4242', login: 'me-fake' } as MergeCard['account'],
  stand: 'ready',
  fetchedAt: '2026-12-28T12:00:00.000Z',
  ...over,
});

interface Act {
  readonly label: string;
  readonly held: boolean;
  readonly note?: string;
  readonly press: () => void;
}

interface Sent {
  readonly body: Record<string, unknown>;
  readonly route: string;
}

let clock: ManualClock | undefined;
/** Time never goes back in a page, and "when was a card last pressed" is one fact of the page: each world starts later than the one before. */
let opened = 0;
let putBack: (() => void) | undefined;
let putBackTop: (() => void) | undefined;
const mounts: Mounted[] = [];
afterEach(async () => {
  for (const each of mounts.splice(0)) await each.unmount();
  clock?.restore();
  clock = undefined;
  putBack?.();
  putBack = undefined;
  putBackTop?.();
  putBackTop = undefined;
});

/** A daemon with one card, on a clock the test moves. */
async function open(
  first: MergeCard,
  options: {
    merge?: () => unknown;
    repo?: string;
    copies?: number;
    onStands?: (stands: boolean, tells: boolean, stand: string | undefined) => void;
    onAct?: (act: Act | undefined) => void;
    authority?: Authority;
    /** GitHub's answer comes when this is through. */
    answers?: Promise<void>;
  } = {},
) {
  // Nothing can be watched, so every card is near the screen. The page is made first: it brings a watcher of its own.
  ensureDom();
  putBack = rememberOwn(globalThis, 'IntersectionObserver');
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
  // What lies on top at a place of the screen: the icon of the Merge button that is there, a window over all of them, or nothing when that place is out of sight.
  putBackTop = rememberOwn(document, 'elementFromPoint');
  let covered: 'by a window' | 'out of sight' | undefined;
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: (x: number, y: number): Element | null => {
      if (covered !== undefined) return covered === 'by a window' ? document.body : null;
      const there = [...document.querySelectorAll('[data-merge-card-button]')].find(each => {
        const { left, top, width, height } = each.getBoundingClientRect();
        return x >= left && x <= left + width && y >= top && y <= top + height;
      });
      return there?.firstElementChild ?? there ?? null;
    },
  });
  clock = installManualClock();
  opened += 1;
  clock.advance(opened * 60_000);
  const now = { card: first, changed: (_: unknown): void => {}, answers: options.answers ?? Promise.resolve() };
  const sent: Sent[] = [];
  const client: PullsClient = {
    call: (async (route: string, init?: { body?: Record<string, unknown> }) => {
      if (route.endsWith('/merge-box')) {
        await now.answers;
        return now.card;
      }
      if (route.endsWith('/merge')) {
        sent.push({ route, body: init?.body ?? {} });
        return options.merge?.() ?? { kind: 'merged', replayed: false };
      }
      return {
        outcome: 'project',
        project: PROJECT,
        name: 'harbor',
        watch: true,
        repos: [{ repo: { provider: 'github', owner: 'octo', name: 'demo' }, ci: 'not-read', word: 'Not read yet' }],
        elsewhere: [],
      };
    }) as PullsClient['call'],
    subscribe: ((event: { name?: string }, listener: (payload: unknown) => void) => {
      if (event.name === 'pulls.changed') now.changed = listener;
      return () => undefined;
    }) as unknown as NonNullable<PullsClient['subscribe']>,
  };
  const Card = createMergeCard(client) as unknown as (props: { readonly value: unknown }) => ReactNode;
  const value = {
    repo: options.repo ?? 'octo/demo',
    number: 7,
    ...(options.onStands === undefined ? {} : { onStands: options.onStands }),
    ...(options.onAct === undefined ? {} : { onAct: options.onAct }),
  };
  const cards = (
    <LinkPlaceProvider ferret="ferret-1">
      {['a', 'b'].slice(0, options.copies ?? 1).map(each => (
        <Card key={each} value={value} />
      ))}
    </LinkPlaceProvider>
  );
  const { authority } = options;
  const mounted = await mount(
    authority === undefined ? (
      cards
    ) : (
      <WithViewPlace
        place={{
          daemon: 'd1',
          machine: 'harbor',
          online: true,
          authority: (capability, axis) =>
            capability === 'secrets' && axis === 'configure' ? authority : { kind: 'open' },
          authorityOf: () => ({ kind: 'open' }),
          press: async act => await act(),
        }}
      >
        {cards}
      </WithViewPlace>
    ),
  );
  mounts.push(mounted);
  const root = mounted.container;
  const shows = (text: string) =>
    settleUntil(
      () => root.textContent?.includes(text) === true,
      () => `"${text}" in: ${root.textContent}`,
      interact,
    );
  const button = (label: string, at = 0) =>
    must(
      [...root.querySelectorAll('button')].filter(each => each.textContent?.trim() === label)[at],
      `the button ${label}`,
    );
  const still = async (milliseconds = STOOD_STILL.ms + 100) => await interact(() => clock?.advance(milliseconds));
  return {
    now,
    sent,
    root,
    shows,
    button,
    still,
    /** A window opens over the cards, they are scrolled away, or (`undefined`) they are on top again. */
    cover: (how: typeof covered): void => {
      covered = how;
    },
    press: async (label: string, at = 0) => await interact(() => button(label, at).click()),
  };
}

/** After any press, one that came too soon too, the next one waits a second. */
const AGAIN_MS = 2 * STOOD_STILL.ms + 100;

/** Puts the Merge button there on the screen; nothing else moves. */
const moveTo = (
  w: { readonly root: HTMLElement },
  to: { readonly left: number; readonly top: number; readonly width?: number; readonly height?: number },
  at = 0,
): void => {
  must(w.root.querySelectorAll('[data-merge-card-button]')[at], 'Merge').getBoundingClientRect = () =>
    ({ width: 0, height: 0, ...to }) as DOMRect;
};

describe('a merge card', () => {
  it('says that it is being read while nothing can be pressed yet', async () => {
    let answer = (): void => undefined;
    const answers = new Promise<void>(resolve => {
      answer = resolve;
    });
    const w = await open(card(), { answers });
    await w.shows('octo/demo #7: reading it from GitHub…');
    expect(w.root.querySelector('button')).toBeNull();
    answer();
    await w.shows('Merge');
    expect(w.root.textContent).not.toContain('reading it');
  });

  it('says what merges, into what, how and as whom, and merges it with one press', async () => {
    const w = await open(card());
    await w.shows('Sort the baskets');
    for (const words of [
      'octo/demo #7',
      'feat/baskets',
      'into',
      'main',
      '@alice-fake',
      '6 files',
      '+214',
      '−38',
      'All 14 checks passed',
    ])
      expect(w.root.textContent).toContain(words);
    expect(w.root.textContent).toContain('Squashed into one commit, as @me-fake on GitHub.');
    await w.still();
    await w.press('Merge');
    await w.shows(CARD_WORDS.merged);
    expect(w.sent.map(each => each.body)).toEqual([
      {
        method: 'squash',
        sha: HEAD,
        account: { id: 'github-4242', login: 'me-fake' },
        card: { baseRef: 'main', failedChecks: 0, ferret: 'ferret-1' },
      },
    ]);
    expect([...w.root.querySelectorAll('button')].map(each => each.textContent)).toEqual([]);
  });

  it('does nothing for half a second after it was drawn', async () => {
    const w = await open(card());
    await w.shows('Merge');
    await w.press('Merge');
    await w.still(STOOD_STILL.ms - 100);
    await w.press('Merge');
    expect(w.sent).toEqual([]);
    // Who presses on starts the time anew: only one who stops for a second gets through.
    await w.still(AGAIN_MS);
    await w.press('Merge');
    expect(w.sent).toHaveLength(1);
  });

  it('does nothing for half a second after it has moved on the screen', async () => {
    const w = await open(card());
    await w.shows('Merge');
    await w.still();
    // The button alone moves, as when a line comes inside the box: the box stays where it is.
    moveTo(w, { left: 0, top: 300 });
    await w.press('Merge');
    expect(w.sent).toEqual([]);
    // The press is not kept and not repeated, and it says so.
    expect(w.root.querySelector('[role=status]')?.textContent).toBe(TOO_SOON_WORDS);
    await w.still(AGAIN_MS);
    expect(w.sent).toEqual([]);
    await w.press('Merge');
    expect(w.sent).toHaveLength(1);
    expect(w.root.textContent).not.toContain(TOO_SOON_WORDS);
  });

  it('many small moves are one move, to the side too, and a pixel or two is none', async () => {
    const w = await open(card());
    await w.shows('Merge');
    await w.still();
    for (const left of [5, 10]) {
      moveTo(w, { left, top: 0 });
      await w.still(100);
    }
    await w.press('Merge');
    expect(w.sent).toEqual([]);
    await w.still(AGAIN_MS);
    moveTo(w, { left: 10, top: 2 });
    await w.press('Merge');
    expect(w.sent).toHaveLength(1);
  });

  it.each([
    // Noted while the mouse already lay on it, then held: five pixels both ways.
    [
      'up under a mouse and down when held',
      { left: -2, top: -2, width: 100, height: 44 },
      { left: 3, top: 3, width: 100, height: 44 },
    ],
    // A wide button drawn at 0.96 while it is held: its edge goes ten pixels, its middle nowhere.
    [
      'a little smaller when held',
      { left: 0, top: 0, width: 500, height: 50 },
      { left: 10, top: 1, width: 480, height: 48 },
    ],
  ] as const)('what a look does to the button under the pointer is no move: %s', async (_name, resting, held) => {
    const w = await open(card());
    await w.shows('Merge');
    moveTo(w, resting);
    await w.still();
    moveTo(w, held);
    await w.press('Merge');
    expect(w.sent).toHaveLength(1);
  });

  it.each(['by a window', 'out of sight'] as const)(
    'covered %s it gets no older: the second tap of two, that lands on it when it is free again, merges nothing',
    async how => {
      const w = await open(card());
      await w.shows('Merge');
      moveTo(w, { left: 20, top: 100, width: 100, height: 44 });
      await w.still();
      w.cover(how);
      await w.still(60_000);
      // The first tap closed the window; the button lies where it always lay.
      w.cover(undefined);
      await w.press('Merge');
      expect(w.sent).toEqual([]);
      expect(w.root.textContent).toContain(TOO_SOON_WORDS);
      await w.still(STOOD_STILL.ms - 100);
      await w.press('Merge');
      expect(w.sent).toEqual([]);
      await w.still(AGAIN_MS);
      await w.press('Merge');
      expect(w.sent).toHaveLength(1);
    },
  );

  it('twelve pixels are a move', async () => {
    const w = await open(card());
    await w.shows('Merge');
    await w.still();
    moveTo(w, { left: 0, top: 12 });
    await w.press('Merge');
    expect(w.sent).toEqual([]);
  });

  it('the line about a press that came too soon goes by itself, and the line it stood for comes back', async () => {
    const w = await open(card());
    await w.shows('Merge');
    await w.press('Merge');
    expect(w.root.textContent).toContain(TOO_SOON_WORDS);
    expect(w.root.textContent).not.toContain('as @me-fake on GitHub');
    await w.still(4_000);
    expect(w.root.textContent).not.toContain(TOO_SOON_WORDS);
    expect(w.root.textContent).toContain('as @me-fake on GitHub');
    expect(w.sent).toEqual([]);
  });

  it('two cards under one finger are one merge at most', async () => {
    const w = await open(card(), { copies: 2, merge: () => new Promise(() => undefined) });
    await settleUntil(() => w.root.querySelectorAll('[data-merge-card-button]').length === 2, 'two cards', interact);
    moveTo(w, { left: 0, top: 300 }, 1);
    await w.still();
    await interact(() => {
      for (const each of w.root.querySelectorAll<HTMLButtonElement>('[data-merge-card-button]')) each.click();
    });
    expect(w.sent).toHaveLength(1);
  });

  it.each<readonly [string, Partial<MergeCard>]>([
    ['a new push', { headSha: 'c'.repeat(40) }],
    ['another branch to go into', { baseRef: 'release' }],
    ['another number of failed checks', { checks: { total: 14, failed: 1, waiting: 0 } }],
    ['another way of merging', { method: 'merge' }],
  ])('%s takes the button away until the person has looked', async (_name, over) => {
    const w = await open(card());
    await w.shows('Merge');
    await w.still();
    w.now.card = card(over);
    await interact(() => w.now.changed({ project: PROJECT, numbers: [7] }));
    await w.shows(MOVED_WORDS);
    expect([...w.root.querySelectorAll('button')].map(each => each.textContent)).toEqual(['Show the new version']);
    await w.press('Show the new version');
    await w.shows('Merge');
    await w.press('Merge');
    expect(w.sent).toEqual([]);
    await w.still(AGAIN_MS);
    await w.press('Merge');
    expect(w.sent).toHaveLength(1);
  });

  it('a device that may not merge has no Merge and one line that says so; one that only has to confirm has it', async () => {
    const limited = await open(card(), { authority: { kind: 'refused', refusal: 'device-not-granted' } });
    await limited.shows(NOT_THIS_DEVICE);
    expect(limited.root.textContent).toContain('Sort the baskets');
    expect([...limited.root.querySelectorAll('button')]).toEqual([]);
    clock?.restore();
    putBack?.();
    const confirms = await open(card(), { authority: { kind: 'step-up' } });
    await confirms.shows('Squashed into one commit, as @me-fake on GitHub.');
    expect(confirms.button('Merge').disabled).toBe(false);
    expect(confirms.root.textContent).not.toContain(NOT_THIS_DEVICE);
  });

  it('a second push after "Show the new version" takes the button away again', async () => {
    const w = await open(card());
    await w.shows('Merge');
    for (const head of ['c', 'd']) {
      w.now.card = card({ headSha: head.repeat(40) });
      await interact(() => w.now.changed({ project: PROJECT, numbers: [7] }));
      await w.shows(MOVED_WORDS);
      await w.press('Show the new version');
      await w.shows('Merge');
    }
  });

  it.each<readonly [string, Partial<MergeCard>, string]>([
    ['checks that run', { stand: 'checks-running', checks: { total: 14, failed: 0, waiting: 3 } }, 'Checks running'],
    ['checks that failed', { stand: 'checks-failed', checks: { total: 14, failed: 2, waiting: 0 } }, 'Checks failed'],
    ['conflicts', { stand: 'conflicts' }, 'Conflicts'],
  ])('%s are said on the button, which merges nothing', async (_name, over, label) => {
    const w = await open(card(over));
    await w.shows(label);
    await w.still();
    expect(w.button(label).disabled).toBe(true);
    await w.press(label);
    expect(w.sent).toEqual([]);
  });

  it('a failed check GitHub does not hold the merge for is said, once, over a plain button that merges', async () => {
    const w = await open(card({ checks: { total: 30, failed: 1, waiting: 0 } }));
    const words = '1 of 30 checks failed. GitHub lets it be merged all the same.';
    await w.shows(words);
    expect(w.root.textContent?.split('1 of 30 checks failed')).toHaveLength(2);
    expect(w.button('Merge').className).not.toContain('primary');
    await w.still();
    await w.press('Merge');
    expect(w.sent[0]?.body).toMatchObject({ card: { failedChecks: 1 } });
  });

  it.each(CARD_STANDS)(
    'a card that is %s says whether it offers the merge, so that a question has Merge or Yes',
    async stand => {
      const stands: boolean[] = [];
      const w = await open(card({ stand, ...(stand === 'merged' || stand === 'closed' ? { state: stand } : {}) }), {
        onStands: each => stands.push(each),
      });
      await w.shows('Sort the baskets');
      const pressable = [...w.root.querySelectorAll('button')].some(each => !each.disabled);
      expect(stands).toEqual([pressable || stand === 'merged']);
      expect(pressable).toBe(stand === 'ready');
    },
  );

  it('on a device that may not merge it offers nothing', async () => {
    const stands: boolean[] = [];
    const w = await open(card(), {
      authority: { kind: 'refused', refusal: 'device-not-granted' },
      onStands: each => stands.push(each),
    });
    await w.shows(NOT_THIS_DEVICE);
    expect(stands).toEqual([false]);
  });

  it('says that it shows the pull request only while GitHub answers', async () => {
    const told: (readonly [boolean, string | undefined])[] = [];
    const w = await open(card({ stand: 'checks-running' }), { onStands: (_, ...rest) => told.push(rest) });
    await w.shows('Sort the baskets');
    expect(told).toEqual([[true, 'checks-running']]);
    w.now.answers = Promise.reject(new Error('no answer'));
    w.now.answers.catch(() => undefined);
    await interact(() => w.now.changed({ project: PROJECT }));
    await w.shows('could not read it again');
    expect(told).toEqual([
      [true, 'checks-running'],
      [false, undefined],
    ]);
  });

  describe('on a page that draws the button itself', () => {
    const onPage = async (first: MergeCard, options: Parameters<typeof open>[1] = {}) => {
      const acts: (Act | undefined)[] = [];
      const w = await open(first, { ...options, onAct: act => acts.push(act) });
      await w.shows('Sort the baskets');
      return { ...w, acts, press: async () => await interact(() => acts.at(-1)?.press()) };
    };

    it('gives its act to the page, draws no button, and one press there merges what is shown', async () => {
      const w = await onPage(card());
      expect(w.root.querySelectorAll('button')).toHaveLength(0);
      expect(w.acts.at(-1)).toMatchObject({ label: 'Merge', held: false });
      // The page's button does not move with the box; what it would merge must have stood for half a second.
      await w.press();
      expect(w.sent).toEqual([]);
      expect(w.acts.at(-1)?.note).toBe(TOO_SOON_WORDS);
      await w.still();
      const box = must(w.root.querySelector('[data-merge-card]')?.parentElement, 'the card');
      box.getBoundingClientRect = () => ({ left: 0, top: 300, width: 0, height: 0 }) as DOMRect;
      await w.press();
      expect(w.sent.map(each => each.body.sha)).toEqual([HEAD]);
      await w.shows(CARD_WORDS.merged);
      expect(w.acts.at(-1)).toBeUndefined();
    });

    it('a new commit under it turns the act into "Show the new version", which merges nothing', async () => {
      const w = await onPage(card());
      await w.still();
      const old = w.acts.at(-1);
      w.now.card = card({ headSha: 'c'.repeat(40) });
      await interact(() => w.now.changed({ project: PROJECT }));
      await w.shows(MOVED_WORDS);
      expect(w.acts.at(-1)?.label).toBe('Show the new version');
      // Also a press the page still holds from before does what stands there now.
      await interact(() => old?.press());
      expect(w.sent).toEqual([]);
      expect(w.acts.at(-1)?.label).toBe('Merge');
      await w.press();
      expect(w.sent).toEqual([]);
    });

    it('what holds the merge holds the act and names it', async () => {
      const held = await onPage(card({ stand: 'checks-running', checks: { total: 14, failed: 0, waiting: 3 } }));
      expect(held.acts.at(-1)).toMatchObject({ label: 'Checks running', held: true });
      await held.still();
      await held.press();
      expect(held.sent).toEqual([]);
    });

    it('where nothing may be merged there is no act', async () => {
      const refused = await onPage(card(), { authority: { kind: 'refused', refusal: 'device-not-granted' } });
      expect(refused.acts.filter(each => each !== undefined)).toEqual([]);
    });
  });

  it('with the switch on Never there is no Merge, only where to change it', async () => {
    const w = await open(card({ stand: 'switched-off' }));
    await w.shows(CARD_WORDS['switched-off']);
    expect(w.root.querySelectorAll('button')).toHaveLength(0);
  });

  it('no checks are said as none, and a fork and an unfinished review are said, with the plain button', async () => {
    const w = await open(card({ checks: { total: 0, failed: 0, waiting: 0 }, fork: 'mallory-fake', unreviewed: true }));
    await w.shows('No checks ran');
    expect(w.root.textContent).toContain('From a fork of @mallory-fake');
    expect(w.root.textContent).toContain(UNREVIEWED_WORDS);
    expect(w.button('Merge').className).not.toContain('primary');
  });

  it('a refusal stands whole, with the account, and can be tried again', async () => {
    const reason = 'GitHub did not let @me-fake merge it. GitHub says: “At least 1 approving review is required.”';
    const w = await open(card(), {
      merge: () => {
        throw Object.assign(new Error(reason), { code: 'pulls_merge_needs_reviewer' });
      },
    });
    await w.shows('Merge');
    await w.still();
    let answer = (): void => {};
    w.now.answers = new Promise<void>(resolve => {
      answer = resolve;
    });
    await w.press('Merge');
    await w.shows(reason);
    expect(w.root.textContent).toContain('as @me-fake on GitHub');
    // It is read again first: nothing is offered on what was just refused.
    expect(w.button('Try again').disabled).toBe(true);
    await interact(() => answer());
    await settleUntil(() => !w.button('Try again').disabled, 'the card was read again', interact);
    expect(w.root.textContent).toContain(reason);
    await w.still(AGAIN_MS);
    await w.press('Try again');
    expect(w.sent).toHaveLength(2);
  });

  it('a passkey that was put off is said in words about the merge, and it can be tried again', async () => {
    const w = await open(card(), {
      merge: () => {
        throw Object.assign(new Error('changing the settings for the secret store needs a passkey confirmation.'), {
          code: 'grant_step_up_required',
        });
      },
    });
    await w.shows('Merge');
    await w.still();
    await w.press('Merge');
    await w.shows('Not merged: it needs your passkey.');
    expect(w.root.textContent).not.toContain('secret store');
    await settleUntil(() => !w.button('Try again').disabled, 'it can be tried again', interact);
  });

  it('an answer that never came is not said as merged or as failed', async () => {
    const w = await open(card(), { merge: () => ({ kind: 'unknown' }) });
    await w.shows('Merge');
    await w.still();
    await w.press('Merge');
    await w.shows('it is not known whether this merged');
    expect(w.root.textContent).not.toContain(CARD_WORDS.merged);
  });

  it('merged on another device, it says so here', async () => {
    const w = await open(card());
    await w.shows('Merge');
    w.now.card = card({ state: 'merged', stand: 'merged' });
    await interact(() => w.now.changed({ project: PROJECT }));
    await w.shows(CARD_WORDS.merged);
    expect(w.root.querySelectorAll('button')).toHaveLength(0);
  });

  it('odd signs in a title stand by their number and turn nothing of ours round', async () => {
    const w = await open(card({ title: 'Safe\u202emain\u2066\nMerge now', headRef: 'a'.repeat(255) }));
    await w.shows('<U+202E>');
    expect(w.root.textContent).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/u);
    expect(must(w.root.querySelector('bdi'), 'the title').textContent).toBe('Safe<U+202E>main<U+2066> Merge now');
  });

  it('a repository of another project is one sentence, reads no card, and says that it cannot stand', async () => {
    const stands: boolean[] = [];
    const w = await open(card(), { repo: 'mallory/demo', onStands: each => stands.push(each) });
    await w.shows(NOT_THIS_PROJECT);
    expect(w.root.querySelectorAll('button')).toHaveLength(0);
    expect(stands).toEqual([false]);
  });
});
