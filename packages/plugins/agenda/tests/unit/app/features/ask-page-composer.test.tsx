/**
 * THE FERRET'S REAL COMPOSER UNDER AN OPEN ASK (owner, 2026-12-23: "agenda is just a smaller view of a convo"): it is always there, a
 * part of the ask can be asked about in it, the words in it travel with an answer once, and a question is answered by its Send.
 * The composer here is a stand-in that registers itself exactly as Conversation's does.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { type FilesFirst, registerComposerQuoteTarget } from '@ferretry/app';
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
  /** How sending the box's files alone ends; the messages it was asked to send. */
  filesOut: FilesFirst | undefined;
  filesSent: string[];
  seeds: string[];
  discarded: number;
  /** Held back until released: a send that has not been answered yet. */
  gate: Promise<void> | undefined;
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
    table = tableOf(askWorld()),
  }: {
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
    filesOut: undefined,
    filesSent: [],
    seeds: [],
    discarded: 0,
    gate: undefined,
  };
  release = registerComposerQuoteTarget({
    daemonId,
    ferretId: FERRET,
    item: 'A1',
    draft: () => box.draft,
    holdsMore: () => box.more,
    discardFiles: async () => {
      box.discarded += 1;
      return 'discarded' as const;
    },
    sendFiles: async (message, seed) => {
      // Nothing in the box and nothing held: nothing to send.
      if (!box.more) return { kind: 'none' };
      box.filesSent.push(message);
      box.seeds.push(seed);
      await box.gate;
      const out: FilesFirst = box.filesOut ?? { kind: 'none' };
      if (out.kind === 'sent') box.more = false;
      return out;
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
    await click(root, '[data-ask-later]');
    await interact(() => void root.querySelector('[data-ask-later]')?.dispatchEvent(pressEscape()));
    expect(box.closed).toBe(0);
    expect(root.querySelector('[data-ask-later]')?.getAttribute('aria-expanded')).toBe('false');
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
    expect(root.querySelector('[data-ask-skip]')).not.toBeNull();
  });

  describe('Skip and Not needed', () => {
    const NOT_NEEDED = { action: 'dismiss', id: 'A1', askVersion: 1 };

    it('Skip goes back and sends nothing: the item stays open, and the words stay in the box', async () => {
      const { root, box, posts } = await open({ type: 'yesno' });
      box.draft = 'half a thought';
      await click(root, '[data-ask-skip]');
      expect(box.closed).toBe(1);
      await mounted?.unmount();
      mounted = null;
      expect(posts()).toEqual([]);
      expect(box.draft).toBe('half a thought');
    });

    it('Not needed asks once more, with the focus on the harmless answer, and sends nothing when it is kept or left', async () => {
      const { root, posts } = await open({ type: 'yesno' });
      await interact(() => {
        const button = root.querySelector<HTMLButtonElement>('[data-ask-not-needed]');
        button?.click();
        button?.click();
      });
      expect(root.querySelector('[data-ask-closing]')?.textContent).toContain('Close it without an answer?');
      expect(document.activeElement).toBe(root.querySelector('[data-ask-keep]'));
      await click(root, '[data-ask-keep]');
      expect(root.querySelector('[data-ask-closing]')).toBeNull();
      expect(root.querySelector('[data-ask-not-needed]')).not.toBeNull();
      await click(root, '[data-ask-not-needed]');
      await mounted?.unmount();
      mounted = null;
      await spin();
      expect(posts()).toEqual([]);
    });

    it('closes it once, with the words that were typed', async () => {
      const { root, box, posts } = await open({ type: 'yesno' });
      box.draft = 'we moved on';
      await click(root, '[data-ask-not-needed]');
      await interact(() => {
        const button = root.querySelector<HTMLButtonElement>('[data-ask-close-it]');
        button?.click();
        button?.click();
        root.querySelector<HTMLButtonElement>('[data-answer]')?.click();
      });
      await spin();
      expect(posts().map(each => each.body)).toEqual([{ ...NOT_NEEDED, note: 'we moved on' }]);
      expect(root.querySelector('[data-ask-sent]')?.textContent).toBe('Closed as not needed.');
      expect(box.draft).toBe('');
    });

    it('takes the question away when the item is rewritten: only words on screen are ever closed', async () => {
      const { root, posts, world } = await open({ type: 'yesno' });
      await click(root, '[data-ask-not-needed]');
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
    await interact(() => (question.box.props.answerForm as () => void)());
    await spin();
    expect(question.root.querySelector('[data-ask-hint]')?.textContent).toContain('words only');
    release?.();
    await mounted?.unmount();
    const choice = await open(CHOICE);
    choice.box.more = true;
    await click(choice.root, '[data-recommended]');
    expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain('words only');
    expect([...question.posts(), ...choice.posts()]).toEqual([]);
  });

  it('an answer with files: the files go first as one message that names the item, then the answer, and never twice', async () => {
    const choice = await open(CHOICE);
    choice.box.more = true;
    choice.box.filesOut = { kind: 'sent' };
    await click(choice.root, '[data-recommended]');
    expect(choice.box.filesSent).toEqual(['Files for my answer to ^A1, which follows.']);
    expect(choice.posts()).toHaveLength(1);
    expect(choice.box.more).toBe(false);
  });

  it('files that do not go stop the answer: nothing is answered, the files stay, and it says why', async () => {
    const choice = await open(CHOICE);
    choice.box.more = true;
    choice.box.filesOut = {
      kind: 'refused',
      words: 'The files did not go, so nothing was answered. The ferret is not taking files.',
    };
    await click(choice.root, '[data-recommended]');
    expect(choice.posts()).toEqual([]);
    expect(choice.box.more).toBe(true);
    expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain(
      'The files did not go, so nothing was answered.',
    );
    expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain('The ferret is not taking files.');
  });

  it('files kept for the connection stop the answer too: they arrive once, so the box lets them go', async () => {
    const choice = await open(CHOICE);
    choice.box.more = true;
    choice.box.filesOut = { kind: 'waiting' };
    await click(choice.root, '[data-recommended]');
    expect(choice.posts()).toEqual([]);
    expect(choice.root.querySelector('[data-ask-hint]')?.textContent).toContain('wait for the connection');
    // Discard is the owner's own way out of a held message.
    expect(choice.root.querySelector('[data-ask-discard-files]')).not.toBeNull();
    // They stay in the box, and the same press again is the SAME send (the same seed); once the machine says yes the answer follows.
    expect(choice.box.more).toBe(true);
    await click(choice.root, '[data-recommended]');
    expect(choice.box.seeds).toHaveLength(2);
    expect(choice.box.seeds[1]).toBe(choice.box.seeds[0]);
    await click(choice.root, '[data-ask-discard-files]');
    expect(choice.box.discarded).toBe(1);
    choice.box.filesOut = { kind: 'sent' };
    await click(choice.root, '[data-recommended]');
    expect(choice.box.seeds[2]).toBe(choice.box.seeds[0]);
    expect(choice.posts()).toHaveLength(1);
    // Answered: the next files are a new send.
    await click(choice.root, '[data-recommended]');
  });

  it('while the files are on their way the buttons are off, and a second press sends nothing', async () => {
    const choice = await open(CHOICE);
    choice.box.more = true;
    choice.box.filesOut = { kind: 'sent' };
    let open1: () => void = () => undefined;
    choice.box.gate = new Promise<void>(resolve => {
      open1 = resolve;
    });
    await click(choice.root, '[data-recommended]');
    await click(choice.root, '[data-recommended]');
    expect(choice.box.filesSent).toHaveLength(1);
    open1();
    await spin();
    expect(choice.posts()).toHaveLength(1);
  });

  it('a words answer with files in the box: the files first, then the words, and a refused answer says they are with the ferret', async () => {
    const question = await open({ type: 'reply' });
    question.box.draft = 'Sunday Table';
    question.box.more = true;
    question.box.filesOut = { kind: 'sent' };
    question.table.world.daemon.answer = { status: 409, code: 'closed', message: 'that ask is closed' };
    await interact(() => (question.box.props.answerForm as () => void)());
    await spin();
    expect(question.box.filesSent).toHaveLength(1);
    expect(question.root.textContent).toContain('The files are already with your ferret.');
  });

  it('an answer the machine refuses after the files went says they are with the ferret, and a second press sends no file', async () => {
    const choice = await open(CHOICE);
    choice.box.more = true;
    choice.box.filesOut = { kind: 'sent' };
    choice.table.world.daemon.answer = { status: 409, code: 'closed', message: 'that ask is closed' };
    await click(choice.root, '[data-recommended]');
    expect(choice.root.textContent).toContain('The files are already with your ferret.');
    await click(choice.root, '[data-recommended]');
    expect(choice.box.filesSent).toHaveLength(1);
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
