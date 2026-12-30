/**
 * THE KIND THAT DRAWS A QUESTION WHOSE YES IS A RIGHT (179): which open Requests it lists (by raiser and key, never by a word), what a card
 * shows (the whole text, every tab, each button with what it reaches), and how a press goes out (the question's own version, a refusal said
 * in the daemon's words and the list read again, never a yes in focus).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RequestCard } from '@ferretry/app';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import {
  installManualClock,
  interact,
  mount,
  type Mounted,
  ShellContext,
  unseenFoot,
  WithViewPlace,
} from '@ferretry/app/testing';
import { NOT_HERE_WORDS, type RequestKind, STOOD_STILL, useRequestKinds } from '@ferretry/app';
import {
  MOST_CARDS,
  RightQuestionCard,
  rightQuestionHost,
  rightQuestionKind,
} from '../../../app/features/requests/right-question-kind.tsx';
import { unfenced } from '../../../app/features/requests/allowed-text.tsx';
import { DaemonResponseError } from '../../../app/lib/agenda-call.ts';
import { yesSays } from '../../../app/lib/yes-says.ts';
import { fleetIn } from '../../../app/lib/agenda-fleet.ts';
import { CARD_WAIT_MS, useMergeQuestion, YES_SETTLE_MS } from '../../../app/features/agenda/merge-question.tsx';
import type { AskFull } from '../../../contract/index.ts';
import { boxSizes } from '../../support/app/box-sizes.ts';
import { type Drawn, MERGE_KEY, MERGE_WHY, shellWithCard } from '../../support/app/merge-box.tsx';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const at = '2026-12-28T21:00:00.000Z';
const base = {
  state: 'open',
  urgency: 2,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'f1' },
  raisedBy: 'daemon',
  at,
} as const;

const row = (id: number, over: Record<string, unknown>) => ({
  ...base,
  id: `A${id}`,
  ref: `^A${id}`,
  type: 'yesno',
  title: `Question ${id}`,
  ...over,
});

const MERGE = row(3, { raiser: 'git-accounts', request: 'own', title: 'build-bot wants to merge acme/web#12' });
const GH = row(4, {
  raiser: 'git-accounts',
  request: 'own',
  type: 'choice',
  title: 'build-bot wants to run gh pr close',
});
const SIGNED_OUT = row(5, {
  raiser: 'git-accounts',
  request: 'own',
  type: 'notice',
  title: 'GitHub @made-up needs signing in',
});
const COPIED = row(6, { raiser: 'board', request: 'own', title: 'A look-alike' });
const RESTING = row(7, {
  raiser: 'tools',
  request: 'own',
  type: 'permission',
  waiting: 'ferret',
  title: 'Resting on its ferret',
});
const TOOL = row(8, { raiser: 'tools', request: 'own', type: 'permission', title: 'build-bot wants kubectl' });

const page = (rows: readonly unknown[]) => ({
  v: 1,
  entity: 'asks',
  next: null,
  version: 1,
  indexedAt: at,
  rows,
});

const WHOLE: Record<string, unknown> = {
  A3: { ...MERGE, why: 'Merge pull request 12 into main.', version: 4, raiseKey: 'merge-press:ab12:1' },
  A4: {
    ...GH,
    why: 'In acme/web, as @made-up.',
    version: 2,
    raiseKey: 'gh-ask:ab12:1',
    options: [
      { label: 'Allow once' },
      { label: 'No' },
      { label: 'For 1 hour', description: 'Every gh pr close in acme/web for one hour.' },
    ],
  },
  A8: { ...TOOL, why: 'Install kubectl for this project.', version: 1, raiseKey: 'tools.need:p:kubectl:1' },
};

const scripted = (rows: readonly unknown[]) => {
  const calls: string[] = [];
  const client = {
    call: async (route: string, init?: { params?: Record<string, string> }) => {
      calls.push(`${route} ${init?.params?.ask ?? ''}`.trim());
      if (route === 'GET /v1/agenda/asks') return page(rows);
      if (route === 'GET /v1/agenda/asks/:ask') return WHOLE[init?.params?.ask ?? ''];
      if (route === 'GET /v1/agenda/asks/:ask/:child')
        return {
          ...page([]),
          rows: init?.params?.ask === 'A4' ? [{ tab: 'The command', body: 'gh pr close 12 --comment "done"' }] : [],
        };
      throw new Error(`unscripted ${route}`);
    },
  };
  return { client, calls };
};

describe('which questions the kind lists', () => {
  it('lists a merge, a GitHub command and a tool by raiser and key; a notice of the same raiser, a look-alike and one resting on its ferret are none', async () => {
    const { client } = scripted([MERGE, GH, SIGNED_OUT, COPIED, RESTING, TOOL]);
    const kind = rightQuestionKind('made-up', client as never, fleetIn({}));
    const cards = await kind.list();
    expect(cards.map(card => card.ask).sort()).toEqual(['A3', 'A4', 'A8']);
    for (const card of cards) {
      expect(card.pending).toBe(true);
      expect(card.key).toBe(card.ask as string);
    }
    // The version of the words the card shows is on the card: a rewritten question is a new card.
    expect(cards.find(card => card.ask === 'A3')?.version).toBe('4');
  });

  it('lists a question that was open BEFORE the update (the daemon marks it by its raiser and key when it lists it), and not a ferret’s own copy of the key', async () => {
    const oldMerge = row(11, {
      raiser: 'git-accounts',
      request: 'own',
      title: 'build-bot wants to merge acme/web#9',
    });
    const oldTool = row(12, {
      raiser: 'tools',
      request: 'own',
      type: 'permission',
      title: 'build-bot wants kubectl',
    });
    const copy = row(13, {
      raiser: 'ferret-1',
      title: 'A ferret wrote this key itself',
    });
    // Each is read whole when listed, as an ask of the previous build would be.
    // (a list row carries no raise key: the daemon marks the row, the whole read holds the key)
    const keys = { A11: 'merge-press:abc:1', A12: 'tools.need:f1:kubectl', A13: 'merge-press:abc:1' } as const;
    for (const each of [oldMerge, oldTool, copy])
      WHOLE[each.id] = { ...each, why: 'Made-up words.', version: 1, raiseKey: keys[each.id as keyof typeof keys] };
    const kind = rightQuestionKind('made-up', scripted([oldMerge, oldTool, copy]).client as never, fleetIn({}));
    expect((await kind.list()).map(card => card.ask).sort()).toEqual(['A11', 'A12']);
  });

  it('lists a watch that waits for a yes, drawn by its own plugin, and no other question of that plugin', async () => {
    const watch = row(21, {
      raiser: 'loops',
      request: 'own',
      title: 'Approve a watch: The oak stands',
      about: { kind: 'task', ref: 'F12' },
      chat: 'ferret-1',
    });
    const stopped = row(22, { raiser: 'loops', title: 'A task stopped', about: { kind: 'task', ref: 'F12' } });
    WHOLE.A21 = {
      ...watch,
      why: 'It runs on this machine.',
      context: 'It is for the task “The oak stands”.',
      version: 3,
      raiseKey: 'loops.watch:F12:ab12',
    };
    const { client, calls } = scripted([watch, stopped]);
    const [card, ...more] = await rightQuestionKind('made-up', client as never, fleetIn({})).list();
    expect(more).toEqual([]);
    // It stands whole in the chat of the ferret that leads the task, though it is about the task.
    expect(card).toMatchObject({ ask: 'A21', anywhere: true, from: 'ferret-1', version: '3', pending: true });
    expect(calls.some(call => call.includes('/:child'))).toBe(false);
    // No answer of the Agenda's stands on it: its door can neither approve nor stop a watch.
    mounted = await mount(
      <>{card?.render({ onDone: () => undefined, onRefresh: () => undefined, surface: 'item' })}</>,
    );
    expect(mounted.container.querySelector('[data-watch-request-for]')?.textContent).toBe(
      'It is for the task “The oak stands”.',
    );
    expect(mounted.container.querySelector('button')).toBeNull();
    const elsewhere = await rightQuestionKind('made-up', client as never, fleetIn({}), false).list();
    expect(elsewhere[0]?.notHere).toBe(true);
  });

  it('lists nothing while no such question waits', async () => {
    const kind = rightQuestionKind('made-up', scripted([SIGNED_OUT, COPIED]).client as never, fleetIn({}));
    expect(await kind.list()).toEqual([]);
  });
});

describe('the card', () => {
  const give = async () => 'sent';

  it('shows the whole text, every tab, and each button with how far it reaches; no button is focused', async () => {
    const ask = WHOLE.A4 as AskFull;
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={ask}
        give={give}
        onDone={() => undefined}
        onRefresh={() => undefined}
        tabs={[{ name: 'The command', body: 'gh pr close 12 --comment "done"' }]}
      />,
    );
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('In acme/web, as @made-up.');
    expect(text).toContain('gh pr close 12 --comment "done"');
    const labels = [...mounted.container.querySelectorAll('[data-right-question-answer]')].map(each =>
      each.getAttribute('data-right-question-answer'),
    );
    expect(labels).toEqual(['Allow once', 'No', 'For 1 hour']);
    expect(mounted.container.querySelector('[data-right-question-reach]')?.textContent).toBe(
      'Every gh pr close in acme/web for one hour.',
    );
    expect(mounted.container.contains(document.activeElement) && document.activeElement?.tagName === 'BUTTON').toBe(
      false,
    );
  });

  it('a press goes out under the version the card showed, and the card is done when it was taken', async () => {
    const sent: unknown[] = [];
    let done = 0;
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={WHOLE.A3 as AskFull}
        give={async (_ask, body) => void sent.push(body)}
        onDone={() => (done += 1)}
        onRefresh={() => undefined}
        tabs={[]}
      />,
    );
    const yes = mounted.container.querySelector<HTMLButtonElement>('[data-right-question-answer="Yes"]');
    await interact(() => yes?.click());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: 'resolve', id: 'A3', askVersion: 4 });
    expect(done).toBe(1);
  });

  it('a taken answer says what was sent in place of the buttons, and a second press goes nowhere', async () => {
    const sent: unknown[] = [];
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={WHOLE.A3 as AskFull}
        give={async (_ask, body) => void sent.push(body)}
        onDone={never}
        onRefresh={never}
        tabs={[]}
      />,
    );
    await interact(() =>
      mounted?.container.querySelector<HTMLButtonElement>('[data-right-question-answer="No"]')?.click(),
    );
    expect(mounted.container.querySelector('[data-right-question-sent]')?.textContent).toBe('Sent: No');
    expect(mounted.container.querySelectorAll('[data-right-question-answer]')).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });

  it('every card the kind lists leaves by itself a few seconds after it was decided', async () => {
    const cards = await rightQuestionKind('made-up', scripted([MERGE, GH, TOOL]).client as never, fleetIn({})).list();
    expect(cards).toHaveLength(3);
    for (const card of cards) expect(card.leaveAfterMs).toBe(3000);
  });

  it('a refusal is said in the daemon’s words, the list is read again, and the card is not done', async () => {
    let done = 0;
    let refreshed = 0;
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={WHOLE.A3 as AskFull}
        give={async () => {
          throw new Error('Only a paired device may say yes to this.');
        }}
        onDone={() => (done += 1)}
        onRefresh={() => (refreshed += 1)}
        tabs={[]}
      />,
    );
    await interact(() =>
      mounted?.container.querySelector<HTMLButtonElement>('[data-right-question-answer="Yes"]')?.click(),
    );
    expect(mounted.container.querySelector('[data-right-question-notice]')?.textContent).toBe(
      'Only a paired device may say yes to this.',
    );
    expect(done).toBe(0);
    expect(refreshed).toBe(1);
  });
});

async function withBoxSizes<T>(scroll: number, run: () => Promise<T>): Promise<T> {
  const restore = boxSizes(scroll);
  try {
    return await run();
  } finally {
    restore();
  }
}

/** Every other row sees a text that fits its box, and that comes free at once. */
let restoreSizes: (() => void) | undefined;
const still = STOOD_STILL.ms;
beforeEach(async () => {
  STOOD_STILL.ms = 0;
  // The page exists only once something was mounted: a file run alone has none before its first row.
  await (await mount(<span />)).unmount();
  restoreSizes = boxSizes(100);
});
afterEach(() => {
  STOOD_STILL.ms = still;
  restoreSizes?.();
});

const never = () => undefined;
const allowing = (container: Element) =>
  [...container.querySelectorAll<HTMLButtonElement>('[data-right-question-answer]')].filter(
    button => button.getAttribute('data-right-question-answer') !== 'No',
  );

describe('what is allowed is shown whole before it can be allowed', () => {
  it('the line beside the buttons is a way to the end: it takes the box there and the keyboard with it, and answers nothing', async () => {
    await withBoxSizes(600, async () => {
      const given: unknown[] = [];
      mounted = await mount(
        <RightQuestionCard
          daemon="made-up"
          ask={WHOLE.A4 as AskFull}
          give={async (_ask, body) => given.push(body)}
          onDone={never}
          onRefresh={never}
          tabs={[long]}
        />,
      );
      const box = mounted.container.querySelector<HTMLElement>('[data-read-to-end]') as HTMLElement;
      const led: unknown[] = [];
      box.scrollIntoView = how => led.push(how);
      box.style.overflowY = 'auto';
      // Where nothing is laid out no line has a place: the box and these words get one, so there is an end to go to.
      const putBack = [rememberOwn(Range.prototype, 'getClientRects'), rememberOwn(box, 'getBoundingClientRect')];
      box.getBoundingClientRect = () => new DOMRect(0, 850, 300, 100);
      Range.prototype.getClientRects = () => [new DOMRect(8, 900, 200, 16)] as unknown as DOMRectList;
      const line = mounted.container.querySelector<HTMLButtonElement>('button[data-right-question-gate]');
      // Its first line was not seen yet: there first.
      box.scrollTop = 300;
      await interact(() => line?.click());
      const first = box.scrollTop;
      box.setAttribute('data-read-began', '');
      await interact(() => line?.click());
      for (const back of putBack) back();
      expect(first).toBe(0);
      // The box has room on the screen, so it is shown whole and not pushed to an edge.
      expect(led.length).toBeGreaterThan(0);
      expect(led).toEqual(led.map(() => ({ block: 'nearest', behavior: 'instant' })));
      expect(document.activeElement).toBe(box);
      // Below the last word stands the box's own padding: it goes to the very end, where the yes may come free, and gives none itself.
      expect(box.scrollTop + box.clientHeight).toBeGreaterThanOrEqual(box.scrollHeight);
      await interact(() => box.dispatchEvent(new Event('scroll')));
      expect(allowing(mounted.container).every(button => !button.disabled)).toBe(true);
      expect(mounted.container.querySelector('[data-right-question-gate]')).toBeNull();
      expect(given).toEqual([]);
    });
  });

  const long = { name: 'Exact command', body: Array.from({ length: 60 }, (_, n) => `gh api line ${n}`).join('\n') };

  it('in the window too the end has to stay in sight; while it only has to stay, nothing says to scroll', async () => {
    STOOD_STILL.ms = still;
    const clock = installManualClock();
    try {
      mounted = await mount(
        <RightQuestionCard
          ask={WHOLE.A4 as AskFull}
          daemon="made-up"
          give={async () => 'sent'}
          onDone={never}
          onRefresh={never}
          tabs={[]}
        />,
      );
      const off = () => allowing(mounted?.container as Element).map(button => button.disabled);
      expect(off()).not.toContain(false);
      expect(mounted.container.querySelector('[data-right-question-gate]')).toBeNull();
      await interact(() => clock.advance(still));
      expect(off()).not.toContain(true);
    } finally {
      clock.restore();
    }
  });

  it('a text longer than its box keeps every button that allows off until its end was in sight; No is never off', async () => {
    await withBoxSizes(600, async () => {
      mounted = await mount(
        <RightQuestionCard
          daemon="made-up"
          ask={WHOLE.A4 as AskFull}
          give={async () => 'sent'}
          onDone={never}
          onRefresh={never}
          tabs={[long]}
        />,
      );
      const box = mounted.container.querySelector<HTMLElement>('[data-read-to-end]') as HTMLElement;
      expect(mounted.container.querySelector('[data-right-question-gate]')?.textContent).toBe('Read to the end first');
      expect(allowing(mounted.container).every(button => button.disabled)).toBe(true);
      expect(mounted.container.querySelector<HTMLButtonElement>('[data-right-question-answer="No"]')?.disabled).toBe(
        false,
      );
      // The tab that holds the command stands inside the box, whole.
      expect(box.textContent).toContain('gh api line 59');
      // Scrolled part of the way: still not seen.
      await interact(() => {
        Object.defineProperty(box, 'scrollTop', { configurable: true, value: 200 });
        box.dispatchEvent(new Event('scroll'));
      });
      expect(allowing(mounted.container).every(button => button.disabled)).toBe(true);
      // To the end: the buttons that allow come alive and the line is gone.
      await interact(() => {
        Object.defineProperty(box, 'scrollTop', { configurable: true, value: 500 });
        box.dispatchEvent(new Event('scroll'));
      });
      expect(allowing(mounted.container).every(button => !button.disabled)).toBe(true);
      expect(mounted.container.querySelector('[data-right-question-gate]')).toBeNull();
    });
  });

  it('a text that was not read leaves no yes to press, says so, and Try again reads the list again', async () => {
    let refreshed = 0;
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={WHOLE.A4 as AskFull}
        give={async () => 'sent'}
        onDone={never}
        onRefresh={() => (refreshed += 1)}
        tabs={[]}
        tabsRead={false}
      />,
    );
    expect(mounted.container.querySelector('[data-right-question-unread]')?.textContent).toContain(
      'The whole text could not be read. Try again.',
    );
    expect(allowing(mounted.container).every(button => button.disabled)).toBe(true);
    expect(mounted.container.querySelector<HTMLButtonElement>('[data-right-question-answer="No"]')?.disabled).toBe(
      false,
    );
    await interact(() => mounted?.container.querySelector<HTMLButtonElement>('[data-right-question-retry]')?.click());
    expect(refreshed).toBe(1);
  });

  it('the list says a failed tab read: the card is a different card from the one with its tabs', async () => {
    const calls = scripted([GH]);
    const failing = {
      call: async (route: string, init?: { params?: Record<string, string> }) => {
        if (route === 'GET /v1/agenda/asks/:ask/:child') throw new Error('no tabs now');
        return calls.client.call(route, init);
      },
    };
    const cards = await rightQuestionKind('made-up', failing as never, fleetIn({})).list();
    expect(cards.map(card => card.version)).toEqual(['2-unread']);
  });
});

describe('a question that cannot be read whole', () => {
  type Init = { params?: Record<string, string> };
  /** A machine where each question's whole read is scripted: a value is the ask, a function throws or returns something strange. */
  const world = (rows: readonly unknown[], wholes: Record<string, () => unknown>) => {
    const seen = { whole: [] as string[], tabs: [] as string[], most: 0, now: 0 };
    const client = {
      call: async (route: string, init?: Init) => {
        const ask = init?.params?.ask ?? '';
        if (route === 'GET /v1/agenda/asks') return page(rows);
        if (route === 'GET /v1/agenda/asks/:ask') {
          seen.whole.push(ask);
          seen.now += 1;
          seen.most = Math.max(seen.most, seen.now);
          await new Promise(done => setTimeout(done, 1));
          seen.now -= 1;
          return (wholes[ask] ?? (() => WHOLE[ask]))();
        }
        if (route === 'GET /v1/agenda/asks/:ask/:child') {
          seen.tabs.push(ask);
          return { ...page([]), rows: [] };
        }
        throw new Error(`unscripted ${route}`);
      },
    };
    return { client, seen };
  };
  const toolRow = (n: number) =>
    row(n, { raiser: 'tools', request: 'own', type: 'permission', title: `build-bot wants tool ${n}` });
  const toolWhole = (n: number, version = 1) => ({
    ...toolRow(n),
    why: `Install tool ${n}.`,
    version,
    raiseKey: `tools.need:p:tool${n}:1`,
  });
  const NINE = toolRow(9);
  const nine = () => toolWhole(9);
  const broken = () => {
    throw new Error('the machine did not answer');
  };

  it('none is allowed unseen: at the foot of the window only No stands until the end of the card was in sight', async () => {
    const cards = await rightQuestionKind('made-up', world([MERGE, GH, TOOL], {}).client as never, fleetIn({})).list();
    const feet: (readonly [string, Awaited<ReturnType<typeof unseenFoot>>])[] = [];
    // One after the other: React draws one test page at a time.
    for (const card of cards) feet.push([card.key, await unseenFoot(card)]);
    expect(feet.map(([key]) => key).sort()).toEqual(['A3', 'A4', 'A8']);
    for (const [key, foot] of feet) expect([key, foot.look, foot.other]).toEqual([key, true, []]);
    expect(feet.map(([, foot]) => foot.atOnce)).toContainEqual(['No']);
  });

  it('one of three never reads: three cards, two whole and one small from its row; a fourth that comes is the fourth card', async () => {
    const rows = [MERGE, GH, TOOL];
    const wholes = { A4: broken };
    const first = await rightQuestionKind('made-up', world(rows, wholes).client as never, fleetIn({})).list();
    expect(first.map(card => card.key).sort()).toEqual(['A3', 'A4', 'A8']);
    const small = first.find(card => card.key === 'A4') as RequestCard;
    expect(small.title).toBe('build-bot wants to run gh pr close');
    // No `anywhere`: outside the window it is the way to its page; nothing that allows stands on it.
    expect(small.anywhere).toBeUndefined();
    expect(
      first
        .filter(card => card.anywhere === true)
        .map(card => card.key)
        .sort(),
    ).toEqual(['A3', 'A8']);
    const four = await rightQuestionKind(
      'made-up',
      world([...rows, NINE], { ...wholes, A9: nine }).client as never,
      fleetIn({}),
    ).list();
    expect(four.map(card => card.key).sort()).toEqual(['A3', 'A4', 'A8', 'A9']);
  });

  it('the only question there is cannot be read: it stands as the small card, never as nothing', async () => {
    const cards = await rightQuestionKind('made-up', world([TOOL], { A8: broken }).client as never, fleetIn({})).list();
    // Its row names no ferret that asked, only the one it is about: that one is whose request it is.
    expect(cards.map(card => [card.key, card.from])).toEqual([['A8', 'f1']]);
  });

  it('a question of a shape this app does not know is the small card too; only "there is no such question" leaves one out', async () => {
    const strange = () => ({ ...(WHOLE.A4 as object), type: 'a-kind-from-the-future' });
    const gone = () => {
      throw new DaemonResponseError(404, 'No such question.');
    };
    const cards = await rightQuestionKind(
      'made-up',
      world([MERGE, GH, TOOL], { A4: strange, A8: gone }).client as never,
      fleetIn({}),
    ).list();
    expect(cards.map(card => card.key).sort()).toEqual(['A3', 'A4']);
    expect(cards.find(card => card.key === 'A4')?.anywhere).toBeUndefined();
  });

  it('the small card says it could not be read, offers nothing that allows, and Try again reads the list again', async () => {
    let refreshed = 0;
    const [card] = await rightQuestionKind(
      'made-up',
      world([TOOL], { A8: broken }).client as never,
      fleetIn({}),
    ).list();
    mounted = await mount(<>{card?.render({ onDone: never, onRefresh: () => (refreshed += 1) })}</>);
    expect(mounted.container.textContent).toContain("Couldn't read this request. Try again.");
    expect(mounted.container.querySelectorAll('[data-right-question-answer]')).toHaveLength(0);
    // The way to its page stands there, so a question that never reads can still be looked at and refused.
    expect(
      mounted.container.querySelector<HTMLAnchorElement>('[data-right-question-page]')?.getAttribute('href'),
    ).toContain('A8');
    await interact(() => mounted?.container.querySelector<HTMLButtonElement>('[data-right-question-retry]')?.click());
    expect(refreshed).toBe(1);
  });

  it('the list read asks for as many rows as the kind lists', async () => {
    const asked: Array<Record<string, string> | undefined> = [];
    const client = {
      call: async (route: string, init?: { query?: Record<string, string> }) => {
        if (route === 'GET /v1/agenda/asks') asked.push(init?.query);
        return page([]);
      },
    };
    await rightQuestionKind('made-up', client as never, fleetIn({})).list();
    expect(asked[0]?.limit).toBe(String(MOST_CARDS));
  });

  it('only the list itself failing throws, so the host keeps what it showed', async () => {
    const down = {
      call: async () => {
        throw new Error('no connection');
      },
    };
    await expect(rightQuestionKind('made-up', down as never, fleetIn({})).list()).rejects.toThrow();
  });

  it('25 questions are 25 cards, a list of more than 100 is cut at 100, and they are read four at a time', async () => {
    const many = (count: number) => {
      const rows = Array.from({ length: count }, (_, n) => toolRow(100 + n));
      const wholes = Object.fromEntries(rows.map((_, n) => [`A${100 + n}`, () => toolWhole(100 + n)]));
      return world(rows, wholes);
    };
    const small = many(25);
    expect(await rightQuestionKind('made-up', small.client as never, fleetIn({})).list()).toHaveLength(25);
    const long = many(105);
    expect(await rightQuestionKind('made-up', long.client as never, fleetIn({})).list()).toHaveLength(100);
    expect(long.seen.most).toBeLessThanOrEqual(4);
  });

  it('a question that did not change is not read for its tabs again; one that changed is read once more', async () => {
    let version = 1;
    const { client, seen } = world([TOOL], { A8: () => ({ ...toolWhole(8), id: 'A8', version }) });
    const kind = rightQuestionKind('made-up', client as never, fleetIn({}));
    await kind.list();
    await kind.list();
    expect(seen.tabs).toEqual(['A8']);
    version = 2;
    await kind.list();
    expect(seen.tabs).toEqual(['A8', 'A8']);
  });
});

describe('how a yes is drawn', () => {
  const card = async (raiseKey: string) => {
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={{ ...(WHOLE.A4 as AskFull), raiseKey }}
        give={async () => 'sent'}
        onDone={never}
        onRefresh={never}
        tabs={[]}
      />,
    );
    return mounted.container;
  };

  it('a command that cannot be taken back is drawn as a danger and its no as calm', async () => {
    const view = await card('gh-ask:final:ab12:1');
    expect(
      view.querySelector('[data-right-question-answer="Allow once"]')?.getAttribute('data-right-question-tone'),
    ).toBe('danger');
    expect(view.querySelector('[data-right-question-answer="No"]')?.getAttribute('data-right-question-tone')).toBe(
      'calm',
    );
    expect(view.querySelector('[data-right-question-strong]')).toBeNull();
  });

  it('only the shortest yes is the strong one: not "For 1 hour", and not the no', async () => {
    const view = await card('gh-ask:ab12:1');
    const strong = [...view.querySelectorAll('[data-right-question-strong]')].map(each =>
      each.getAttribute('data-right-question-answer'),
    );
    expect(strong).toEqual(['Allow once']);
  });
});

describe('a merge in the window', () => {
  const ASK = {
    ...MERGE,
    title: 'Zoe wants to merge octo/demo#7',
    why: MERGE_WHY,
    version: 4,
    raiseKey: MERGE_KEY,
    // As the daemon writes it: about the ferret, and from nobody.
    from: undefined,
    about: { kind: 'ferret', ref: 'ferret-1' },
  } as unknown as AskFull;
  const draw = async (shell: never, over: object = {}, surface?: 'item') => {
    const sent: unknown[] = [];
    let done = 0;
    mounted = await mount(
      <ShellContext.Provider value={shell}>
        <RightQuestionCard
          daemon="made-up"
          ask={{ ...ASK, ...over }}
          surface={surface}
          give={async (_ask, body) => void sent.push(body)}
          onDone={() => (done += 1)}
          onRefresh={never}
          tabs={[]}
        />
      </ShellContext.Provider>,
    );
    const { container } = mounted;
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('[data-right-question-answer]')];
    return {
      container,
      sent,
      done: () => done,
      merge: () => container.querySelector<HTMLButtonElement>('[data-right-question-merge-act]'),
      row: () => [...container.querySelectorAll('[aria-label="Your answers"] button')].map(each => each.textContent),
      labels: () => buttons().map(button => button.getAttribute('data-right-question-answer')),
      yes: () => buttons().find(button => button.getAttribute('data-right-question-answer') === 'Yes'),
    };
  };
  let clock: ReturnType<typeof installManualClock> | undefined;
  afterEach(() => {
    clock?.restore();
    clock = undefined;
  });

  it('stands on the box of Pull requests with No beside it: no Yes, and nothing said twice', async () => {
    const drawn: Drawn[] = [];
    const card = await draw(shellWithCard(drawn));
    await interact(() => drawn.at(-1)?.onStands(true, true, 'ready'));
    expect([drawn.at(-1)?.repo, drawn.at(-1)?.number]).toEqual(['octo/demo', 7]);
    expect(
      card.container
        .querySelector('[data-right-question-merge] [data-probe-merge-card]')
        ?.getAttribute('data-probe-place'),
    ).toBe('ferret-1');
    expect(card.labels()).toEqual(['No']);
    expect(card.container.querySelector('[data-right-question-text]')).toBeNull();
    expect(card.container.querySelector('[data-right-question-gate]')).toBeNull();
  });

  it('while the box offers no merge, Yes stands with what it does then, after half a second and with the words read; it goes out under the version shown', async () => {
    clock = installManualClock();
    const drawn: Drawn[] = [];
    const card = await draw(shellWithCard(drawn));
    await interact(() => drawn.at(-1)?.onStands(false, true, 'checks-running'));
    expect(card.labels()).toEqual(['Yes', 'No']);
    expect(card.container.querySelector('[data-right-question-beside]')?.textContent).toBe(
      'Zoe wants to merge this. Your yes lets only this one merge through. It then merges at once, without waiting for the checks, unless GitHub requires them.',
    );
    expect(card.row()).toEqual(['Merge anyway', 'No']);
    expect(card.container.querySelector('[data-right-question-text]')?.textContent).toContain('Sort the baskets');
    expect(card.yes()?.disabled).toBe(true);
    await interact(() => clock?.advance(YES_SETTLE_MS));
    expect(card.yes()?.disabled).toBe(false);
    await interact(() => card.yes()?.click());
    expect(card.sent).toEqual([expect.objectContaining({ action: 'resolve', id: 'A3', askVersion: 4 })]);
  });

  it('that Yes waits for the words to be read to their end', async () => {
    clock = installManualClock();
    await withBoxSizes(600, async () => {
      const drawn: Drawn[] = [];
      const card = await draw(shellWithCard(drawn));
      await interact(() => drawn.at(-1)?.onStands(false, true, 'checks-running'));
      await interact(() => clock?.advance(YES_SETTLE_MS));
      expect(card.yes()?.disabled).toBe(true);
      expect(card.container.querySelector('[data-right-question-gate]')?.textContent).toBe('Read to the end first');
    });
  });

  describe('on an item, where the answers stand at the bottom', () => {
    const act = (over: object = {}) => ({
      does: 'merge',
      label: 'Merge',
      held: false,
      press: () => undefined,
      ...over,
    });

    it('Merge stands in one row with No and names the pull request, held until the box offers it; one press is the merge, and then it is done', async () => {
      const drawn: Drawn[] = [];
      const card = await draw(shellWithCard(drawn), {}, 'item');
      // From the first moment, so that No never moves.
      expect(card.row()).toEqual(['Merge octo/demo#7', 'No']);
      expect(card.merge()?.disabled).toBe(true);
      let pressed = 0;
      await interact(() => {
        drawn.at(-1)?.onStands(true, true, 'ready');
        drawn.at(-1)?.onAct?.(act({ press: () => (pressed += 1) }));
      });
      expect(card.merge()?.disabled).toBe(false);
      await interact(() => card.merge()?.click());
      expect([pressed, card.done(), card.sent.length]).toEqual([1, 0, 0]);
      await interact(() => drawn.at(-1)?.onAct?.(act({ label: 'Merging…', held: true })));
      expect(card.row()).toEqual(['Merging…', 'No']);
      await interact(() => {
        drawn.at(-1)?.onAct?.(undefined);
        drawn.at(-1)?.onStands(true, true, 'merged');
      });
      expect(card.done()).toBe(1);
    });

    it('a merge made elsewhere is no press here, also after a press here that came to nothing', async () => {
      const drawn: Drawn[] = [];
      const card = await draw(shellWithCard(drawn), {}, 'item');
      await interact(() => drawn.at(-1)?.onAct?.(act()));
      await interact(() => card.merge()?.click());
      await interact(() => drawn.at(-1)?.onAct?.(act({ label: 'Merging…', held: true })));
      await interact(() => drawn.at(-1)?.onAct?.(act({ label: 'Try again' })));
      expect(card.row()).toEqual(['Try again', 'No']);
      await interact(() => drawn.at(-1)?.onStands(true, true, 'merged'));
      expect(card.done()).toBe(0);
    });

    it('the box that goes while its merge is on its way was answered here; without a press, or after one that came to nothing, it was not', async () => {
      const goes = async (after: (drawn: Drawn[], card: Awaited<ReturnType<typeof draw>>) => Promise<void>) => {
        const drawn: Drawn[] = [];
        const card = await draw(shellWithCard(drawn), {}, 'item');
        await interact(() => drawn.at(-1)?.onAct?.(act()));
        await after(drawn, card);
        await mounted?.unmount();
        mounted = undefined;
        return card.done();
      };
      const sent = async (drawn: Drawn[], card: Awaited<ReturnType<typeof draw>>) => {
        await interact(() => card.merge()?.click());
        await interact(() => drawn.at(-1)?.onAct?.(act({ label: 'Merging…', held: true })));
      };
      expect(await goes(sent)).toBe(1);
      expect(await goes(async () => undefined)).toBe(0);
      const refused = async (drawn: Drawn[], card: Awaited<ReturnType<typeof draw>>) => {
        await sent(drawn, card);
        await interact(() => drawn.at(-1)?.onAct?.(act({ label: 'Try again' })));
      };
      expect(await goes(refused)).toBe(0);
      const heard = async (drawn: Drawn[], card: Awaited<ReturnType<typeof draw>>) => {
        await sent(drawn, card);
        await interact(() => drawn.at(-1)?.onStands(true, true, 'merged'));
      };
      expect(await goes(heard)).toBe(1);
    });

    it('when the box cannot offer it, Yes stands where Merge stood; "Show the new version" stays in reach beside it', async () => {
      const drawn: Drawn[] = [];
      const card = await draw(shellWithCard(drawn), {}, 'item');
      await interact(() => {
        drawn.at(-1)?.onAct?.(act({ label: 'Checks running', held: true }));
        drawn.at(-1)?.onStands(false, true, 'checks-running');
      });
      expect(card.row()).toEqual(['Merge anyway', 'No']);
      await interact(() => drawn.at(-1)?.onAct?.(act({ does: 'look', label: 'Show the new version' })));
      expect(card.row()).toEqual(['Show the new version', 'Merge anyway', 'No']);
    });

    it('in the window and in a chat the box draws its own button', async () => {
      const drawn: Drawn[] = [];
      const card = await draw(shellWithCard(drawn));
      expect(card.merge()).toBeNull();
      expect(drawn.at(-1)?.onAct).toBeUndefined();
    });
  });

  it('a box that never says a word leaves Yes and No, as a push and a machine without Pull requests have them', async () => {
    clock = installManualClock();
    const silent = await draw(shellWithCard([]));
    // GitHub never answers: "No" is live from the first moment, and the wait for the box ends by itself.
    expect(silent.labels()).toEqual(['No']);
    const no = () => mounted?.container.querySelector<HTMLButtonElement>('[data-right-question-answer="No"]');
    expect(no()?.disabled).toBe(false);
    await interact(() => clock?.advance(CARD_WAIT_MS));
    expect(silent.labels()).toEqual(['Yes', 'No']);
    expect(no()?.disabled).toBe(false);
    await mounted?.unmount();
    const drawn: Drawn[] = [];
    const push = await draw(shellWithCard(drawn), { why: 'Push to main of octo/demo.\n- Branch: main' });
    expect(push.labels()).toEqual(['Yes', 'No']);
    await mounted?.unmount();
    expect((await draw(shellWithCard(drawn, true))).labels()).toEqual(['Yes', 'No']);
    expect(drawn).toEqual([]);
  });

  it('a merge question reads only until its box spoke or its time is over: a card on an item is never held for good', async () => {
    clock = installManualClock();
    const reads: boolean[] = [];
    const Probe = () => {
      reads.push(
        useMergeQuestion('made-up', { id: 'A1', raiser: 'git-accounts', raiseKey: MERGE_KEY, why: MERGE_WHY }, true)
          .reads,
      );
      return null;
    };
    mounted = await mount(
      <ShellContext.Provider value={shellWithCard([])}>
        <Probe />
      </ShellContext.Provider>,
    );
    expect(reads.at(-1)).toBe(true);
    await interact(() => clock?.advance(CARD_WAIT_MS));
    expect(reads.at(-1)).toBe(false);
  });
});

describe('the plain yes says what it allows', () => {
  const PUSH = 'No pull request: pushes to main of octo/demo.\n- A direct push, with no pull request, in octo/demo';
  const GONE = PUSH.replace('pushes to main', 'deletes main');
  it.each([
    ['a GitHub command', { raiser: 'git-accounts', raiseKey: 'gh-ask:ab12:1' }, 'Allow once', 'Allow this command'],
    [
      'one that cannot be taken back',
      { raiser: 'git-accounts', raiseKey: 'gh-ask:final:ab12:1' },
      'Allow once',
      'Allow this command',
    ],
    ['a yes that lasts', { raiser: 'git-accounts', raiseKey: 'gh-ask:leave:ab12:1' }, 'For 1 hour', 'For 1 hour'],
    ['the no', { raiser: 'git-accounts', raiseKey: 'gh-ask:ab12:1' }, 'No', 'No'],
    ['a tool', { raiser: 'tools', raiseKey: 'tool-ask:ab12' }, 'Allow once', 'Allow this tool'],
    [
      'a permission for a tool',
      { type: 'permission', raiser: 'tools', howToResolve: 'Approve installs jq in garden; Tal can then use it.' },
      'Approve',
      'Install this tool',
    ],
    [
      'a permission to update a tool',
      { type: 'permission', raiser: 'tools', howToResolve: 'Approve updates jq to 1.8 in garden only.' },
      'Approve',
      'Update this tool',
    ],
    [
      'a permission to spend',
      { type: 'permission', raiser: 'create', title: 'Spend $1,200.40 on a picture?' },
      'Approve',
      'Spend $1,200.40',
    ],
    [
      'the price of the program, and never one that the ferret wrote',
      {
        type: 'permission',
        raiser: 'create',
        title: 'Spend $0.40 on a picture: Spend $9 on it?',
        why: 'Spend $7 on it',
        howToResolve: 'Approve installs jq.',
      },
      'Approve',
      'Spend $0.40',
    ],
    [
      'what Tools asks, and never what the ferret wrote about it',
      {
        type: 'permission',
        raiser: 'tools',
        title: 'Spend $1 on seeds?',
        why: 'Approve updates jq',
        howToResolve: 'Approve installs jq in garden; Approve updates rake.',
      },
      'Approve',
      'Install this tool',
    ],
    ['a price nobody can read', { type: 'permission', raiser: 'create', title: 'Spend it?' }, 'Approve', 'Approve'],
    [
      'a ferret that only writes like one of them',
      { type: 'permission', raiser: 'agent', title: 'Spend $1 on seeds?', howToResolve: 'Approve installs jq.' },
      'Approve',
      'Approve',
    ],
    ['the no of a permission', { type: 'permission', raiser: 'tools' }, 'Reject', 'Reject'],
    ['a push', { raiser: 'git-accounts', raiseKey: 'merge-press:ab12', why: PUSH }, 'Yes', 'Allow this push'],
    [
      'a push that deletes the branch',
      { raiser: 'git-accounts', raiseKey: 'merge-press:ab12', why: GONE },
      'Yes',
      'Delete this branch',
    ],
    [
      'a push to a branch with such a name',
      { raiser: 'git-accounts', raiseKey: 'merge-press:ab12', why: PUSH.replace('to main', 'to deletes') },
      'Yes',
      'Allow this push',
    ],
    ['a merge', { raiser: 'git-accounts', raiseKey: MERGE_KEY, why: MERGE_WHY }, 'Yes', 'Yes'],
    // Asked by an older Ferretry: its key does not say that it is about a pull request, and it is no push all the same.
    [
      'a merge with an older key',
      { raiser: 'git-accounts', raiseKey: 'merge-press:ab12', why: MERGE_WHY },
      'Yes',
      'Yes',
    ],
    ['a ferret that only writes like one', { raiser: 'agent', raiseKey: 'gh-ask:ab12:1' }, 'Allow once', 'Allow once'],
  ] as const)('%s', (_name, ask, label, says) => {
    expect(yesSays({ why: '', ...ask }, label)).toBe(says);
  });

  it('on the button alone: what is sent, and what finds the button, stays the option of the question', async () => {
    const sent: unknown[] = [];
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={{ ...(WHOLE.A4 as AskFull), raiseKey: 'gh-ask:ab12:1' }}
        give={async (_ask, body) => void sent.push(body)}
        onDone={never}
        onRefresh={never}
        tabs={[]}
      />,
    );
    const button = mounted.container.querySelector<HTMLButtonElement>('[data-right-question-answer="Allow once"]');
    expect(button?.textContent).toBe('Allow this command');
    await interact(() => button?.click());
    expect(sent).toEqual([expect.objectContaining({ response: { kind: 'multiple-choice', choice: 'Allow once' } })]);
    expect(mounted.container.querySelector('[data-right-question-sent]')?.textContent).toBe('Sent: Allow this command');
  });
});

describe('the words are drawn as words', () => {
  it('Markdown in the question is drawn, not shown as stars and back-ticks; the command stays plain letters in the same box', async () => {
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={{ ...(WHOLE.A4 as AskFull), why: '**The command is long.**\n\n- On `acme/web`' }}
        give={async () => 'sent'}
        onDone={never}
        onRefresh={never}
        tabs={[{ name: 'The command', body: 'gh pr close 12 --comment "**done**"' }]}
      />,
    );
    const box = mounted.container.querySelector('[data-read-to-end]') as HTMLElement;
    expect(box.textContent).toContain('The command is long.');
    expect(box.textContent).not.toContain('**The command');
    expect(box.textContent).not.toContain('`acme/web`');
    expect(box.querySelector('strong')?.textContent).toBe('The command is long.');
    expect(box.querySelector('[data-right-question-tab="The command"] pre')?.textContent).toBe(
      'gh pr close 12 --comment "**done**"',
    );
  });
});

describe('a device whose access is limited', () => {
  /** The cards of a machine where this device has the right to answer, or not. */
  const listed = async (authority: object): Promise<readonly RequestCard[]> => {
    let kinds: readonly RequestKind[] = [];
    const Seen = () => {
      kinds = useRequestKinds('made-up');
      return null;
    };
    const Host = rightQuestionHost({});
    const asked: string[] = [];
    const place = {
      authorityOf: (route: string) => {
        asked.push(route);
        return authority;
      },
    };
    mounted = await mount(
      <WithViewPlace place={place as never}>
        <Host client={scripted([MERGE, GH]).client as never} daemon="made-up" />
        <Seen />
      </WithViewPlace>,
    );
    // The right that counts is the one of the route a press goes to.
    expect(new Set(asked)).toEqual(new Set(['POST /v1/ferrets/:ferretId/agenda']));
    const cards = (await kinds[0]?.list()) ?? [];
    await mounted.unmount();
    return cards;
  };

  it('reads the whole question and gets no button at all, one line in their place, and the window never opens for it', async () => {
    const cards = await listed({ kind: 'refused', refusal: 'not-granted' });
    expect(cards.map(card => [card.ask, card.notHere])).toEqual([
      ['A3', true],
      ['A4', true],
    ]);
    const command = cards.find(card => card.ask === 'A4');
    mounted = await mount(<>{command?.render({ onDone: never, onRefresh: never })}</>);
    const said = mounted.container.textContent ?? '';
    expect(said).toContain('In acme/web, as @made-up.');
    expect(said).toContain(NOT_HERE_WORDS);
    expect(mounted.container.querySelector('button')).toBeNull();
    // What the others can choose stands there as words, with the names of their buttons.
    const names = [...mounted.container.querySelectorAll('[data-offered-names] li')].map(each => each.textContent);
    expect(names).toHaveLength(3);
    expect(names).toContain('No');
    expect(names).not.toContain('Allow once');
    await mounted.unmount();
    // A merge: no box of Pull requests with a Merge of its own either, and its words stand.
    mounted = await mount(<>{cards.find(card => card.ask === 'A3')?.render({ onDone: never, onRefresh: never })}</>);
    expect(mounted.container.textContent).toContain('Merge pull request 12 into main.');
    expect(mounted.container.querySelector('button, [data-right-question-merge]')).toBeNull();
  });

  it('any other device has its buttons, one that is locked too: the unlock comes with the press', async () => {
    for (const authority of [{ kind: 'open' }, { kind: 'locked' }]) {
      const cards = await listed(authority);
      expect(cards.map(card => card.notHere)).toEqual([undefined, undefined]);
      mounted = await mount(<>{cards.find(card => card.ask === 'A4')?.render({ onDone: never, onRefresh: never })}</>);
      expect(mounted.container.querySelectorAll('[data-right-question-answer]')).toHaveLength(3);
      expect(mounted.container.textContent).not.toContain(NOT_HERE_WORDS);
      expect(mounted.container.querySelector('[data-offered-names]')).toBeNull();
      await mounted.unmount();
    }
  });
});

describe('a tab that carries its own fence', () => {
  it('shows the command without the three back-ticks above and below it; any other text stays as written', async () => {
    expect(unfenced('```sh\ngh pr close 12\n```')).toBe('gh pr close 12');
    expect(unfenced('```\na\nb\n```')).toBe('a\nb');
    expect(unfenced('gh pr close 12')).toBe('gh pr close 12');
    // Words behind the three back-ticks on that line are part of what is shown: nothing goes.
    expect(unfenced('```sh rm -rf x\ngh pr close 12\n```')).toBe('```sh rm -rf x\ngh pr close 12\n```');
    expect(unfenced('```ts extra\na\n```')).toBe('```ts extra\na\n```');
    // Only the outer pair goes: a fence inside the command is part of what is run.
    expect(unfenced('```\necho "```"\n```')).toBe('echo "```"');
    expect(unfenced('```sh\nno closing line')).toBe('```sh\nno closing line');
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={WHOLE.A4 as AskFull}
        give={async () => 'sent'}
        onDone={never}
        onRefresh={never}
        tabs={[{ name: 'The command', body: '```sh\ngh pr close 12\n```' }]}
      />,
    );
    expect(mounted.container.querySelector('[data-right-question-tab="The command"] pre')?.textContent).toBe(
      'gh pr close 12',
    );
  });
});

describe('words that are not the daemon’s', () => {
  it('a title that is a link is looked at: the address a name hides is shown, and the yes is on only when the whole stands there', async () => {
    mounted = await mount(
      <RightQuestionCard
        daemon="made-up"
        ask={{ ...(WHOLE.A4 as AskFull), why: 'build-bot wants to merge [Fix the login](https://somewhere.example/x)' }}
        give={async () => 'sent'}
        onDone={never}
        onRefresh={never}
        tabs={[]}
      />,
    );
    const box = mounted.container.querySelector('[data-read-to-end]') as HTMLElement;
    // Whatever the page drew, every sign of the words stands in the box: the name and where it goes.
    expect(box.textContent).toContain('Fix the login');
    expect(box.querySelector('[data-shown-whole]')).not.toBeNull();
    expect(
      box.textContent?.includes('https://somewhere.example/x') ||
        box.querySelector('a[href="https://somewhere.example/x"]') !== null,
    ).toBe(true);
  });
});
