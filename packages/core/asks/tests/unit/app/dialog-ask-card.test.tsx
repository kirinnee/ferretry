/**
 * The Asks card of a ferret parked on a permission prompt or a harness dialog: its chat already holds the harness's own
 * card, so the chat's Asks panel leaves this ask out and the Inbox keeps it, headed by the whole title in the ferret's
 * name, one sentence of what to do and a Cancel as big as its word. Over the REAL Asks daemon half.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  ShellContext,
  WithAppHooks,
  interact,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
} from '@ferretry/app/testing';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { WaitingScreen } from '../../../app/features/asks/waiting-screen.tsx';
import { headingOf, headlineOf } from '../../../app/features/asks/asks-model.ts';
import { isHarnessPromptAsk, isHarnessPromptKey } from '../../../contract/v2/index.ts';
import { CHOICE, world } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  });
};

const WHY = 'Answer it in its console.';
const hash = 'a'.repeat(40);

/** What Conversation raises for a ferret parked on a wait (`prompt-asks.ts`), by the wait's kind. */
const prompt = (kind: 'permission' | 'dialog' | 'prompt', title: string) => ({
  draft: {
    kind: 'task' as const,
    title,
    why: WHY,
    howToResolve: 'Nothing to answer on this card; it closes by itself when the wait ends.',
    about: { kind: 'ferret' as const, ref: 'f1' },
    from: 'f1',
    raisedBy: 'daemon' as const,
    urgency: 2,
  },
  raiseKey: `conversation.prompt:p:${kind}:${hash}`,
});

async function raisePrompt(
  w: Awaited<ReturnType<typeof world>>,
  kind: 'permission' | 'dialog' | 'prompt',
  title: string,
) {
  const { draft, raiseKey } = prompt(kind, title);
  return await w.half.asksV2For('conversation').raise(draft, { requestId: `r-${kind}`, raiseKey, mode: 'standing' });
}

describe('which asks are a harness prompt wait', () => {
  it('is a permission or a dialog wait of any raiser, and nothing else', () => {
    const ref = (sourceRef: string | null) => ({ sourceRef });
    expect(isHarnessPromptAsk(ref(`standing:conversation:conversation.prompt:p:dialog:${hash}`))).toBe(true);
    expect(isHarnessPromptAsk(ref(`standing:conversation:conversation.prompt:p:permission:${hash}`))).toBe(true);
    // The pane's own words have no card of their own in the chat, so their ask stays there.
    expect(isHarnessPromptAsk(ref(`standing:conversation:conversation.prompt:p:prompt:${hash}`))).toBe(false);
    expect(isHarnessPromptAsk(ref('standing:budget:budget.paid-call-blocked:1'))).toBe(false);
    expect(isHarnessPromptAsk(ref(null))).toBe(false);
    expect(isHarnessPromptAsk({})).toBe(false);
  });

  it('reads the same rule off a raise key, which is what a list row’s flag is made from', () => {
    expect(isHarnessPromptKey(`conversation.prompt:p:dialog:${hash}`)).toBe(true);
    expect(isHarnessPromptKey(`conversation.prompt:p:permission:${hash}`)).toBe(true);
    expect(isHarnessPromptKey(`conversation.prompt:p:prompt:${hash}`)).toBe(false);
    // The Warden's notice for the same wait stands under its own key.
    expect(isHarnessPromptKey('f.mxkpfrbl-1dcb94eb.warden-dialog:abc123')).toBe(true);
    expect(isHarnessPromptKey('f.mxkpfrbl-1dcb94eb.warden:stuck-loop')).toBe(false);
    expect(isHarnessPromptAsk({ sourceRef: 'standing:warden:f.mxkpfrbl-1dcb94eb.warden-dialog:abc123' })).toBe(true);
    expect(isHarnessPromptKey('budget.paid-call-blocked:1')).toBe(false);
    expect(isHarnessPromptKey(null)).toBe(false);
    expect(isHarnessPromptKey(undefined)).toBe(false);
  });
});

describe('the heading and the header', () => {
  it('heads a card with the whole title when the item has none of its own, never a cut one', () => {
    const subject = 'aurelia-the-second is waiting on a permission prompt';
    expect(headingOf({ subject })).toBe(subject);
    expect(headingOf({ subject: `  ${subject}  ` })).toBe(subject);
  });

  it('keeps an own title, and cuts a subject of several lines', () => {
    expect(
      headingOf({ title: 'Short own title', subject: 'A long subject that is not the title at all, really' }),
    ).toBe('Short own title');
    expect(headingOf({ subject: `${'word '.repeat(12)}\nsecond line` }).length).toBeLessThanOrEqual(41);
  });

  it('names the standing card by what it asks of the owner, not by the button', () => {
    expect(headlineOf({ kind: 'cancel' })).toBe('Needs your attention');
  });
});

describe("a ferret's chat", () => {
  it('draws no second card for a dialog wait, but still draws its other asks', async () => {
    const w = await world();
    await w.raise('f1', CHOICE);
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');

    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    const kinds = [...mounted.container.querySelectorAll('[data-ask]')].map(card => card.getAttribute('data-ask-kind'));
    expect(kinds).toEqual(['choice']);
    expect(mounted.container.textContent).not.toContain('zelda is waiting');
  });

  it('draws nothing at all when the dialog is the only thing waiting', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');
    await raisePrompt(w, 'permission', 'zelda is waiting on a permission prompt');

    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    expect(mounted.container.querySelector('[data-ferret-asks]')).toBeNull();
    expect(mounted.container.querySelector('[data-ask]')).toBeNull();
  });

  it('keeps the card of a pane’s own prompt words, which the chat has no card for', async () => {
    const w = await world();
    await raisePrompt(w, 'prompt', 'zelda is waiting on a prompt');

    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    expect(mounted.container.querySelectorAll('[data-ask]')).toHaveLength(1);
  });
});

/** A shell that has the claude-code plugin built in and says it is OFF on this machine (no harness card can be mounted). */
const claudeCodeOff = {
  runtime: {
    appHook: () => undefined,
    surfaces: [{ id: 'claude-code' }],
    listedSurfaces: () => [],
    standing: () => ({ state: 'blocked', reason: 'off' }),
    subscribe: () => () => undefined,
    version: () => 0,
  },
};

describe('a ferret’s chat with the plugin that draws the harness card OFF', () => {
  it('still draws the Asks card for a dialog wait, since it is then the only card the owner has', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');

    mounted = await mount(
      <ShellContext.Provider value={claudeCodeOff as never}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </ShellContext.Provider>,
    );
    await settle();

    expect(mounted.container.querySelectorAll('[data-ask-kind="cancel"]')).toHaveLength(1);
    expect(mounted.container.textContent).toContain('zelda is waiting on a dialog');
  });
});

describe('the Inbox card of a dialog wait', () => {
  it('says the title once and whole, one sentence of what to do, and one small Cancel', async () => {
    const w = await world();
    const title = 'aurelia-the-second is waiting on a permission prompt';
    // The screen reads every live ferret's board: f1 is live once it has raised something.
    await w.raise('f1', CHOICE);
    await raisePrompt(w, 'permission', title);
    noteClientDaemon(w.client, 'alpha');

    mounted = await mount(
      <WithAppHooks provided={{}}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();

    const card = must(mounted.container.querySelector('[data-ask-kind="cancel"]'), 'the dialog card');
    expect(must(card.querySelector('h3'), 'the heading').textContent).toBe(title);
    // Each sentence once: the title is not said again as a subject, and the why is the one line under it.
    const paragraphs = [...card.querySelectorAll('p')].map(each => each.textContent);
    expect(paragraphs).toEqual([WHY]);
    expect(card.textContent?.split(title)).toHaveLength(2);
    expect(card.textContent).not.toMatch(/…|\.\.\./u);
    const cancel = [...card.querySelectorAll('button')];
    expect(cancel.map(each => each.textContent?.trim())).toEqual(['Cancel']);
    // Sized to its word: no full-width class on it, and its row wraps like the dialog card's answers do.
    expect(must(cancel[0], 'the button').className).not.toContain('w-full');
    expect(must(cancel[0]?.parentElement, 'its row').className).toContain('flex-wrap');
  });
});
