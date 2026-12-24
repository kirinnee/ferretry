/**
 * THE FERRET'S REAL COMPOSER UNDER AN OPEN ASK (owner, 2026-12-23: "agenda is just a smaller view of a convo"): it is always there, a
 * part of the ask can be asked about in it, the words in it travel with an answer once, and a question is answered by its Send.
 * The composer here is a stand-in that registers itself exactly as Conversation's does.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { composerMarksOf, daemonFerretScope, registerComposerQuoteTarget } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { type ReactNode, useEffect } from 'react';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { AGENDA_QUERY } from '../../../../app/lib/ask-find.ts';
import { AGENDA_CONVERSATION_SLOT } from '../../../../contract/index.ts';
import { click, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, page, row, tabsPage } from '../../../support/app/ask-world.ts';
import { waitFor } from '../../../support/app/learning-dom.ts';

ensureDom();

interface Box {
  draft: string;
  /** A file or a place stands in the box beside the words. */
  more: boolean;
  /** How often the page asked to be closed. */
  closed: number;
  /** What the composer says of itself. */
  usable: boolean | null;
  focused: number;
  props: Record<string, unknown>;
  /** A composer that can say what its files are (the newer one); false = it only says whether it holds more than words. */
  rich: boolean;
  ready: string[];
  pending: boolean;
  failed: boolean;
  place: boolean;
  released: (readonly string[])[];
  /** False = the shared draft has not confirmed its chips yet. */
  confirmed: boolean;
  /** The ONE guard: held from a press to a definite outcome; and how often it was taken and given back. */
  held: boolean;
  grabs: number;
  frees: number;
  /** The box is itself sending an ordinary message. */
  sendingOrdinary: boolean;
  /** Whether the same mounted box still shows exactly the pressed files right before the request. */
  same: boolean;
  /** The line the box says while held. */
  line: string;
}

let mounted: Mounted | null = null;
let release: (() => void) | undefined;
afterEach(async () => {
  release?.();
  release = undefined;
  await mounted?.unmount();
  mounted = null;
});

const FERRET = 'ferret-1';

const open = async (
  over: Parameters<typeof full>[1],
  tabs?: { name: string; body: string }[],
  {
    usable = true,
    renderers = {},
    before,
    deck,
    table = tableOf(askWorld()),
  }: {
    /** A deck seam, to count what the page tells it. */
    deck?: unknown;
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
  const box: Box = {
    draft: '',
    more: false,
    closed: 0,
    usable,
    focused: 0,
    props: {},
    rich: false,
    ready: [],
    pending: false,
    failed: false,
    place: false,
    released: [],
    confirmed: true,
    held: false,
    grabs: 0,
    frees: 0,
    sendingOrdinary: false,
    same: true,
    line: '',
  };
  release = registerComposerQuoteTarget({
    daemonId,
    ferretId: FERRET,
    item: 'A1',
    draft: () => box.draft,
    holdsMore: () => box.more,
    grab: line => {
      if (box.held) return { ok: false, why: 'Your answer is already on its way.' };
      if (box.sendingOrdinary)
        return { ok: false, why: 'This box is sending a message. Press again when it has gone.' };
      box.held = true;
      box.grabs += 1;
      box.line = line(box.ready.length);
      return {
        ok: true,
        files: { ids: box.ready, pending: box.pending, failed: box.failed, place: box.place || box.more },
      };
    },
    free: () => {
      box.held = false;
      box.frees += 1;
    },
    confirmIds: async () => box.confirmed,
    same: () => box.same,
    release: async ids => void box.released.push(ids),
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
      <RouterProvider>
        <AskPage
          ask="A1"
          deck={deck as never}
          onBack={() => {
            box.closed += 1;
          }}
          runtime={table.runtime}
        />
      </RouterProvider>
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
  return { root: mounted.container, box, posts, world, type, table };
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

describe('the composer under an open ask', () => {
  it('is that ferret’s own, for this ask, below the words, and there is no second text box', async () => {
    const { root, box } = await open(CHOICE);
    const composer = root.querySelector('[data-stand-in-composer]') as HTMLElement;
    expect(box.props).toMatchObject({ ferret: FERRET, ask: 'A1' });
    expect(root.querySelector('.fy-ask-sheet')?.contains(composer)).toBe(false);
    expect(root.querySelector('textarea')).toBeNull();
  });

  it('puts the words in one order: about, background, where we are, what I need, the options, the ferret’s other tabs', async () => {
    const { root } = await open(CHOICE, [
      { name: 'Where we are', body: 'All counted.' },
      { name: 'Numbers', body: 'forty two' },
    ]);
    const parts = [...root.querySelectorAll<HTMLElement>('[data-ask-part], [data-ask-answer], [data-answer]')];
    expect(parts.map(part => part.dataset.askPart ?? (part.dataset.answer === undefined ? 'need' : 'option'))).toEqual([
      'about',
      'background',
      'where',
      'need',
      'option',
      'option',
      'tab',
    ]);
    expect(root.querySelector('[data-recommended]')?.textContent).toContain('Home server');
    expect(root.querySelectorAll('[data-recommended]')).toHaveLength(1);
    // A further tab is one tap away, not a wall of text.
    expect(root.textContent).not.toContain('forty two');
    await click(root, { text: 'Numbers' });
    expect(root.textContent).toContain('forty two');
  });

  it('an opened NOTICE asks nothing: no "What I need from you", only Got it; "…" keeps Copy link and has no Skip', async () => {
    const { root } = await open({ type: 'notice' });
    expect(root.querySelector('[data-ask-answer]')?.getAttribute('aria-label')).toBe('Got it');
    expect(root.textContent).not.toContain('What I need from you');
    expect(root.querySelector('[data-ask-about="need"]')).toBeNull();
    expect(root.querySelector('[data-answer="got-it"]')).not.toBeNull();
    await click(root, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent);
    expect(items).toContain('Copy link');
    expect(items).not.toContain('Skip');
  });

  it('a choice keeps its "What I need from you" heading and its Skip', async () => {
    const { root } = await open(CHOICE);
    expect(root.querySelector('[data-ask-answer]')?.getAttribute('aria-label')).toBe('What I need from you');
    expect(root.querySelector('[data-ask-about="need"]')).not.toBeNull();
    await click(root, '[data-ask-more]');
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map(each => each.textContent);
    expect(items).toContain('Skip');
  });

  it('quotes a part into the composer after what is already typed, and sends nothing', async () => {
    const { root, box, posts } = await open(CHOICE);
    box.draft = 'Hello';
    await click(root, '[data-ask-about="background"]');
    expect(box.draft).toBe('Hello\n\n> Background: They go back to 2014.\n\n');
    expect(box.focused).toBe(1);
    expect(posts()).toEqual([]);
  });

  it('quotes the ask itself too, and Escape on a button closes the page', async () => {
    const { root, box } = await open(CHOICE);
    await click(root, '[data-ask-about="need"]');
    expect(box.draft).toContain('> What I need from you: Pick one place.');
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
    expect(root.querySelector('[data-ask-in-words]')).not.toBeNull();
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

  it('keeps Send the answer while one is on its way, so the same words never go out again as a message', async () => {
    const { root, box, world, posts } = await open({ type: 'reply' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    world.daemon.routes = { 'POST /v1/ferrets/:ferretId/agenda': () => held.then(() => ({})) };
    box.draft = 'Sunday Table';
    await interact(() => (box.props.answerForm as () => void)());
    expect(root.textContent).toContain('Sending…');
    expect(() => (box.props.answerForm as () => void)()).toThrow('on its way');
    release();
    await spin();
    expect(posts()).toHaveLength(1);
    expect(box.draft).toBe('');
  });

  it('a reply that comes after the owner left never takes them away from what they opened since', async () => {
    const { world, box } = await open({ type: 'reply' });
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    world.daemon.routes = { 'POST /v1/ferrets/:ferretId/agenda': () => held.then(() => ({})) };
    box.draft = 'Sunday Table';
    await interact(() => (box.props.answerForm as () => void)());
    // The owner closes the page while the answer is on its way (another item opens in its place).
    await mounted?.unmount();
    mounted = null;
    release();
    await spin();
    expect(box.closed).toBe(0);
  });

  it('sends a question about a part as a message, never as the answer, until the owner says it is the answer', async () => {
    const { root, box, type, table } = await open({ type: 'reply', context: 'They go back to 2014.' });
    await click(root, '[data-ask-about="background"]');
    expect(box.props.answerForm).toBeUndefined();
    expect(root.querySelector('[data-ask-asking]')?.textContent).toContain('this stays open');
    await click(root, { text: 'It is my answer' });
    expect(box.props.answerForm).toBeDefined();
    await click(root, '[data-ask-about="background"]');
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
    expect(root.querySelector('[data-ask-in-words]')).not.toBeNull();
    expect(posts()).toEqual([]);
  });

  it('never leaves words behind a round’s pick unsaid: it asks first, for those words only', async () => {
    const action = {
      type: 'choice',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'not-now', label: 'Not now' },
      ],
    };
    const { root, posts, type, world } = await open({ type: 'agenda' }, undefined, {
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
    world.daemon.asks.A1 = full(1, { from: FERRET, type: 'agenda', version: 2 });
    await interact(() => world.changed());
    await spin();
    expect(root.querySelector('[data-ask-held]')).toBeNull();
    await click(root, '[data-answer="approve"]');
    await click(root, { text: 'pick without them' });
    expect(posts().map(each => each.body)).toEqual([{ etag: 'etag-2', reply: { type: 'choice', choice: 'approve' } }]);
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

    it('Not needed asks once more, with the focus on the harmless answer, and sends nothing when it is kept or left', async () => {
      const { root, posts } = await open({ type: 'yesno' });
      await fromMenu(root, 'Not needed');
      expect(root.querySelector('[data-ask-closing]')?.textContent).toContain('Close it without an answer?');
      expect(document.activeElement).toBe(root.querySelector('[data-ask-keep]'));
      await click(root, '[data-ask-keep]');
      expect(root.querySelector('[data-ask-closing]')).toBeNull();
      await fromMenu(root, 'Not needed');
      expect(root.querySelector('[data-ask-closing]')).not.toBeNull();
      await mounted?.unmount();
      mounted = null;
      await spin();
      expect(posts()).toEqual([]);
    });

    it('closes it once, with the words that were typed', async () => {
      const { root, box, posts } = await open({ type: 'yesno' });
      box.draft = 'we moved on';
      await fromMenu(root, 'Not needed');
      await interact(() => {
        const button = root.querySelector<HTMLButtonElement>('[data-ask-close-it]');
        button?.click();
        button?.click();
        root.querySelector<HTMLButtonElement>('[data-answer]')?.click();
      });
      await spin();
      expect(posts().map(each => each.body)).toEqual([{ ...NOT_NEEDED, note: 'we moved on' }]);
      expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Closed as not needed.');
      // The machine has it: the page leaves by itself.
      expect(box.closed).toBe(1);
      expect(box.draft).toBe('');
    });

    it('takes the question away when the item is rewritten: only words on screen are ever closed', async () => {
      const { root, posts, world } = await open({ type: 'yesno' });
      await fromMenu(root, 'Not needed');
      world.daemon.asks.A1 = full(1, { from: FERRET, type: 'yesno', version: 2, title: 'Another question' });
      await interact(() => world.changed());
      await waitFor(() => root.querySelector('[data-ask-closing]') === null, 'the question taken away');
      expect(posts()).toEqual([]);
    });
  });

  it('still says what was asked once the ask is closed', async () => {
    const { root } = await open({ type: 'reply', state: 'answered', howToResolve: 'What should it be called?' });
    expect(root.querySelector('[data-ask-part="needed"]')?.textContent).toContain('What should it be called?');
  });

  it('never answers past a file in the box: it says so, and nothing is sent', async () => {
    const question = await open({ type: 'reply' });
    question.box.draft = 'See the file';
    question.box.more = true;
    expect(() => (question.box.props.answerForm as () => void)()).toThrow('words only');
    release?.();
    await mounted?.unmount();
    const choice = await open(CHOICE);
    choice.box.more = true;
    await click(choice.root, '[data-recommended]');
    expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain('words only');
    expect([...question.posts(), ...choice.posts()]).toEqual([]);
  });

  describe('files that go WITH the answer', () => {
    const bodyOf = (post: { body?: unknown } | undefined) => JSON.stringify(post?.body);

    it('one request carries the ids of the ready files; exactly those leave the box once the machine has it', async () => {
      const choice = await open(CHOICE);
      choice.box.ready = ['att_a', 'att_b'];
      await click(choice.root, '[data-recommended]');
      expect(choice.posts()).toHaveLength(1);
      expect(bodyOf(choice.posts()[0])).toContain('"attachmentIds":["att_a","att_b"]');
      expect(choice.box.released).toEqual([['att_a', 'att_b']]);
    });

    it('a place in the box, a file still going up and a file that failed each stop the answer with a sentence; nothing is sent', async () => {
      for (const [flag, words] of [
        ['place', 'words only'],
        ['pending', 'One file is still uploading'],
        ['failed', 'did not go up'],
      ] as const) {
        const choice = await open(CHOICE);
        choice.box[flag] = true;
        await click(choice.root, '[data-recommended]');
        expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain(words);
        expect(choice.posts()).toEqual([]);
        release?.();
        await mounted?.unmount();
      }
    });

    it('a refused answer keeps every file in the box; a machine that does not know the field says to update it', async () => {
      const choice = await open(CHOICE);
      choice.box.ready = ['att_a'];
      choice.table.world.daemon.answer = { status: 400, code: 'invalid', message: 'unrecognized key attachmentIds' };
      await click(choice.root, '[data-recommended]');
      expect(choice.box.released).toEqual([]);
      expect(choice.root.textContent).toContain('older than this app');
    });

    it('words and files go in the same press: an answer in words carries the ids too', async () => {
      const question = await open({ type: 'reply' });
      question.box.draft = 'Sunday Table';
      question.box.ready = ['att_a'];
      await interact(() => (question.box.props.answerForm as () => void)());
      await spin();
      expect(bodyOf(question.posts()[0])).toContain('"attachmentIds":["att_a"]');
      expect(bodyOf(question.posts()[0])).toContain('Sunday Table');
      expect(question.box.released).toEqual([['att_a']]);
    });

    it('a draft the daemon has not confirmed yet sends NOTHING: the chip is not safe, and the box says so', async () => {
      const choice = await open(CHOICE);
      choice.box.ready = ['att_a'];
      choice.box.confirmed = false;
      await click(choice.root, '[data-recommended]');
      expect(choice.posts()).toEqual([]);
      expect(choice.root.textContent).toContain('not saved yet');
      expect(choice.box.released).toEqual([]);
      // the guard is given back on EVERY outcome, so the box is free again
      expect(choice.box.held).toBe(false);
    });

    it('the box is held from the press and says so; given back after a yes, a refusal and a doubt', async () => {
      const choice = await open(CHOICE);
      choice.box.ready = ['att_a', 'att_b'];
      await click(choice.root, '[data-recommended]');
      expect([choice.box.grabs, choice.box.frees, choice.box.held]).toEqual([1, 1, false]);
      expect(choice.box.line).toBe('Sending your answer with 2 files…');
      const refused = await open(CHOICE);
      refused.box.ready = ['att_a'];
      refused.table.world.daemon.answer = { status: 400, code: 'invalid', message: 'nope' };
      await click(refused.root, '[data-recommended]');
      expect([refused.box.held, refused.box.frees]).toEqual([false, 1]);
    });

    it('a box that is itself sending a message, or already held, refuses the press with a sentence and sends nothing', async () => {
      const choice = await open(CHOICE);
      choice.box.ready = ['att_a'];
      choice.box.sendingOrdinary = true;
      await click(choice.root, '[data-recommended]');
      expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain('sending a message');
      expect(choice.posts()).toEqual([]);
      expect(choice.box.released).toEqual([]);
    });

    it('the files changed between the confirmation and the request: NOTHING is sent and the files stay', async () => {
      const choice = await open(CHOICE);
      choice.box.ready = ['att_a'];
      choice.box.same = false;
      await click(choice.root, '[data-recommended]');
      expect(choice.posts()).toEqual([]);
      expect(choice.root.textContent).toContain('changed while your answer was being prepared');
      expect(choice.box.released).toEqual([]);
      expect(choice.box.held).toBe(false);
    });

    it('a file named in an EARLIER round’s recorded answer wears the quiet line; nothing is removed', async () => {
      const action = { type: 'got-it' };
      const { box, table } = await open({ type: 'agenda' }, undefined, {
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
              rounds: [
                {
                  action,
                  reply: {
                    at: '2026-12-23T12:00:00.000Z',
                    by: 'owner',
                    answer: { effect: 'done', attachmentIds: ['att_a'] },
                  },
                },
                { action },
              ],
            },
          };
        },
      });
      expect(
        composerMarksOf(daemonFerretScope({ daemonId: table.runtime.connection.daemonId }, FERRET, 'A1')).get('att_a'),
      ).toBe('went with your last answer');
      expect(box.released).toEqual([]);
    });

    it('an old task’s Need more info cannot carry files: the press only says so, sends nothing, clears nothing', async () => {
      const task = await open({ type: 'task', title: 'Fix the door' });
      task.box.ready = ['att_a'];
      const needs = Array.from(task.root.querySelectorAll('button')).find(
        button => button.textContent?.trim() === 'Need more info',
      );
      expect(needs).toBeDefined();
      await interact(() => (needs as HTMLButtonElement).click());
      await spin();
      expect(task.posts()).toEqual([]);
      expect(task.root.querySelector('[data-ask-hint]')?.textContent).toContain('cannot take files');
      expect(task.box.released).toEqual([]);
      expect(task.box.held).toBe(false);
    });

    it('the deck is never told about an answer that cannot take files: the refusal comes first, so a Skip still works', async () => {
      const told: string[] = [];
      const deck = {
        facts: () => undefined,
        onSending: () => {
          told.push('sending');
          return true;
        },
        onSent: () => told.push('sent'),
        onRefused: () => told.push('refused'),
        onUnknown: () => told.push('unknown'),
      };
      const task = await open({ type: 'task', title: 'Fix the door' }, undefined, { deck });
      task.box.ready = ['att_a'];
      const needs = Array.from(task.root.querySelectorAll('button')).find(
        button => button.textContent?.trim() === 'Need more info',
      );
      await interact(() => (needs as HTMLButtonElement).click());
      await spin();
      expect(told).toEqual([]);
      expect(task.root.querySelector('[data-ask-hint]')?.textContent).toContain('cannot take files');
    });

    it('an answer with no files is exactly as before: no field is added', async () => {
      const choice = await open(CHOICE);
      await click(choice.root, '[data-recommended]');
      expect(bodyOf(choice.posts()[0])).not.toContain('attachmentIds');
      expect(choice.box.released).toEqual([]);
    });
  });

  it('draws a box of its own for an answer in words when the ferret’s takes none', async () => {
    const { root, box, posts } = await open({ type: 'reply' }, undefined, { usable: false });
    expect(root.querySelector('[data-ask-about]')).toBeNull();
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

  it('a to-do says so the moment words are typed in the real box, and not before', async () => {
    const { root, type } = await open(
      { type: 'agenda', about: { kind: 'machine' }, raiser: 'board' } as never,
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
