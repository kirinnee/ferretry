/**
 * The Asks card of a ferret parked on a permission prompt or a harness dialog: while the harness's own card is SHOWN in
 * its chat (its plugin says so), the chat's Asks panel leaves this ask out and the Inbox keeps it, headed by the whole title in the ferret's
 * name, one sentence of what to do and a Cancel as big as its word. Over the REAL Asks daemon half.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { reportHarnessPromptCard } from '@ferretry/app';
import {
  WithAppHooks,
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  noteClientDaemon,
} from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { WaitingScreen } from '../../../app/features/asks/waiting-screen.tsx';
import { headingOf, headlineOf } from '../../../app/features/asks/asks-model.ts';
import {
  harnessCardShowsAsk,
  harnessPromptFlag,
  harnessPromptIdOfAsk,
  harnessPromptIdOfKey,
  harnessPromptKindOfAsk,
  harnessPromptKindOfKey,
  isHarnessPromptAsk,
  isHarnessPromptKey,
} from '../../../contract/v2/index.ts';
import { CHOICE, world } from './support.ts';

let mounted: Mounted | undefined;
let clock: ManualClock | undefined;
const reports: (() => void)[] = [];
afterEach(async () => {
  try {
    await mounted?.unmount();
  } finally {
    clock?.restore();
    clock = undefined;
  }
  mounted = undefined;
  for (const clear of reports.splice(0)) clear();
});

/** The harness's card for the prompt `id` is shown for `ferret` until the returned call (or the end of the test) says it is not. */
const cardShown = (ferret: string, kind: string, id = ID): (() => void) => {
  const clear = reportHarnessPromptCard(ferret, kind, id);
  reports.push(clear);
  return clear;
};

/**
 * Draws a card on a made-up clock that nobody moves: the page's watch of its buttons (an interval of 100 ms) is not a real wait, which a full
 * machine would outlast and the unit guard would refuse. The DOM stands first, or registering it puts the real timers over the made-up ones.
 */
const show = async (tree: ReactElement): Promise<Mounted> => {
  ensureDom();
  clock = installManualClock();
  return await mount(tree);
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 60; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const WHY = 'It cannot go on until it gets an answer.';
const hash = 'a'.repeat(40);
/** The prompt's own id: the one the card's panel reports and the raise key ends in. */
const ID = '0123456789abcdef';
const OTHER_ID = 'fedcba9876543210';

/** What Conversation raises for a ferret parked on a wait (`prompt-asks.ts`), by the wait's kind. */
const prompt = (kind: 'permission' | 'dialog' | 'prompt', title: string, id = ID) => ({
  draft: {
    kind: 'task' as const,
    title,
    why: WHY,
    howToResolve: 'Open its chat and answer there. Then this closes by itself.',
    about: { kind: 'ferret' as const, ref: 'f1' },
    from: 'f1',
    raisedBy: 'daemon' as const,
    urgency: 2,
  },
  raiseKey: `conversation.prompt:p:${kind}:${id === ID ? hash : 'b'.repeat(40)}:${id}`,
});

async function raisePrompt(
  w: Awaited<ReturnType<typeof world>>,
  kind: 'permission' | 'dialog' | 'prompt',
  title: string,
  id = ID,
) {
  const { draft, raiseKey } = prompt(kind, title, id);
  return await w.half
    .asksV2For('conversation')
    .raise(draft, { requestId: `r-${kind}-${id}`, raiseKey, mode: 'standing' });
}

describe('which asks are a harness prompt wait', () => {
  it('is a permission or a dialog wait of any raiser, named by its kind, and nothing else', () => {
    const ref = (sourceRef: string | null) => ({ sourceRef });
    expect(harnessPromptKindOfAsk(ref(`standing:conversation:conversation.prompt:p:dialog:${hash}:${ID}`))).toBe(
      'dialog',
    );
    expect(harnessPromptKindOfAsk(ref(`standing:conversation:conversation.prompt:p:permission:${hash}:${ID}`))).toBe(
      'permission',
    );
    // The pane's own words have no card of their own in the chat, so their ask stays there.
    expect(
      harnessPromptKindOfAsk(ref(`standing:conversation:conversation.prompt:p:prompt:${hash}:${ID}`)),
    ).toBeUndefined();
    expect(harnessPromptKindOfAsk(ref('standing:budget:budget.paid-call-blocked:1'))).toBeUndefined();
    expect(harnessPromptKindOfAsk(ref(null))).toBeUndefined();
    expect(harnessPromptKindOfAsk({})).toBeUndefined();
  });

  it('reads the same rule off a raise key, which is what a list row’s flag is made from', () => {
    expect(harnessPromptKindOfKey(`conversation.prompt:p:dialog:${hash}:${ID}`)).toBe('dialog');
    expect(harnessPromptKindOfKey(`conversation.prompt:p:permission:${hash}:${ID}`)).toBe('permission');
    expect(harnessPromptKindOfKey(`conversation.prompt:p:prompt:${hash}:${ID}`)).toBeUndefined();
    // The Warden's notice for the same wait stands under its own key, and is a dialog's.
    expect(harnessPromptKindOfKey('f.mxkpfrbl-1dcb94eb.warden-dialog:abc123')).toBe('dialog');
    expect(harnessPromptKindOfKey('f.mxkpfrbl-1dcb94eb.warden:stuck-loop')).toBeUndefined();
    expect(harnessPromptKindOfAsk({ sourceRef: 'standing:warden:f.mxkpfrbl-1dcb94eb.warden-dialog:abc123' })).toBe(
      'dialog',
    );
    expect(harnessPromptKindOfKey('budget.paid-call-blocked:1')).toBeUndefined();
    expect(harnessPromptKindOfKey(null)).toBeUndefined();
    expect(harnessPromptKindOfKey(undefined)).toBeUndefined();
  });

  it('keeps the yes/no rule beside the kind: the same asks, the same keys', () => {
    expect(isHarnessPromptKey(`conversation.prompt:p:dialog:${hash}:${ID}`)).toBe(true);
    expect(isHarnessPromptKey(`conversation.prompt:p:prompt:${hash}:${ID}`)).toBe(false);
    expect(isHarnessPromptKey('f.mxkpfrbl-1dcb94eb.warden-dialog:abc123')).toBe(true);
    expect(isHarnessPromptKey(null)).toBe(false);
    expect(
      isHarnessPromptAsk({ sourceRef: `standing:conversation:conversation.prompt:p:permission:${hash}:${ID}` }),
    ).toBe(true);
    expect(isHarnessPromptAsk({ sourceRef: 'standing:budget:budget.paid-call-blocked:1' })).toBe(false);
    expect(isHarnessPromptAsk({})).toBe(false);
  });

  it('flags a row only for a wait the daemon raised', () => {
    expect(harnessPromptFlag('daemon', `conversation.prompt:p:dialog:${hash}:${ID}`)).toEqual({
      harnessPrompt: true,
      harnessPromptKind: 'dialog',
      harnessPromptId: ID,
    });
    // A key with no prompt id still flags its kind; the chat then has no identity to match and leaves the ask visible.
    expect(harnessPromptFlag('daemon', `conversation.prompt:p:dialog:${hash}`)).toEqual({
      harnessPrompt: true,
      harnessPromptKind: 'dialog',
    });
    expect(harnessPromptFlag('agent', `conversation.prompt:p:dialog:${hash}:${ID}`)).toEqual({});
    expect(harnessPromptFlag('daemon', null)).toEqual({});
  });

  it('reads the prompt id off a raise key: Conversation’s last segment, the Warden’s dialog id', () => {
    expect(harnessPromptIdOfKey(`conversation.prompt:p:dialog:${hash}:${ID}`)).toBe(ID);
    expect(harnessPromptIdOfKey(`conversation.prompt:p:permission:${hash}:${OTHER_ID}`)).toBe(OTHER_ID);
    expect(harnessPromptIdOfKey('f.mxkpfrbl-1dcb94eb.warden-dialog:abc123')).toBe('abc123');
    expect(
      harnessPromptIdOfAsk({ sourceRef: `standing:conversation:conversation.prompt:p:dialog:${hash}:${ID}` }),
    ).toBe(ID);
    // No identity: a key that names none, a key that is no harness prompt wait's, and nothing.
    expect(harnessPromptIdOfKey(`conversation.prompt:p:dialog:${hash}`)).toBeUndefined();
    expect(harnessPromptIdOfKey(`conversation.prompt:p:prompt:${hash}:${ID}`)).toBeUndefined();
    expect(harnessPromptIdOfKey('budget.paid-call-blocked:1')).toBeUndefined();
    expect(harnessPromptIdOfKey(undefined)).toBeUndefined();
    expect(harnessPromptIdOfAsk({})).toBeUndefined();
  });

  it('leaves an ask out of the chat only for the card of its own kind AND prompt that is shown', () => {
    const cards = (...shown: string[]) => ({
      shows: (kind: string, prompt: string) => shown.includes(`${kind}/${prompt}`),
    });
    expect(harnessCardShowsAsk({ kind: 'dialog', id: ID }, cards(`dialog/${ID}`))).toBe(true);
    expect(harnessCardShowsAsk({ kind: 'dialog', id: ID }, cards(`dialog/${OTHER_ID}`))).toBe(false);
    expect(harnessCardShowsAsk({ kind: 'dialog', id: ID }, cards(`permission/${ID}`))).toBe(false);
    expect(harnessCardShowsAsk({ kind: 'dialog', id: ID }, cards())).toBe(false);
    expect(harnessCardShowsAsk({ kind: 'dialog', id: undefined }, cards(`dialog/${ID}`))).toBe(false);
    expect(harnessCardShowsAsk({ kind: undefined, id: ID }, cards(`dialog/${ID}`))).toBe(false);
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

/** The chat's panel for f1, mounted over the real Asks half. */
async function drawPanel(w: Awaited<ReturnType<typeof world>>): Promise<void> {
  mounted = await show(
    <WithAppHooks provided={{}}>
      <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
    </WithAppHooks>,
  );
  await settle();
}

const askKinds = (): (string | null)[] =>
  [...(mounted?.container.querySelectorAll('[data-ask]') ?? [])].map(card => card.getAttribute('data-ask-kind'));

describe("a ferret's chat while the harness card is shown", () => {
  it('draws no second card for a dialog wait, but still draws its other asks', async () => {
    const w = await world();
    await w.raise('f1', CHOICE);
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');
    cardShown('f1', 'dialog');
    await drawPanel(w);

    expect(askKinds()).toEqual(['choice']);
    expect(mounted?.container.textContent).not.toContain('zelda is waiting');
  });

  it('draws nothing at all when the shown cards are the only thing waiting', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');
    await raisePrompt(w, 'permission', 'zelda is waiting on a permission prompt');
    cardShown('f1', 'dialog');
    cardShown('f1', 'permission');
    await drawPanel(w);

    expect(mounted?.container.querySelector('[data-ferret-asks]')).toBeNull();
    expect(mounted?.container.querySelector('[data-ask]')).toBeNull();
  });

  it('keeps the card of a pane’s own prompt words, which the chat has no card for', async () => {
    const w = await world();
    await raisePrompt(w, 'prompt', 'zelda is waiting on a prompt');
    cardShown('f1', 'dialog');
    await drawPanel(w);

    expect(mounted?.container.querySelectorAll('[data-ask]')).toHaveLength(1);
  });
});

describe("a ferret's chat while the card read lags the ask list", () => {
  it('keeps the newer dialog’s ask when the card shown is still the previous dialog’s', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog', OTHER_ID);
    cardShown('f1', 'dialog', ID);
    await drawPanel(w);

    expect(askKinds()).toEqual(['cancel']);
  });

  it('hides only the ask of the dialog whose card is shown, when two dialogs of the ferret are asked', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'first dialog ask', ID);
    await raisePrompt(w, 'dialog', 'second dialog ask', OTHER_ID);
    cardShown('f1', 'dialog', OTHER_ID);
    await drawPanel(w);

    expect(askKinds()).toEqual(['cancel']);
    expect(mounted?.container.textContent).toContain('first dialog ask');
    expect(mounted?.container.textContent).not.toContain('second dialog ask');
  });

  it('keeps a permission ask when the card shown is a dialog’s, even with the same prompt id', async () => {
    const w = await world();
    await raisePrompt(w, 'permission', 'zelda is waiting on a permission prompt', ID);
    cardShown('f1', 'dialog', ID);
    await drawPanel(w);

    expect(askKinds()).toEqual(['cancel']);
  });
});

describe("a ferret's chat while the harness card is NOT shown", () => {
  it('draws the Asks card for a dialog wait when no card is shown (its plugin off or its panel blocked), the only notice there is', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');
    await drawPanel(w);

    expect(askKinds()).toEqual(['cancel']);
    expect(mounted?.container.textContent).toContain('zelda is waiting on a dialog');
  });

  it('draws it when only the other kind of card is shown, or another ferret’s', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');
    cardShown('f1', 'permission');
    cardShown('f2', 'dialog');
    await drawPanel(w);

    expect(askKinds()).toEqual(['cancel']);
  });

  it('draws it again the moment the card goes (its prompt read failed or was declined), and hides it again when it returns', async () => {
    const w = await world();
    await raisePrompt(w, 'dialog', 'zelda is waiting on a dialog');
    const gone = cardShown('f1', 'dialog');
    await drawPanel(w);
    expect(askKinds()).toEqual([]);

    await interact(() => gone());
    await settle();
    expect(askKinds()).toEqual(['cancel']);

    await interact(() => cardShown('f1', 'dialog'));
    await settle();
    expect(askKinds()).toEqual([]);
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

    mounted = await show(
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
