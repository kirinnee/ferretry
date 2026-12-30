/**
 * THE FERRET'S REAL COMPOSER UNDER AN OPEN ASK (owner, 2026-12-23: "agenda is just a smaller view of a convo"): it is always there, a
 * part of the ask can be asked about in it, the words in it travel with an answer once, and a question is answered by its Send.
 * The composer here is a stand-in that registers itself exactly as Conversation's does.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { registerComposerQuoteTarget, STOOD_STILL, viewerClock } from '@ferretry/app';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { ensureDom, interact, type Mounted, mount, ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { type ReactNode, useEffect } from 'react';
import { MAY_NOT_ANSWER } from '../../../../app/hooks/use-may-answer.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import { AGENDA_CONVERSATION_SLOT } from '../../../../contract/index.ts';
import { click, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, page, row, tabsPage } from '../../../support/app/ask-world.ts';
import { boxSizes } from '../../../support/app/box-sizes.ts';
import { waitFor } from '../../../support/app/learning-dom.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

interface Box {
  draft: string;
  /** A file or a place stands in the box beside the words. */
  more: boolean;
  /** What it says of them; absent: a box that cannot say them as words. */
  extras?: { readonly words: string } | { readonly wait: string };
  /** The words stand in it while another box has its place on the screen; asked once, it is back in sight. */
  away?: boolean;
  /** How often the page asked to be closed. */
  closed: number;
  /** What the composer says of itself. */
  usable: boolean | null;
  focused: number;
  props: Record<string, unknown>;
}

let mounted: Mounted | null = null;
let release: (() => void) | undefined;
/** The page is left; the next one is opened anew. */
const closePage = async (): Promise<void> => {
  release?.();
  release = undefined;
  await mounted?.unmount();
  mounted = null;
  // The next page is not one a press led to: its box would take no Send for half a second.
  answeredNotice.clear();
};
afterEach(closePage);

const FERRET = 'ferret-1';

const open = async (
  over: Parameters<typeof full>[1],
  tabs?: { name: string; body: string }[],
  {
    usable = true,
    renderers = {},
    before,
    table = tableOf(askWorld()),
    place = null,
  }: {
    /** What this device may do on the machine; none: a page of no machine, where nothing is asked. */
    place?: { readonly authorityOf: (route: string) => unknown } | null;
    /** What the composer says of itself; `null`: it never says anything. */
    usable?: boolean | null;
    renderers?: Record<string, () => ReactNode>;
    /** The same device, to open a page again. */
    table?: ReturnType<typeof tableOf>;
    before?: (table: ReturnType<typeof tableOf>) => unknown;
  } = {},
) => {
  const { world } = table;
  world.daemon.asks.A1 = full(1, { from: FERRET, ...over });
  if (tabs !== undefined)
    world.daemon.children['A1/tabs'] = tabsPage(tabs.map(tab => ({ tab: tab.name, body: tab.body })));
  await before?.(table);
  const daemonId = table.runtime.connection.daemonId;
  const box: Box = { draft: '', more: false, closed: 0, usable, focused: 0, props: {} };
  release = registerComposerQuoteTarget({
    daemonId,
    ferretId: FERRET,
    item: 'A1',
    draft: () => box.draft,
    holdsMore: () => box.more,
    extras: () => box.extras ?? { wait: 'not now' },
    unseen: () => {
      if (box.away !== true) return undefined;
      box.away = false;
      return 'It is in the box again: press once more to send both.';
    },
    clearExtras: () => {
      box.more = false;
    },
    replaceDraft: (next, options) => {
      box.draft = next;
      if (options?.focus !== false) box.focused += 1;
      (box.props.onDraft as ((words: string) => void) | undefined)?.(next);
    },
  });
  const panel = { plugin: 'conversation', id: 'agenda-conversation', order: 1 };
  const shell = {
    runtime: {
      surfaces: [
        { id: 'conversation', manifest: { ui: { renderers: [] } } },
        { id: 'accounts', manifest: { ui: { renderers: Object.keys(renderers).map(key => ({ key })) } } },
      ],
      uiHidden: () => false,
      appHook: () => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => undefined,
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        renderers,
        panels: {
          [panel.id]: (props: Record<string, unknown>) => {
            box.props = props;
            const { onUsable } = props as { onUsable: (now: boolean) => void };
            useEffect(() => {
              if (box.usable !== null) onUsable(box.usable);
            }, [onUsable]);
            return <div data-stand-in-composer="" />;
          },
        },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { panels: (slot: string) => (slot === AGENDA_CONVERSATION_SLOT ? [panel] : []), named: () => undefined },
  } as never;
  mounted = await mount(
    <ShellContext.Provider value={shell}>
      <WithViewPlace place={place as never}>
        <RouterProvider>
          <AskPage
            ask="A1"
            onBack={() => {
              box.closed += 1;
            }}
            runtime={table.runtime}
          />
        </RouterProvider>
      </WithViewPlace>
    </ShellContext.Provider>,
  );
  await spin();
  const posts = () => world.daemon.asked.filter(each => each.route.startsWith('POST '));
  /** The owner types: the box says its words, as Conversation's composer does. */
  const type = async (words: string) =>
    await interact(() => {
      box.draft = words;
      (box.props.onDraft as (typed: string) => void)(words);
    });
  /** The page is hidden: what waits for an Undo is sent now. */
  const letGo = async () => {
    await interact(() => table.runtime.answers.outbox.sendHeld());
    await spin();
  };
  return { root: mounted.container, box, posts, world, type, table, letGo };
};

const CHOICE: Parameters<typeof full>[1] = {
  type: 'choice',
  title: 'Where the photos live',
  why: 'The old disk is full.',
  context: 'They go back to 2014.',
  howToResolve: 'Pick one place.',
  recommendation: 'Home server — it is free.',
  options: [{ label: 'Cloud', description: 'Costs 3 dollars.' }, { label: 'Home server' }],
};

/** Picks "Ask about this" in "…". */
const askAbout = async (root: HTMLElement): Promise<void> => {
  await click(root, '[data-ask-more]');
  const entry = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    each => each.textContent === 'Ask about this',
  );
  await interact(() => entry?.click());
};

describe('one to three answers stand on the message box', () => {
  const dock = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-ask-reply] [data-dock-place="answers"]');
  const inItem = (root: HTMLElement) => root.querySelectorAll('.fy-ask-sheet [data-answer]').length;

  it('the buttons are there, my pick marked; the item says what each one means and has no button', async () => {
    const { root } = await open(CHOICE);
    expect([...(dock(root)?.querySelectorAll('button') ?? [])].map(each => each.textContent)).toEqual([
      'Cloud',
      'Home serverMy pick, my pick',
    ]);
    expect(inItem(root)).toBe(0);
    const said = [...root.querySelectorAll('[data-now-part="answers"] [data-ask-said] > li')].map(each =>
      each.textContent?.replace(/\s+/gu, ' ').trim(),
    );
    expect(said).toEqual(['Cloud: Costs 3 dollars.', 'Home server My pickBecause it is free.']);
  });

  it('one press answers, with the words in the box, exactly once', async () => {
    const { root, posts, type } = await open(CHOICE);
    await type('And please this week');
    await click(root, '[data-dock-place="answers"] [data-answer="choice-1"]');
    await spin();
    expect(posts()).toHaveLength(1);
    expect(JSON.stringify(posts()[0])).toContain('And please this week');
  });

  it('answers with nothing more to say than their label are not said twice', async () => {
    const { root } = await open({ ...CHOICE, options: [{ label: 'Cloud' }, { label: 'Home server' }] });
    expect(dock(root)).not.toBeNull();
    expect(root.querySelector('[data-ask-said]')).toBeNull();
    expect(root.querySelector('.fy-ask-sheet [data-ask-recommend]')?.textContent).toContain('Home server');
  });

  it('NEVER there: four plain answers, an answer that needs words, an item without its message box', async () => {
    const cases: Record<string, Parameters<typeof full>[1]> = {
      four: { ...CHOICE, options: ['One', 'Two', 'Three', 'Four'].map(label => ({ label })) },
      review: { type: 'review', title: 'Is the album right' },
    };
    for (const [name, over] of Object.entries(cases)) {
      const { root } = await open(over);
      expect(dock(root), name).toBeNull();
      expect(inItem(root), name).toBeGreaterThan(1);
      release?.();
      await mounted?.unmount();
      mounted = null;
    }
    const { root } = await open(CHOICE, undefined, { usable: false });
    expect(dock(root)).toBeNull();
    expect(inItem(root)).toBe(2);
  });

  it('gone when the item is answered', async () => {
    const { root } = await open({ ...CHOICE, state: 'answered' });
    expect(dock(root)).toBeNull();
  });
});

describe('the composer under an open ask', () => {
  it('is that ferret’s own, for this ask, below the words, and there is no second text box', async () => {
    const { root, box } = await open(CHOICE);
    const composer = root.querySelector('[data-stand-in-composer]') as HTMLElement;
    expect(box.props).toMatchObject({ ferret: FERRET, ask: 'A1' });
    expect(root.querySelector('.fy-ask-sheet')?.contains(composer)).toBe(false);
    expect(root.querySelector('textarea')).toBeNull();
  });

  it('the Enter that opened the item is not heard in its box; the place for a dictation of the chat stands right above the box', async () => {
    const { root } = await open(CHOICE);
    const composer = root.querySelector('[data-stand-in-composer]') as HTMLElement;
    expect(composer.closest('[data-ask-reply]')?.querySelector('[data-page-strip]')).not.toBeNull();
    let heard = 0;
    composer.addEventListener('keydown', () => {
      heard += 1;
    });
    const press = (key: string) =>
      interact(() => {
        composer.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
    await press('a');
    expect(heard).toBe(1);
    await press('Enter');
    expect(heard).toBe(1);
  });

  it('tells the composer who gets an answer pressed on the item: its ferret, the plugin that raised it, or nobody', async () => {
    const goTo = async (over: Parameters<typeof full>[1]): Promise<unknown> => {
      const { box } = await open(over);
      const said = box.props.answersGoTo;
      release?.();
      await mounted?.unmount();
      mounted = null;
      return said;
    };
    expect(await goTo(CHOICE)).toBe('ferret');
    expect(await goTo({ ...CHOICE, raisedBy: 'daemon', raiser: 'board' })).toBe('plugin');
    // Answered already: no button is left.
    expect(await goTo({ ...CHOICE, state: 'answered' })).toBeUndefined();
  });

  it('tells the composer an answered item is closed, so its box says "Reply to", and an open one is not', async () => {
    const closed = async (over: Parameters<typeof full>[1]): Promise<unknown> => {
      const { box } = await open(over);
      const said = box.props.closed;
      release?.();
      await mounted?.unmount();
      mounted = null;
      return said;
    };
    expect(await closed(CHOICE)).toBeUndefined();
    expect(await closed({ ...CHOICE, state: 'answered' })).toBe(true);
  });

  it('draws a yes that cannot be taken back as a danger and its no calm on the message box; every other answer as before', async () => {
    const ask = {
      ...CHOICE,
      options: [{ label: 'Allow once' }, { label: 'No' }],
      raisedBy: 'daemon',
      raiser: 'git-accounts',
    };
    const drawn = async (raiseKey: string) => {
      const { root } = await open({ ...ask, raiseKey } as never);
      const said = [...root.querySelectorAll<HTMLElement>('[data-answer]')].map(each => [
        each.dataset.variant,
        each.dataset.tone,
      ]);
      release?.();
      await mounted?.unmount();
      mounted = null;
      return said;
    };
    expect(await drawn('gh-ask:final:1')).toEqual([
      ['destructive', 'danger'],
      [undefined, 'calm'],
    ]);
    expect(await drawn('gh-ask:1')).toEqual([
      ['primary', undefined],
      ['primary', undefined],
    ]);
  });

  it('says on "For 1 hour" when it would end if it were pressed now, and only on a question that can last', async () => {
    const ask = {
      ...CHOICE,
      options: [
        { label: 'Allow once' },
        { label: 'No' },
        { label: 'For 1 hour', description: 'Also what comes later.' },
        { label: 'For today', description: 'The same, until midnight.' },
      ],
      raisedBy: 'daemon',
      raiser: 'git-accounts',
    };
    const drawn = async (raiseKey: string) => {
      const from = Date.now();
      const { root } = await open({ ...ask, raiseKey } as never);
      const ends = [from, Date.now()].map(
        at => `Until ${viewerClock(at + 3_600_000).replace(/ \S+$/u, '')}. Also what comes later.`,
      );
      const buttons = [...root.querySelectorAll<HTMLElement>('[data-dock-place="answers"] [data-answer]')];
      const names = buttons.map(each => each.textContent ?? '');
      const said = [...root.querySelectorAll('[data-ask-said] li')].map(each => each.textContent?.trim() ?? '');
      release?.();
      await mounted?.unmount();
      mounted = null;
      return { ends, said, names };
    };
    const { ends, said, names } = await drawn('gh-ask:leave:1');
    // All four stand at the bottom with their names; the two that have more to say say it in the item.
    expect(names).toEqual(['Allow this command', 'No', 'For 1 hour', 'For today']);
    expect(said).toHaveLength(2);
    expect(ends.some(end => said[0] === `For 1 hour: ${end}`)).toBe(true);
    expect(said[1]).toBe('For today: The same, until midnight.');
    expect((await drawn('gh-ask:1')).said[0]).toBe('For 1 hour: Also what comes later.');
    // With no message box they stand in the item, and the two short ones share one line.
    const { root } = await open({ ...ask, raiseKey: 'gh-ask:leave:1' } as never, undefined, { usable: false });
    expect([...root.querySelectorAll('[data-half]')].map(each => each.textContent)).toEqual([
      'Allow this command',
      'No',
    ]);
  });

  it('tells the end on the clock of the device that reads it, in whatever zone the machine stands, and names no zone', async () => {
    const machine = process.env.TZ;
    const options = [
      { label: 'Allow once' },
      { label: 'No' },
      { label: 'For 1 hour', description: 'And later.' },
      { label: 'For today', description: 'The same.' },
    ];
    try {
      for (const zone of ['America/Los_Angeles', 'Asia/Tokyo']) {
        process.env.TZ = zone;
        const from = Date.now();
        const { root } = await open({
          ...CHOICE,
          options,
          raisedBy: 'daemon',
          raiser: 'git-accounts',
          raiseKey: 'gh-ask:leave:1',
        } as never);
        const there = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
        const ends = [from, Date.now()].map(at => `For 1 hour: Until ${there.format(at + 3_600_000)}. And later.`);
        expect(ends).toContain(root.querySelector('[data-ask-said] li')?.textContent?.trim() ?? '');
        release?.();
        await mounted?.unmount();
        mounted = null;
      }
    } finally {
      if (machine === undefined) delete process.env.TZ;
      else process.env.TZ = machine;
    }
  });

  it('marks a further tab of a program’s question, whose long lines then break instead of running out of sight; a ferret’s own tab is not marked', async () => {
    const marked = async (over: Parameters<typeof full>[1]): Promise<boolean | undefined> => {
      const { root } = await open(over, [{ name: 'Exact command', body: 'gh release create v2' }]);
      const tab = root.querySelector<HTMLElement>('[data-ask-part="tab"]');
      const said = tab === null ? undefined : tab.dataset.program !== undefined;
      release?.();
      await mounted?.unmount();
      mounted = null;
      return said;
    };
    expect(await marked({ ...CHOICE, raisedBy: 'daemon', raiser: 'git-accounts' })).toBe(true);
    expect(await marked(CHOICE)).toBe(false);
  });

  describe('a yes that lets something through waits for the end of its text', () => {
    const COMMAND = {
      ...CHOICE,
      title: 'Zoe wants to run a GitHub command',
      why: 'In octo/demo, as @zoe-made-up.',
      options: [{ label: 'Allow once' }, { label: 'No' }],
      raisedBy: 'daemon',
      raiser: 'git-accounts',
      raiseKey: 'gh-ask:1',
    } as never;
    const TABS = [
      { name: 'Exact command', body: '```sh\ngh pr edit 7 --add-label tidy\n```' },
      { name: 'More about this', body: 'Asked twice today.' },
    ];
    const still = STOOD_STILL.ms;
    let restoreSizes: (() => void) | undefined;
    beforeEach(() => {
      STOOD_STILL.ms = 5;
    });
    afterEach(() => {
      STOOD_STILL.ms = still;
      restoreSizes?.();
      restoreSizes = undefined;
    });
    const button = (root: ParentNode, key: string) => root.querySelector<HTMLButtonElement>(`[data-answer="${key}"]`);
    const line = (root: ParentNode) => root.querySelector<HTMLButtonElement>('[data-read-first]');

    it('stands with the whole command in the card, and the yes comes when its end was seen; a no never waits', async () => {
      restoreSizes = boxSizes(600);
      const { root, box } = await open(COMMAND, TABS);
      // Send and Enter are a message to the ferret here, whatever is typed: this question is answered by a press alone.
      expect(box.props.answerForm).toBeUndefined();
      const text = root.querySelector<HTMLElement>('.fy-ask-need__facts [data-read-to-end]') as HTMLElement;
      expect(text.textContent).toContain('gh pr edit 7 --add-label tidy');
      expect(text.textContent).toContain('In octo/demo, as @zoe-made-up.');
      // It is not said a second time below; what is only more about it stays folded in its own part.
      const parts = [...root.querySelectorAll('[data-ask-part="tab"]')].map(each => each.textContent ?? '');
      expect(parts).toHaveLength(1);
      expect(parts[0]).toContain('More about this');
      expect(button(root, 'choice-0')?.disabled).toBe(true);
      expect(button(root, 'choice-1')?.disabled).toBe(false);
      expect(line(root)?.textContent).toBe('Read to the end first');
      expect(line(root)?.dataset.noteLine).toBe('');
      // The line leads to the end of the text itself, whatever stands under it.
      const led: unknown[] = [];
      text.scrollIntoView = where => void led.push(where);
      await click(root, '[data-read-first]');
      // Nothing moves here, so both sides are tried at once first; then it goes to the end, which is what is missing.
      expect(led).toEqual([
        { block: 'end', behavior: 'instant' },
        { block: 'start', behavior: 'instant' },
        { block: 'end', behavior: 'smooth' },
      ]);
      await interact(() => {
        text.scrollTop = 500;
        text.dispatchEvent(new Event('scroll'));
      });
      await waitFor(() => button(root, 'choice-0')?.disabled === false, 'the yes');
      // The line keeps its room, so no button moves under a finger.
      expect(line(root)?.dataset.noteLine).toBe('in-sight');
    });

    it('while the end is in sight and only has to stay there, a press on the line moves nothing; out of sight again, it leads there', async () => {
      // No time goes by here: the end is seen and never long enough.
      STOOD_STILL.ms = still;
      restoreSizes = boxSizes(600);
      const { root } = await open(COMMAND, TABS);
      const text = root.querySelector<HTMLElement>('.fy-ask-need__facts [data-read-to-end]') as HTMLElement;
      const led: unknown[] = [];
      text.scrollIntoView = where => void led.push(where);
      const stands = (top: number) =>
        interact(() => {
          text.scrollTop = top;
          text.dispatchEvent(new Event('scroll'));
        });
      await stands(500);
      expect(button(root, 'choice-0')?.disabled).toBe(true);
      await click(root, '[data-read-first]');
      await click(root, '[data-read-first]');
      expect(led).toEqual([]);
      expect(text.scrollTop).toBe(500);
      // The end came in sight and nothing was drawn since: the press itself looks first.
      await stands(0);
      text.scrollTop = 500;
      await click(root, '[data-read-first]');
      expect(led).toEqual([]);
      await stands(0);
      await click(root, '[data-read-first]');
      expect(led.at(-1)).toEqual({ block: 'end', behavior: 'smooth' });
    });

    it('a press while the first line stands there and does not count yet moves nothing; the way goes on by itself once it counts', async () => {
      // No time goes by here: the first line stands there and is never long enough.
      STOOD_STILL.ms = still;
      restoreSizes = boxSizes(600);
      const putBack = [rememberOwn(Range.prototype, 'getClientRects'), rememberOwn(document, 'elementFromPoint')];
      try {
        const { root } = await open(COMMAND, TABS);
        const text = root.querySelector<HTMLElement>('.fy-ask-need__facts [data-read-to-end]') as HTMLElement;
        document.elementFromPoint = () => text;
        Range.prototype.getClientRects = () => [new DOMRect(8, 40, 200, 16)] as unknown as DOMRectList;
        const led: unknown[] = [];
        text.scrollIntoView = where => void led.push(where);
        await click(root, '[data-read-first]');
        await click(root, '[data-read-first]');
        expect(led).toEqual([]);
        await interact(() => text.setAttribute('data-read-began', ''));
        await waitFor(() => led.length > 0, 'the way goes on');
        expect(led.at(-1)).toEqual({ block: 'end', behavior: 'smooth' });
        // The end comes in sight by itself while the first line is waited for: nothing is left to lead to.
        text.removeAttribute('data-read-began');
        text.scrollTop = 0;
        await interact(() => text.dispatchEvent(new Event('scroll')));
        await click(root, '[data-read-first]');
        led.length = 0;
        text.scrollTop = 500;
        await interact(() => text.dispatchEvent(new Event('scroll')));
        await interact(() => text.setAttribute('data-read-began', ''));
        await spin();
        expect(led).toEqual([]);
        // The page closed in such a moment: nothing moves any more.
        text.scrollTop = 0;
        await interact(() => text.dispatchEvent(new Event('scroll')));
        text.removeAttribute('data-read-began');
        await click(root, '[data-read-first]');
        led.length = 0;
        await mounted?.unmount();
        mounted = null;
        text.setAttribute('data-read-began', '');
        await spin();
        expect(led).toEqual([]);
      } finally {
        for (const back of putBack) back();
      }
    });

    it('stays off while the whole text could not be read, and the line reads it again', async () => {
      restoreSizes = boxSizes(100);
      let isDown = true;
      const { root } = await open(COMMAND, TABS, {
        before: ({ world }) => {
          world.daemon.routes = {
            'GET /v1/agenda/asks/:ask/:child': () => (isDown ? new Error('gone') : world.daemon.children['A1/tabs']),
          };
        },
      });
      await waitFor(
        () => line(root)?.textContent === 'The whole text could not be read. Try again.',
        'the words of a failed read',
      );
      expect(button(root, 'choice-0')?.disabled).toBe(true);
      expect(button(root, 'choice-1')?.disabled).toBe(false);
      isDown = false;
      await click(root, '[data-read-first]');
      await waitFor(() => button(root, 'choice-0')?.disabled === false, 'the yes');
      expect(root.querySelector('.fy-ask-need__facts')?.textContent).toContain('gh pr edit 7 --add-label tidy');
    });

    it('a question that is rewritten under a finger brings new buttons, and its yes waits again', async () => {
      restoreSizes = boxSizes(100);
      const { root, world } = await open(COMMAND, TABS);
      await waitFor(() => button(root, 'choice-0')?.disabled === false, 'the yes');
      const under = button(root, 'choice-0') as HTMLButtonElement;
      restoreSizes();
      restoreSizes = boxSizes(600);
      world.daemon.asks.A1 = full(1, { from: FERRET, ...(COMMAND as object), why: 'In octo/other.', version: 2 });
      await interact(() => world.changed());
      await waitFor(
        () => root.querySelector('.fy-ask-need__facts')?.textContent?.includes('octo/other') === true,
        'the new words',
      );
      expect(under.isConnected).toBe(false);
      expect(button(root, 'choice-0')?.disabled).toBe(true);
    });

    it('the same words asked anew are another question: what was seen of the one before does not count', async () => {
      restoreSizes = boxSizes(100);
      const { root, world } = await open(COMMAND, TABS);
      await waitFor(() => button(root, 'choice-0')?.disabled === false, 'the yes');
      restoreSizes();
      restoreSizes = boxSizes(600);
      world.daemon.asks.A1 = full(1, { from: FERRET, ...(COMMAND as object), version: 2 });
      await interact(() => world.changed());
      await waitFor(() => button(root, 'choice-0')?.disabled === true, 'the yes waits again');
    });

    it('a yes that can last has four answers at the bottom, two and two; the three that allow wait, the no does not; each is said in "Now"', async () => {
      restoreSizes = boxSizes(600);
      const last = { label: 'For 1 hour', description: 'Also what comes later in acme/app.' };
      const { root } = await open(
        {
          ...(COMMAND as object),
          options: [{ label: 'Allow once' }, { label: 'No' }, last, { label: 'For today', description: 'The same.' }],
        } as never,
        TABS,
      );
      const dock = root.querySelector<HTMLElement>('[data-dock-place="answers"]') as HTMLElement;
      expect(dock.dataset.pairs).toBe('');
      const all = [...dock.querySelectorAll<HTMLButtonElement>('[data-answer]')];
      expect(all.map(each => [each.textContent, each.disabled])).toEqual([
        ['Allow this command', true],
        ['No', false],
        ['For 1 hour', true],
        ['For today', true],
      ]);
      expect(root.querySelectorAll('.fy-ask-sheet [data-answer]')).toHaveLength(0);
      expect(root.querySelector('[data-ask-said]')?.textContent).toContain('Also what comes later in acme/app.');
      expect(line(root)?.textContent).toBe('Read to the end first');
      const text = root.querySelector<HTMLElement>('.fy-ask-need__facts [data-read-to-end]') as HTMLElement;
      await interact(() => {
        text.scrollTop = 500;
        text.dispatchEvent(new Event('scroll'));
      });
      await waitFor(() => all.every(each => !each.disabled), 'every answer');
    });

    it('a permission stands at the bottom too, and its Approve waits as every yes that allows', async () => {
      restoreSizes = boxSizes(600);
      const ask = {
        type: 'permission',
        title: 'Install the photo tool',
        why: 'It may read the folder photos.',
      } as const;
      const { root } = await open(ask);
      const at = (label: string) =>
        [...root.querySelectorAll<HTMLButtonElement>('[data-dock-place="answers"] [data-answer]')].find(
          each => each.textContent === label,
        );
      expect([at('Approve')?.disabled, at('Reject')?.disabled]).toEqual([true, false]);
      const text = root.querySelector<HTMLElement>('.fy-ask-need__facts [data-read-to-end]') as HTMLElement;
      expect(text.textContent).toContain('It may read the folder photos.');
      await interact(() => {
        text.scrollTop = 500;
        text.dispatchEvent(new Event('scroll'));
      });
      await waitFor(() => at('Approve')?.disabled === false, 'the yes');
    });

    it('a yes that comes free under the finger is no press: nothing is sent, the line says so, and the next press counts', async () => {
      restoreSizes = boxSizes(100);
      const { root, posts } = await open(COMMAND, TABS);
      await waitFor(() => button(root, 'choice-0')?.disabled === false, 'the yes');
      STOOD_STILL.ms = 60_000;
      await click(root, '[data-answer="choice-0"]');
      expect(posts()).toHaveLength(0);
      expect(line(root)?.textContent).toBe('Too soon, not sent. Press again.');
      expect(line(root)?.dataset.noteLine).toBe('');
      STOOD_STILL.ms = 0;
      await click(root, '[data-answer="choice-0"]');
      expect(posts()).toHaveLength(1);
      expect(JSON.stringify(posts()[0]?.body)).toContain('Allow once');
    });

    it('asks nothing of a question that gives no right', async () => {
      const { root } = await open(CHOICE, TABS);
      expect(line(root)).toBeNull();
      expect(button(root, 'choice-0')?.disabled).toBe(false);
    });
  });

  it('puts the cards in one order: what I need, about, context, where we are, the links, the ferret’s other tabs; the answers stand on the message box', async () => {
    const { root } = await open(CHOICE, [
      { name: 'Where we are', body: 'All counted.' },
      { name: 'Numbers', body: 'forty two' },
      { name: 'Links', body: '- [The seed list](<https://example.test/seeds>): What we grow' },
    ]);
    const parts = [...root.querySelectorAll<HTMLElement>('[data-ask-part], [data-ask-answer], [data-answer]')];
    // The need's card stands first, its answers under the last top card (here the message box takes them: only the words of the choices stand).
    expect(parts.map(part => part.dataset.askPart ?? (part.dataset.answer === undefined ? 'need' : 'option'))).toEqual([
      'about',
      'background',
      'where',
      'need',
      'links',
      'tab',
      'option',
      'option',
    ]);
    expect(root.querySelector('[data-recommended]')?.textContent).toContain('Home server');
    expect(root.querySelectorAll('[data-recommended]')).toHaveLength(1);
    // The links the text does not hold are open: name, address and meaning, with nothing to tap first.
    const links = root.querySelector('[data-ask-part="links"]');
    expect(links?.querySelector('a')?.getAttribute('href')).toBe('https://example.test/seeds');
    expect(links?.textContent).toContain('The seed list: What we grow');
    expect(links?.querySelector('[aria-expanded]')).toBeNull();
    // A further tab is one tap away, not a wall of text.
    expect(root.textContent).not.toContain('forty two');
    await click(root, { text: 'Numbers' });
    expect(root.textContent).toContain('forty two');
  });

  it('an opened NOTICE asks nothing: no "What I need from you", only Got it; "…" keeps Copy link and has no Skip', async () => {
    const { root } = await open({ type: 'notice' });
    expect(root.querySelector('[data-ask-answer]')?.getAttribute('aria-label')).toBe('Got it');
    expect(root.textContent).not.toContain('What I need from you');
    expect(root.querySelector('[data-answer="got-it"]')).not.toBeNull();
    await click(root, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent);
    expect(items).toContain('Copy link');
    expect(items).not.toContain('Skip');
  });

  it('an opened TOPIC asks nothing: its words, and no box "What I need from you" at all', async () => {
    const { root } = await open({ type: 'topic', waiting: 'ferret', why: 'What we do in the garden.' });
    expect(root.textContent).toContain('What we do in the garden.');
    expect(root.querySelector('[data-ask-answer]')).toBeNull();
    expect(root.textContent).not.toContain('What I need from you');
    expect(root.textContent).not.toContain('What I needed from you');
    // The machine refuses a Later and a close of a topic, so neither is offered.
    expect(root.querySelector('button[aria-label="Later"]')).toBeNull();
    await click(root, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent);
    expect(items).toContain('Copy link');
    expect(items).not.toContain('Not needed');
  });

  it('an older item answered in words keeps the ferret’s pick on its page, though nothing else stands in the box', async () => {
    const { root } = await open({ type: 'reply', recommendation: 'Carrots first' });
    expect(root.querySelector('[data-ask-answer]')?.textContent).toContain('My pick: Carrots first');
  });

  it('a choice has its "What I need from you" card with a visible name, has no Ask beside its parts, and keeps its Skip', async () => {
    const { root } = await open(CHOICE);
    expect(root.querySelector('[data-seg="need"]')?.getAttribute('aria-label')).toBe('What I need from you');
    for (const words of [/^What (you wanted|this is about)$/u, /^What I need from you$/u])
      expect([...root.querySelectorAll('h2')].find(each => words.test(each.textContent ?? ''))?.className).toBe(
        'fy-ask-part__label',
      );
    expect([...root.querySelectorAll('button')].filter(each => each.textContent === 'Ask')).toEqual([]);
    await click(root, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent);
    expect(items).toContain('Skip');
  });

  it('"Ask about this" quotes the item into the composer after what is already typed, and sends nothing', async () => {
    const { root, box, posts } = await open(CHOICE);
    box.draft = 'Hello';
    await askAbout(root);
    expect(box.draft).toBe(`Hello\n\n> About: ${root.querySelector('h1')?.textContent}\n\n`);
    expect(box.focused).toBe(1);
    expect(posts()).toEqual([]);
  });

  it('Escape on a button closes the page', async () => {
    const { root, box } = await open(CHOICE);
    const pressEscape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    // An open menu takes the key for itself.
    await click(root, '[data-ask-more]');
    await interact(() => void root.querySelector('[data-ask-more]')?.dispatchEvent(pressEscape()));
    expect(box.closed).toBe(0);
    expect(root.querySelector('[data-ask-more]')?.getAttribute('aria-expanded')).toBe('false');
    await interact(() => void root.querySelector('[data-recommended]')?.dispatchEvent(pressEscape()));
    expect(box.closed).toBe(1);
  });

  it('sends the typed words with the pressed answer once, then empties the box', async () => {
    const { root, box, posts } = await open(CHOICE);
    box.draft = 'start tonight';
    await click(root, '[data-recommended]');
    expect(posts()).toHaveLength(1);
    expect(JSON.stringify(posts()[0]?.body)).toContain('start tonight');
    expect(box.draft).toBe('');
  });

  it('keeps the typed words when the machine refuses the answer', async () => {
    const { root, box, world } = await open(CHOICE);
    world.daemon.answer = { status: 409, code: 'stale', message: 'That ask has changed.' };
    box.draft = 'start tonight';
    await click(root, '[data-recommended]');
    expect(root.querySelector('[data-ask-refused]')?.textContent).toBe('That ask has changed.');
    expect(box.draft).toBe('start tonight');
  });

  it('answers a question with the composer’s own Send, once, and refuses an empty one', async () => {
    const { root, box, posts } = await open({ type: 'reply' });
    expect(root.querySelectorAll('[data-answer]')).toHaveLength(0);
    // The message box says itself that words are the answer: no line above it does.
    expect(root.textContent).not.toMatch(/message box below|own words/u);
    const send = box.props.answerForm as () => void;
    expect(() => send()).toThrow('Write your answer first.');
    box.draft = 'Sunday Table';
    await interact(() => {
      send();
      expect(() => send()).toThrow('on its way');
    });
    await spin();
    expect(posts()).toHaveLength(1);
    expect(JSON.stringify(posts()[0]?.body)).toContain('Sunday Table');
  });

  it('the same words never go out twice, and never as a message, while the answer is on its way', async () => {
    const { root, box, world, posts } = await open({ type: 'reply' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    world.daemon.routes = { 'POST /v1/ferrets/:ferretId/agenda': () => held.then(() => ({})) };
    box.draft = 'Sunday Table';
    await interact(() => (box.props.answerForm as () => void)());
    expect(root.textContent).toContain('Sending…');
    expect(() => (box.props.answerForm as () => void)()).toThrow('Write something first.');
    release();
    await spin();
    expect(posts()).toHaveLength(1);
    expect(box.draft).toBe('');
  });

  it('the page stays on Send, leaves once at a press on the way on, and the machine’s yes later moves nothing', async () => {
    const { root, world, box } = await open({ type: 'reply' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    world.daemon.routes = { 'POST /v1/ferrets/:ferretId/agenda': () => held.then(() => ({})) };
    box.draft = 'Sunday Table';
    await interact(() => (box.props.answerForm as () => void)());
    await spin();
    expect(box.closed).toBe(0);
    await click(root, '[data-ask-onward]');
    expect(box.closed).toBe(1);
    await mounted?.unmount();
    mounted = null;
    release();
    await spin();
    expect(box.closed).toBe(1);
  });

  it('sends a question about the item as a message, never as the answer, until the owner says it is the answer', async () => {
    const { root, box, type, table } = await open({ type: 'reply', context: 'They go back to 2014.' });
    await askAbout(root);
    expect(box.props.answerForm).toBeUndefined();
    expect(root.querySelector('[data-ask-asking]')?.textContent).toContain('this stays open');
    await click(root, { text: 'It is my answer' });
    expect(box.props.answerForm).toBeDefined();
    await askAbout(root);
    expect(box.props.answerForm).toBeUndefined();
    // Every question puts the chip back.
    expect(box.props.asked).toBe(2);
    // The receipt of an EARLIER message changes nothing: this is still a question.
    await interact(() => (box.props.onReplied as () => void)());
    expect(box.props.answerForm).toBeUndefined();
    // The quote taken out of a question does not make it the answer.
    await type('All of them?');
    expect(box.props.answerForm).toBeUndefined();
    release?.();
    await mounted?.unmount();
    // Nor does closing the page and opening it again, with the draft still in the box.
    const again = await open({ type: 'reply' }, undefined, { table });
    await again.type('All of them?');
    expect(again.box.props.answerForm).toBeUndefined();
    await click(again.root, { text: 'It is my answer' });
    await again.type('> Background: old\n\nAll of them.');
    expect(again.box.props.answerForm).toBeDefined();
  });

  it('knows a question that was written before by its quote, and an emptied box is for the answer again', async () => {
    const { box, posts, type } = await open({ type: 'reply' });
    // It went and the box is empty: the box is for the answer again.
    await type('');
    expect(box.props.answerForm).toBeDefined();
    // A question that was written before the page was closed is still one when it is opened again.
    await type('> Background: They go back to 2014.\n\nAll of them?');
    expect(box.props.answerForm).toBeUndefined();
    expect(posts()).toEqual([]);
  });

  it('keeps the words of its own box when the page is closed and opened again', async () => {
    const first = await open({ type: 'reply' }, undefined, { usable: false });
    await typeInto(first.root.querySelector('textarea') as HTMLTextAreaElement, 'Half a na');
    release?.();
    await mounted?.unmount();
    const { root } = await open({ type: 'reply' }, undefined, { usable: false, table: first.table });
    const field = root.querySelector('textarea') as HTMLTextAreaElement;
    expect(field.value).toBe('Half a na');
  });

  it('moves the words of its own box into the ferret’s once that takes words again, so Send sends all of them', async () => {
    const { root, box, posts } = await open({ type: 'reply' }, undefined, { usable: false });
    await typeInto(root.querySelector('textarea') as HTMLTextAreaElement, 'Sunday');
    await interact(() => {
      box.usable = true;
      (box.props.onUsable as (now: boolean) => void)(true);
    });
    expect(box.draft).toBe('Sunday');
    expect(root.querySelector('textarea')).toBeNull();
    box.draft = 'Sunday Table';
    await interact(() => (box.props.answerForm as () => void)());
    expect(JSON.stringify(posts()[0]?.body)).toContain('Sunday Table');
  });

  it('draws a box of its own when the ferret’s never says it takes words', async () => {
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((run: () => void, ms?: number) => real(run, ms === 4_000 ? 0 : ms)) as typeof setTimeout;
    try {
      const { root } = await open({ type: 'reply' }, undefined, { usable: null });
      // A real timer, even of 0 ms, runs when the machine gets to it: wait for the box, never look once.
      await waitFor(() => root.querySelector('textarea') !== null, 'the page’s own box');
    } finally {
      globalThis.setTimeout = real;
    }
  });

  it('holds Send until the whole ask is read: nobody knows yet whether it answers it', async () => {
    const { root, box, posts, world } = await open({ type: 'reply' }, undefined, {
      before: async table => {
        table.world.daemon.pages[''] = page([row(1, { type: 'reply', from: FERRET })]);
        await table.store.read(table.runtime.connection.daemonId, table.runtime.client, AGENDA_QUERY);
        table.world.daemon.routes = { 'GET /v1/agenda/asks/:ask': () => new Promise(() => undefined) };
      },
    });
    box.draft = 'Sunday Table';
    expect(() => (box.props.answerForm as () => void)()).toThrow('Still reading');
    // The read fails: Send still never goes out as chat, and the page offers the read again.
    world.daemon.routes = { 'GET /v1/agenda/asks/:ask': () => new Error('offline') };
    await interact(() => world.changed());
    await spin();
    expect(() => (box.props.answerForm as () => void)()).toThrow('could not be read');
    world.daemon.routes = {};
    await click(root, '[data-ask-read-again]');
    expect(posts()).toEqual([]);
    // Read again, Send is the answer.
    await interact(() => (box.props.answerForm as () => void)());
    await spin();
    expect(posts()).toHaveLength(1);
  });

  describe('an answer that needs words', () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'change', label: 'Change' },
        { id: 'not-now', label: 'Not now' },
      ],
      recommended: 'approve',
      why: 'The spec is right.',
    };
    const specRound = (etag = 'etag-1') => ({
      id: 'A1',
      etag,
      state: 'open',
      waiting: 'owner',
      topic: 'A7',
      action,
      wordsWith: ['approve', 'change', 'not-now'],
      agenda: {
        title: 'Approve the spec',
        topic: 'A7',
        premise: 'A spec.',
        context: '',
        whereWeAre: '',
        links: { tasks: [], artifacts: [] },
        rounds: [{ action, after: 'Approve starts it.' }],
      },
    });
    const onSpec = () =>
      open({ type: 'agenda', raiser: 'board', raisedBy: 'daemon' } as never, undefined, {
        before: table => {
          table.world.daemon.agendas.A1 = specRound();
        },
      });
    const line = (root: ParentNode) => root.querySelector('[data-ask-wanted]')?.textContent ?? '';
    const arrow = async (box: { props: Record<string, unknown> }) => {
      await interact(() => (box.props.answerForm as () => void)());
      await spin();
    };

    it('Change goes at once with the words that stand in the message box: nothing is copied, no second Send, and the box is empty', async () => {
      const { root, posts, type, box } = await onSpec();
      await type('the lid should be round');
      await click(root, '[data-answer="change"]');
      expect(root.querySelector('textarea')).toBeNull();
      expect(posts().map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice: 'change', text: 'the lid should be round' } },
      ]);
      expect(box.draft).toBe('');
    });

    it('over an empty box Change sends nothing yet: the box asks for the words, has the caret, and its own Send answers Change', async () => {
      const { root, posts, type, box } = await onSpec();
      const before = box.focused;
      await click(root, '[data-answer="change"]');
      expect(posts()).toEqual([]);
      expect(box.focused).toBe(before + 1);
      expect(box.props.says).toBe('What should change?');
      expect(line(root)).toContain(
        'The message box answers “Change” now. Sent empty, the ferret will ask you what to change.',
      );
      // The arrow is awake over the empty box; Enter alone sends nothing there.
      expect(box.props.fields).toBe('before');
      expect([...root.querySelectorAll('button')].map(each => each.textContent)).not.toContain('Send');
      await type('the lid should be round');
      expect(line(root)).not.toContain('Sent empty');
      await arrow(box);
      expect(posts().map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice: 'change', text: 'the lid should be round' } },
      ]);
    });

    it('it may go empty by the arrow; Cancel gives the box back to the ferret; another answer takes the words', async () => {
      const empty = await onSpec();
      await click(empty.root, '[data-answer="change"]');
      await arrow(empty.box);
      expect(empty.posts().map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice: 'change' } },
      ]);
      await closePage();

      const back = await onSpec();
      await click(back.root, '[data-answer="change"]');
      await click(back.root, '[data-ask-wanted-cancel]');
      expect(back.root.querySelector('[data-ask-wanted]')).toBeNull();
      expect(back.box.props.says).toBeUndefined();
      expect(back.box.props.fields).toBeUndefined();
      expect(back.box.props.answerForm).toBeUndefined();
      await closePage();

      const other = await onSpec();
      await click(other.root, '[data-answer="change"]');
      await other.type('a small thing');
      await click(other.root, '[data-answer="approve"]');
      expect(other.posts().map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'choice', choice: 'approve', text: 'a small thing' } },
      ]);
    });

    it('another version of what is asked takes the box back: its Send never answers what was not on the screen', async () => {
      const { root, posts, type, box, world } = await onSpec();
      await click(root, '[data-answer="change"]');
      await type('the lid should be round');
      world.daemon.agendas.A1 = specRound('etag-2');
      world.daemon.asks.A1 = { ...(world.daemon.asks.A1 as object), version: 2 } as never;
      await interact(() => world.changed());
      await spin();
      expect(root.querySelector('[data-ask-wanted]')).toBeNull();
      expect(box.props.answerForm).toBeUndefined();
      expect(box.draft).toBe('the lid should be round');
      expect(posts()).toEqual([]);
    });

    it('words that are too long are neither cut nor sent, and stand where they were', async () => {
      const { root, posts, type, box } = await onSpec();
      await type('x'.repeat(2_055));
      await click(root, '[data-answer="change"]');
      expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('7 characters too long');
      expect(posts()).toEqual([]);
      expect(box.draft).toHaveLength(2_055);
    });

    it('Not good on a review is asked the same way, and never goes without a word', async () => {
      const { root, posts, type, box } = await open({ type: 'review' });
      await click(root, '[data-answer="not-good"]');
      expect(posts()).toEqual([]);
      expect(box.props.says).toBe('What is not good?');
      expect(box.props.fields).toBeUndefined();
      expect(box.props.answerForm as () => void).toThrow('Write your answer first.');
      await type('The gate is too low.');
      await arrow(box);
      expect(posts()).toHaveLength(1);
      expect(JSON.stringify(posts()[0]?.body)).toContain('The gate is too low.');
      expect(JSON.stringify(posts()[0]?.body)).toContain('clarify');
    });
  });

  it('a pick on what a PART OF THE PROGRAM asked never leaves words behind unsaid: it asks first, for those words only', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'not-now', label: 'Not now' },
      ],
    };
    const { root, posts, type, world } = await open({ type: 'agenda', raisedBy: 'daemon' } as never, undefined, {
      before: table => {
        table.world.daemon.agendas.A1 = {
          id: 'A1',
          etag: 'etag-1',
          state: 'open',
          action,
          agenda: {
            premise: 'A spec.',
            context: '',
            whereWeAre: '',
            links: { tasks: [], artifacts: [] },
            rounds: [{ action }],
          },
        };
      },
    });
    await type('only the first page');
    await click(root, '[data-answer="approve"]');
    // A second tap is no confirmation.
    await click(root, '[data-answer="approve"]');
    expect(root.querySelector('[data-ask-held]')).not.toBeNull();
    await type('something else');
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    await click(root, '[data-answer="approve"]');
    expect(posts()).toEqual([]);
    // The round is rewritten under it: the held pick was for the old one.
    world.daemon.agendas.A1 = { ...(world.daemon.agendas.A1 as object), etag: 'etag-2' };
    world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', raisedBy: 'daemon', version: 2 } as never);
    await interact(() => world.changed());
    await spin();
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    await click(root, '[data-answer="approve"]');
    await click(root, { text: 'pick without them' });
    expect(posts().map(each => each.body)).toEqual([{ etag: 'etag-2', reply: { type: 'choice', choice: 'approve' } }]);
  });

  it('a yes the board takes words with carries them, and says so before the press; an answer it does not name leaves them', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'change', label: 'Change it' },
        { id: 'not-now', label: 'Not now' },
      ],
    };
    const { root, posts, type } = await open({ type: 'agenda', raisedBy: 'daemon' } as never, undefined, {
      before: table => {
        table.world.daemon.agendas.A1 = {
          id: 'A1',
          etag: 'etag-1',
          state: 'open',
          action,
          wordsWith: ['approve', 'change'],
          agenda: {
            premise: 'A spec.',
            context: '',
            whereWeAre: '',
            links: { tasks: [], artifacts: [] },
            rounds: [{ action }],
          },
        };
      },
    });
    expect(root.querySelector('[data-ask-words-go]')).toBeNull();
    await type('make sure it is embedded');
    expect(root.querySelector('[data-ask-words-go]')?.textContent).toContain('Your words go with your answer.');
    // "Not now" is not among them: nothing is sent and the page asks, as for any part of the program.
    await click(root, '[data-answer="not-now"]');
    expect(root.querySelector('[data-ask-held]')).not.toBeNull();
    expect(posts()).toEqual([]);
    await click(root, '[data-answer="approve"]');
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'approve', text: 'make sure it is embedded' } },
    ]);
  });

  it('more than three answers on a device that may not answer: named, not offered, and the arrow sends nothing', async () => {
    const action = {
      type: 'choice',
      options: ['Red', 'Blue', 'Green', 'Grey'].map(label => ({ id: label.toLowerCase(), label })),
    };
    for (const [authority, off] of [
      [{ kind: 'refused', refusal: 'device-not-granted' }, true],
      [{ kind: 'open' }, false],
    ] as const) {
      const { root, box, posts, type } = await open({ type: 'agenda' } as never, undefined, {
        place: { authorityOf: () => authority },
        before: table => {
          table.world.daemon.agendas.A1 = {
            id: 'A1',
            etag: 'etag-1',
            state: 'open',
            action,
            agenda: {
              premise: 'A colour.',
              context: '',
              whereWeAre: '',
              links: { tasks: [], artifacts: [] },
              rounds: [{ action }],
            },
          };
        },
      });
      expect(root.querySelectorAll('[data-answer]')).toHaveLength(off ? 0 : 4);
      for (const named of ['Red', 'Blue', 'Green', 'Grey']) expect(root.textContent).toContain(named);
      expect(root.querySelector('[data-ask-may-not]') !== null).toBe(off);
      if (off) {
        await type('the red one');
        const { answerForm } = box.props as { readonly answerForm?: () => unknown };
        expect(() => answerForm?.()).toThrow(MAY_NOT_ANSWER);
        expect(posts()).toEqual([]);
      }
      await mounted?.unmount();
      release?.();
    }
  });

  it('a device that may not answer reads nothing of words that go with an answer', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'change', label: 'Change it' },
      ],
    };
    for (const [authority, line] of [
      [{ kind: 'refused', refusal: 'device-not-granted' }, false],
      [{ kind: 'open' }, true],
    ] as const) {
      const { root, posts, type } = await open({ type: 'agenda', raisedBy: 'daemon' } as never, undefined, {
        place: { authorityOf: () => authority },
        before: table => {
          table.world.daemon.agendas.A1 = {
            id: 'A1',
            etag: 'etag-1',
            state: 'open',
            action,
            wordsWith: ['approve'],
            agenda: {
              premise: 'A spec.',
              context: '',
              whereWeAre: '',
              links: { tasks: [], artifacts: [] },
              rounds: [{ action }],
            },
          };
        },
      });
      await type('make sure it is embedded');
      expect(root.querySelector('[data-ask-words-go]') !== null).toBe(line);
      expect(root.querySelector('[data-ask-may-not]') !== null).toBe(!line);
      expect(posts()).toEqual([]);
      await mounted?.unmount();
      release?.();
    }
  });

  it('words that shall stay are left in the box by a yes that could take them', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'change', label: 'Change it' },
        { id: 'not-now', label: 'Not now' },
      ],
    };
    const { root, posts, type } = await open({ type: 'agenda', raisedBy: 'daemon' } as never, undefined, {
      before: table => {
        table.world.daemon.agendas.A1 = {
          id: 'A1',
          etag: 'etag-1',
          state: 'open',
          action,
          wordsWith: ['approve'],
          agenda: {
            premise: 'A spec.',
            context: '',
            whereWeAre: '',
            links: { tasks: [], artifacts: [] },
            rounds: [{ action }],
          },
        };
      },
    });
    await type('half a line for the chat');
    await click(root, { text: 'Leave them here' });
    expect(root.querySelector('[data-ask-words-go]')?.textContent).toContain('Your words stay in the message box.');
    await click(root, '[data-answer="approve"]');
    expect(posts().map(each => each.body)).toEqual([{ etag: 'etag-1', reply: { type: 'choice', choice: 'approve' } }]);
  });

  it('a device that may not answer reads the item, gets one sentence and no answer, and Send sends none', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'a', label: 'Cloud' },
        { id: 'b', label: 'Home server' },
      ],
    };
    const asked: string[] = [];
    const placeOf = (authority: unknown) => ({
      authorityOf: (route: string) => {
        asked.push(route);
        return authority;
      },
    });
    const items = [
      { over: CHOICE },
      // A plain question with two answers and nothing beside them.
      {
        over: {
          type: 'choice',
          why: 'The old disk is full.',
          options: [{ label: 'Cloud' }, { label: 'Home server' }],
        } as never,
      },
      { over: { type: 'permission', raiser: 'tools', why: 'The old disk is full.' } as never, waits: true },
      {
        over: {
          type: 'choice',
          raiser: 'git-accounts',
          raiseKey: 'gh-ask:ab12:1',
          why: 'The old disk is full.',
          options: [{ label: 'Allow once' }, { label: 'No' }],
        } as never,
        waits: true,
      },
      {
        over: { type: 'agenda' } as never,
        before: (table: ReturnType<typeof tableOf>) => {
          table.world.daemon.agendas.A1 = {
            id: 'A1',
            etag: 'etag-1',
            state: 'open',
            action,
            agenda: {
              premise: 'The old disk is full.',
              context: '',
              whereWeAre: '',
              links: { tasks: [], artifacts: [] },
              rounds: [{ action }],
            },
          };
        },
      },
    ];
    for (const { over, before, waits } of items) {
      const limited = await open(over, undefined, {
        ...(before === undefined ? {} : { before }),
        place: placeOf({ kind: 'refused', refusal: 'device-not-granted' }),
      });
      expect(limited.root.textContent).toContain('The old disk is full.');
      expect(limited.root.querySelector('[data-ask-may-not]')?.textContent).toBe(MAY_NOT_ANSWER);
      expect(limited.root.querySelector('[data-answer]')).toBeNull();
      const names = [...limited.root.querySelectorAll('[data-offered-names] li')].map(each => each.textContent);
      expect(names.length).toBeGreaterThan(1);
      // No yes will come here, so nothing asks to be read first.
      expect(limited.root.querySelector('[data-read-first]')).toBeNull();
      await limited.type('Cloud');
      // Where Send would answer, it says why it does not. The words beside a plain choice are an ordinary message, not this page's.
      const { answerForm } = limited.box.props as { readonly answerForm?: () => unknown };
      if (before !== undefined) expect(() => answerForm?.()).toThrow(MAY_NOT_ANSWER);
      expect(limited.posts()).toEqual([]);
      await mounted?.unmount();
      release?.();
      const full = await open(over, undefined, {
        ...(before === undefined ? {} : { before }),
        place: placeOf({ kind: 'locked' }),
      });
      expect(full.root.querySelector('[data-ask-may-not]')).toBeNull();
      expect(full.root.querySelector('[data-offered-names]')).toBeNull();
      // The same names as on the buttons of a device that may.
      const buttons = [...full.root.querySelectorAll('[data-answer]')].map(each => each.textContent ?? '');
      expect(names.map(name => buttons.some(says => says.startsWith(name ?? '?')))).toEqual(names.map(() => true));
      expect(full.root.querySelectorAll('[data-answer]').length).toBeGreaterThan(0);
      expect(full.root.querySelector('[data-read-first]') !== null).toBe(waits === true);
      await mounted?.unmount();
      release?.();
    }
    expect(new Set(asked)).toEqual(new Set(['POST /v1/ferrets/:ferretId/agenda']));
  });

  it('a risky yes held back for the words in the box keeps its word, and another word drops the held pick', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'allow', label: 'Overwrite' },
        { id: 'deny', label: 'Keep' },
      ],
    };
    const { root, posts, type } = await open({ type: 'agenda' }, undefined, {
      before: table => {
        table.world.daemon.agendas.A1 = {
          id: 'A1',
          etag: 'etag-1',
          state: 'open',
          action,
          request: { match: { yes: 'allow', text: 'garden-plan' } },
          agenda: {
            premise: 'A plan.',
            context: '',
            whereWeAre: '',
            links: { tasks: [], artifacts: [] },
            rounds: [{ action }],
          },
        };
      },
    });
    const word = root.querySelector('[data-ask-confirm-word]') as HTMLInputElement;
    await type('do it tonight');
    // Words in the message box are never taken for the word.
    await click(root, '[data-answer="allow"]');
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    await typeInto(word, 'garden-plan');
    await click(root, '[data-answer="allow"]');
    expect(root.querySelector('[data-ask-held]')).not.toBeNull();
    await typeInto(word, 'garden');
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    expect(posts()).toEqual([]);
    await typeInto(word, 'garden-plan');
    await click(root, '[data-answer="allow"]');
    await click(root, { text: 'pick without them' });
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'allow', match: 'garden-plan' } },
    ]);
  });

  it('holds the answers until the ferret’s notes for THIS version are read, and says when they could not be', async () => {
    const { root, world, posts } = await open(CHOICE, [{ name: 'Where we are', body: 'One copy is safe.' }]);
    expect(root.textContent).toContain('One copy is safe.');
    // The ferret rewrites the ask; its notes are slow to come.
    let release: (rows: unknown) => void = () => undefined;
    world.daemon.routes = { 'GET /v1/agenda/asks/:ask/:child': () => new Promise(resolve => (release = resolve)) };
    world.daemon.asks.A1 = full(1, { from: FERRET, ...CHOICE, version: 2 });
    await interact(() => world.changed());
    await spin();
    expect(root.textContent).not.toContain('One copy is safe.');
    expect(root.querySelector<HTMLButtonElement>('[data-recommended]')?.disabled).toBe(true);
    release(tabsPage([{ tab: 'Where we are', body: 'Nothing is safe yet.' }]));
    await spin();
    expect(root.textContent).toContain('Nothing is safe yet.');
    expect(root.querySelector<HTMLButtonElement>('[data-recommended]')?.disabled).toBe(false);
    expect(posts()).toEqual([]);
    // They cannot be read: the page says so and offers the read again, and the owner may still answer.
    world.daemon.routes = { 'GET /v1/agenda/asks/:ask/:child': () => new Error('offline') };
    world.daemon.asks.A1 = full(1, { from: FERRET, ...CHOICE, version: 3 });
    await interact(() => world.changed());
    await spin();
    const failed = root.querySelector('[data-ask-tabs-failed]') as HTMLElement;
    expect(root.querySelector<HTMLButtonElement>('[data-recommended]')?.disabled).toBe(false);
    world.daemon.routes = {};
    await click(failed, { text: 'Try again' });
    expect(root.querySelector('[data-ask-tabs-failed]')).toBeNull();
    expect(root.textContent).toContain('One copy is safe.');
  });

  it('draws no message box beside a secret: what is typed there would go to the ferret', async () => {
    const { root } = await open({ type: 'input', raiser: 'vault', raiseKey: `vault.input:${'a'.repeat(32)}` });
    expect(root.querySelector('[data-stand-in-composer]')).toBeNull();
    expect(root.querySelector('textarea')).toBeNull();
    expect(root.querySelector('[data-ask-more]')).not.toBeNull();
  });

  describe('Skip and Not needed', () => {
    /** Presses an item of the "…" menu on top of the page. */
    const fromMenu = async (root: ParentNode, text: string): Promise<void> => {
      await click(root, '[data-ask-more]');
      await click(document.body, { text });
    };
    const NOT_NEEDED = { action: 'dismiss', id: 'A1', askVersion: 1 };

    it('Skip goes back and sends nothing: the item stays open, and the words stay in the box', async () => {
      const { root, box, posts } = await open({ type: 'yesno' });
      box.draft = 'half a thought';
      await fromMenu(root, 'Skip');
      expect(box.closed).toBe(1);
      await mounted?.unmount();
      mounted = null;
      expect(posts()).toEqual([]);
      expect(box.draft).toBe('half a thought');
    });

    it('Not needed closes it at the press, once, with the words that were typed, and asks nothing', async () => {
      const { root, box, posts, letGo } = await open({ type: 'yesno' });
      box.draft = 'we moved on';
      await fromMenu(root, 'Not needed');
      await interact(() => root.querySelector<HTMLButtonElement>('[data-answer]')?.click());
      await spin();
      expect(root.textContent).not.toContain('Close it without an answer?');
      // It left the page at the press, and waits on this device for an Undo.
      expect(box.closed).toBe(1);
      expect(posts()).toEqual([]);
      await letGo();
      expect(posts().map(each => each.body)).toEqual([{ ...NOT_NEEDED, note: 'we moved on' }]);
      expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Closed as not needed.');
      expect(box.closed).toBe(1);
      expect(box.draft).toBe('');
    });
  });

  it('still says what was asked once the ask is closed', async () => {
    const { root } = await open({ type: 'reply', state: 'answered', howToResolve: 'What should it be called?' });
    expect(root.querySelector('[data-ask-part="needed"]')?.textContent).toContain('What should it be called?');
  });

  it('a closed choice, and a closed item with a short title and a long question, still say what was asked (until "Your answer" says it)', async () => {
    const choice = await open({ ...CHOICE, state: 'answered' });
    expect(choice.root.querySelector('[data-ask-part="needed"]')?.textContent).toContain('Pick one place.');
    await mounted?.unmount();
    const long = await open({
      type: 'reply',
      state: 'answered',
      title: 'Naming',
      howToResolve:
        'Which of the three names should the garden app wear in the store, and who decides the final spelling?',
    });
    expect(long.root.querySelector('[data-ask-part="needed"]')?.textContent).toContain('Which of the three names');
  });

  it('a closed permission and a closed merge question still show the command, or the repository and the number, that the Yes was for', async () => {
    const permission = await open({
      type: 'permission',
      state: 'answered',
      title: 'Run a command',
      howToResolve: 'Allow: git push origin release/5.0 in /work/garden',
    });
    expect(permission.root.querySelector('[data-ask-part="needed"]')?.textContent).toContain(
      'git push origin release/5.0 in /work/garden',
    );
    await mounted?.unmount();
    const merge = await open({
      type: 'choice',
      state: 'answered',
      title: 'Merge it?',
      howToResolve: 'Merge pull request 41 of kirinnee/garden into main?',
      options: [{ label: 'Merge' }, { label: 'Not now' }],
    });
    expect(merge.root.querySelector('[data-ask-part="needed"]')?.textContent).toContain(
      'pull request 41 of kirinnee/garden into main',
    );
  });

  it('never answers past a file in the box: it says so, and nothing is sent', async () => {
    const question = await open({ type: 'reply' });
    question.box.draft = 'See the file';
    question.box.more = true;
    expect(() => (question.box.props.answerForm as () => void)()).toThrow('not now');
    release?.();
    await mounted?.unmount();
    const choice = await open(CHOICE);
    choice.box.more = true;
    await click(choice.root, '[data-recommended]');
    expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain('not now');
    expect([...question.posts(), ...choice.posts()]).toEqual([]);
  });

  it('draws a box of its own for an answer in words when the ferret’s takes none', async () => {
    const { root, box, posts } = await open({ type: 'reply' }, undefined, { usable: false });
    await click(root, '[data-ask-more]');
    expect([...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent)).not.toContain(
      'Ask about this',
    );
    await click(root, '[data-ask-more]');
    await typeInto(root.querySelector('textarea') as HTMLTextAreaElement, 'Sunday Table');
    await click(root, '[data-answer]');
    expect(JSON.stringify(posts()[0]?.body)).toContain('Sunday Table');
    // It went: the ferret waking up later must not find it in its box again.
    await interact(() => {
      box.usable = true;
      (box.props.onUsable as (now: boolean) => void)(true);
    });
    expect(box.draft).toBe('');
  });

  it('draws an approval another plugin owns with that plugin’s controls only: no button of ours beside them', async () => {
    const { root } = await open(
      { type: 'permission', raiser: 'accounts', raiseKey: 'accounts.sign-in:x', context: '{"site":"example.com"}' },
      undefined,
      { renderers: { 'ask:sign-in-approval': () => <div data-stand-in-approval="" /> } },
    );
    expect(root.querySelector('[data-stand-in-approval]')).not.toBeNull();
    expect(root.querySelectorAll('[data-answer]')).toHaveLength(0);
    expect(root.textContent).not.toContain('example.com');
  });

  it('leaves Send an ordinary message for an ask with options, and says the ask stays open', async () => {
    const { root, box, posts } = await open(CHOICE);
    expect(box.props.answerForm).toBeUndefined();
    await interact(() => (box.props.onReplied as () => void)());
    expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('This stays open until you answer it.');
    expect(posts()).toEqual([]);
  });
});

describe('the words left in the message box, named before the press (read 2, block 4)', () => {
  const todo = (table: ReturnType<typeof tableOf>) => {
    table.world.daemon.agendas.A1 = {
      id: 'A1',
      etag: 'etag-1',
      state: 'open',
      waiting: 'owner',
      topic: 'A7',
      agenda: {
        title: 'Garden chores',
        topic: 'A7',
        premise: 'Two chores.',
        context: '',
        whereWeAre: 'Both are open.',
        links: { tasks: [], artifacts: [] },
        rounds: [{ action: { type: 'got-it' }, after: 'Done.' }],
      },
      action: { type: 'got-it' },
      page: {
        type: 'todo',
        need: 'Do the chore.',
        leftOut: [],
        tabs: [],
        steps: [{ id: 'water', text: 'Water the ferns' }],
        ticks: { round: 1, done: {} },
      },
    };
  };

  it('a to-do is answered too, so its answer goes to its ferret; a round that only says Later answers nobody', async () => {
    const item = { type: 'agenda', about: { kind: 'machine' } } as never;
    const ticked = await open(item, undefined, { before: todo });
    expect(ticked.box.props.answersGoTo).toBe('ferret');
    release?.();
    await mounted?.unmount();
    mounted = null;
    const later = await open(item, undefined, {
      before: table => {
        todo(table);
        const { page: _page, ...round } = table.world.daemon.agendas.A1 as Record<string, unknown>;
        table.world.daemon.agendas.A1 = { ...round, action: { type: 'later' } };
      },
    });
    expect(later.box.props.answersGoTo).toBeUndefined();
  });

  it('names the tasks the item is about to the box, one or several, and none where it links none', async () => {
    const item = { type: 'agenda', about: { kind: 'machine' } } as never;
    for (const tasks of [['F3'], ['F3', 'F4'], []]) {
      const { box } = await open(item, undefined, {
        before: table => {
          todo(table);
          const round = table.world.daemon.agendas.A1 as { agenda: object };
          table.world.daemon.agendas.A1 = { ...round, agenda: { ...round.agenda, links: { tasks } } };
        },
      });
      expect(box.props.tasks).toEqual(tasks);
      release?.();
      await mounted?.unmount();
      mounted = null;
    }
  });

  it('a to-do: its own button while there is nothing to send; words or a tick, and the arrow sends both in one press', async () => {
    const { root, type, box, posts } = await open(
      { type: 'agenda', about: { kind: 'machine' }, raiser: 'board' } as never,
      undefined,
      { before: todo },
    );
    expect(root.querySelector('[data-item-finish]')).not.toBeNull();
    expect(box.props.fields).toBe('empty');
    await type('the third depends on the price');
    expect(root.querySelector('[data-item-finish]')).toBeNull();
    await type('');
    expect(root.querySelector('[data-item-finish]')).not.toBeNull();
    await click(root, '[data-step="water"] input');
    expect(box.props.fields).toBe('filled');
    expect(root.querySelector('[data-item-finish]')).toBeNull();
    await type('they were very dry');
    await interact(() => (box.props.answerForm as () => void)());
    await spin();
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'got-it', text: 'they were very dry' } },
    ]);
  });

  it('a to-do a part of the program raised keeps its button and says its words stay', async () => {
    const { root, type } = await open(
      { type: 'agenda', about: { kind: 'machine' }, raiser: 'board', raisedBy: 'daemon' } as never,
      undefined,
      {
        before: todo,
      },
    );
    expect(root.querySelector('[data-item-words]')).toBeNull();
    await type('the third depends on the price');
    expect(root.querySelector('[data-item-words]')).not.toBeNull();
    await type('');
    expect(root.querySelector('[data-item-words]')).toBeNull();
  });
});

/**
 * TYPED WORDS ARE AN ANSWER (the owner, 2026-12-25, after a real test: "after replying one, it doesn't stay slept"): a reply typed on an item a
 * ferret raised went out as a chat line, the item was never answered and stayed on the list.
 */
describe('words typed on an item a ferret raised', () => {
  const ITEM = { type: 'agenda', title: 'Colour for the garden door', about: { kind: 'machine' } } as never;
  const colour = (over: Record<string, unknown> = {}) => ({
    before: (table: ReturnType<typeof tableOf>) => {
      const action = {
        type: 'choice',
        options: [
          { id: 'green', label: 'Green' },
          { id: 'blue', label: 'Blue' },
        ],
        recommended: 'green',
        why: 'It matches the hedge.',
      };
      table.world.daemon.agendas.A1 = {
        id: 'A1',
        etag: 'etag-1',
        state: 'open',
        waiting: 'owner',
        topic: 'A7',
        agenda: {
          title: 'Colour for the garden door',
          topic: 'A7',
          premise: 'The door is bare.',
          context: '',
          whereWeAre: 'Nothing is painted.',
          links: { tasks: [], artifacts: [] },
          rounds: [{ action, after: 'I paint it.' }],
        },
        action,
        ...over,
      };
    },
  });
  const send = async (box: Box) =>
    await interact(() => {
      (box.props.answerForm as () => void)();
    });

  it('are its answer: sent once to the item, the box is empty and the page stays', async () => {
    const { root, box, posts, type } = await open(ITEM, undefined, colour());
    expect(root.textContent).not.toMatch(/message box below|own words/u);
    await type('Green, but only the outside.');
    await send(box);
    await spin();
    expect(posts().map(each => [each.route, each.body])).toEqual([
      [
        'POST /v1/agendas/:id/answer',
        { etag: 'etag-1', reply: { type: 'words', text: 'Green, but only the outside.' } },
      ],
    ]);
    expect(box.draft).toBe('');
    expect(box.closed).toBe(0);
  });

  it('stay a message while a part is asked about, and an answer again when the owner says so', async () => {
    const { root, box, type } = await open(ITEM, undefined, colour());
    await type('> The door is bare.\n\nWhich side?');
    expect(box.props.answerForm).toBeUndefined();
    await interact(() => (box.props.onReplied as () => void)());
    expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('This stays open until you answer it.');
    const answer = [...root.querySelectorAll('button')].find(each => each.textContent === 'It is my answer');
    await interact(() => answer?.click());
    expect(box.props.answerForm).toBeDefined();
  });

  it('are kept in the box when they are too long, with how much is too much; nothing is sent', async () => {
    const { box, posts, type } = await open(ITEM, undefined, colour());
    await type('x'.repeat(2_050));
    expect(() => (box.props.answerForm as () => void)()).toThrow('2 characters too long');
    expect(box.draft).toHaveLength(2_050);
    expect(posts()).toEqual([]);
  });

  it('beside a pressed option: ONE press sends the pick and the words, and no line asks him to choose between them', async () => {
    const { root, type, posts, box } = await open(ITEM, undefined, colour());
    await type('Only the outside.');
    await click(root, '[data-answer="green"]');
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    expect(root.textContent).not.toContain('pick without them');
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'green', text: 'Only the outside.' } },
    ]);
    expect(box.draft).toBe('');
  });

  it('a file beside a pressed option goes with it, by its name; one that is still uploading holds the press and nothing is sent', async () => {
    const { root, type, posts, box } = await open(ITEM, undefined, colour());
    await type('Like this.');
    box.more = true;
    box.extras = { wait: 'A file is still uploading. Send again in a moment.' };
    await click(root, '[data-answer="green"]');
    expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('still uploading');
    expect(posts()).toEqual([]);
    box.extras = { words: 'File: %attachment:0123456789/door.png' };
    await click(root, '[data-answer="green"]');
    expect(posts().map(each => each.body)).toEqual([
      {
        etag: 'etag-1',
        reply: { type: 'choice', choice: 'green', text: 'Like this.\n\nFile: %attachment:0123456789/door.png' },
      },
    ]);
    expect(box.more, 'the file leaves the box with the answer').toBe(false);
  });

  it('words that are out of sight never go with a pressed option unseen: the press brings them back and says so, the next one sends both', async () => {
    const { root, type, posts, box } = await open(ITEM, undefined, colour());
    await type('Only the left half.');
    box.away = true;
    await click(root, '[data-answer="green"]');
    expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('press once more to send both');
    expect(posts()).toEqual([]);
    expect(box.draft).toBe('Only the left half.');
    await click(root, '[data-answer="green"]');
    expect(posts().map(each => each.body)).toEqual([
      { etag: 'etag-1', reply: { type: 'choice', choice: 'green', text: 'Only the left half.' } },
    ]);
  });

  it('too long beside a pressed option: how much is too much, and nothing leaves', async () => {
    const { root, type, posts, box } = await open(ITEM, undefined, colour());
    await type('x'.repeat(2_050));
    await click(root, '[data-answer="green"]');
    expect(root.querySelector('[data-ask-hint]')?.textContent).toContain('2 characters too long');
    expect(box.draft).toHaveLength(2_050);
    expect(posts()).toEqual([]);
  });

  it('wait while the item is still being read, and say so when it could not be', async () => {
    const reading = await open(ITEM);
    await reading.type('Green');
    expect(() => (reading.box.props.answerForm as () => void)()).toThrow('What is asked could not be read');
    expect(reading.posts()).toEqual([]);
  });

  it.each([
    ['a part of the machine asks', { raisedBy: 'daemon', raiser: 'board' }, {}],
    ['it is a Request', {}, { request: { place: 'request', yes: [] } }],
  ])('are a message where only a press counts (%s), and the page says so', async (_case, ask, round) => {
    const { root, box } = await open({ ...(ITEM as object), ...ask } as never, undefined, colour(round));
    expect(box.props.answerForm).toBeUndefined();
    await interact(() => (box.props.onReplied as () => void)());
    expect(root.querySelector('[data-ask-hint]')?.textContent).toMatch(
      /^Your words went to .+\. The answer needs the button\.$/u,
    );
  });
});

describe('an ask approved from outside while its page is open', () => {
  const approve = async (world: ReturnType<typeof askWorld>, over: Parameters<typeof full>[1] = {}) => {
    world.daemon.asks.A1 = full(1, {
      from: FERRET,
      title: 'Allow the invented commands',
      state: 'dismissed',
      closeReason: 'approved',
      ...over,
    });
    await interact(() => world.changed());
    await spin();
  };

  it('leaves by itself when nothing is unsent, and says Approved where it goes back to', async () => {
    const { box, world } = await open({ title: 'Allow the invented commands' });
    await approve(world);
    expect(box.closed).toBe(1);
  });

  it('stays, says Approved on itself and keeps the real composer’s words, when words stand unsent', async () => {
    const { root, box, world, type } = await open({ title: 'Allow the invented commands' });
    await type('Ask me again on Monday');
    await approve(world);
    expect(box.closed).toBe(0);
    expect(root.querySelector('[data-ask-closed]')?.textContent).toBe('Approved: Allow the invented commands');
    expect(box.draft).toBe('Ask me again on Monday');
    // It never leaves later by itself, not even when the box gets empty.
    await type('');
    await interact(() => world.changed());
    await spin();
    expect(box.closed).toBe(0);
  });

  it('stays when the page cannot know the draft: the message box belongs on it but has not said it is usable', async () => {
    const { root, box, world } = await open({ title: 'Allow the invented commands' }, undefined, { usable: null });
    await approve(world);
    expect(box.closed).toBe(0);
    expect(root.querySelector('[data-ask-closed]')?.textContent).toBe('Approved: Allow the invented commands');
  });

  it('stays when a file stands unsent in the composer', async () => {
    const { box, world } = await open({ title: 'Allow the invented commands' });
    box.more = true;
    await approve(world);
    expect(box.closed).toBe(0);
  });

  it('stays and keeps the words of the page’s own box, drawn though the ask is closed', async () => {
    const { root, box, world } = await open({ type: 'review', title: 'Allow the invented commands' }, undefined, {
      usable: false,
    });
    const own = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your answer"]');
    expect(own).not.toBeNull();
    await typeInto(own as HTMLTextAreaElement, 'Ask me again on Monday');
    await approve(world, { type: 'review' });
    expect(box.closed).toBe(0);
    expect(root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Your answer"]')?.value).toBe(
      'Ask me again on Monday',
    );
  });
});
