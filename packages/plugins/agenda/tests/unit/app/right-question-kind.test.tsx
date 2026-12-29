/**
 * THE KIND THAT DRAWS A QUESTION WHOSE YES IS A RIGHT (179): which open Requests it lists (by raiser and key, never by a word), what a card
 * shows (the whole text, every tab, each button with what it reaches), and how a press goes out (the question's own version, a refusal said
 * in the daemon's words and the list read again, never a yes in focus).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RequestCard } from '@ferretry/app';
import { interact, mount, type Mounted } from '@ferretry/app/testing';
import {
  MOST_CARDS,
  RightQuestionCard,
  rightQuestionKind,
  unfenced,
} from '../../../app/features/requests/right-question-kind.tsx';
import { DaemonResponseError } from '../../../app/lib/agenda-call.ts';
import { fleetIn } from '../../../app/lib/agenda-fleet.ts';
import type { AskFull } from '../../../contract/index.ts';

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

  it('a refusal is said in the daemon’s words, the list is read again, and the card is not done', async () => {
    let done = 0;
    let refreshed = 0;
    mounted = await mount(
      <RightQuestionCard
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

/**
 * Gives the text box of the card a size (the page has no layout of its own here): a box of `scroll` pixels in 100 shows a text longer than
 * itself, and one of 100 in 100 fits, so its end is in sight at once. Returns what puts the old sizes back.
 */
function boxSizes(scroll: number): () => void {
  const proto = HTMLElement.prototype;
  const had = ['scrollHeight', 'clientHeight'].map(name => Object.getOwnPropertyDescriptor(proto, name));
  const size = (own: number) =>
    function (this: HTMLElement) {
      return this.hasAttribute('data-read-to-end') ? own : 0;
    };
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get: size(scroll) });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: size(100) });
  return () => {
    ['scrollHeight', 'clientHeight'].forEach((name, index) => {
      const old = had[index];
      if (old === undefined) Reflect.deleteProperty(proto, name);
      else Object.defineProperty(proto, name, old);
    });
  };
}

async function withBoxSizes<T>(scroll: number, run: () => Promise<T>): Promise<T> {
  const restore = boxSizes(scroll);
  try {
    return await run();
  } finally {
    restore();
  }
}

/** Every other row sees a text that fits its box. */
let restoreSizes: (() => void) | undefined;
beforeEach(async () => {
  // The page exists only once something was mounted: a file run alone has none before its first row.
  await (await mount(<span />)).unmount();
  restoreSizes = boxSizes(100);
});
afterEach(() => {
  restoreSizes?.();
});

const never = () => undefined;
const allowing = (container: Element) =>
  [...container.querySelectorAll<HTMLButtonElement>('[data-right-question-answer]')].filter(
    button => button.getAttribute('data-right-question-answer') !== 'No',
  );

describe('what is allowed is shown whole before it can be allowed', () => {
  const long = { name: 'Exact command', body: Array.from({ length: 60 }, (_, n) => `gh api line ${n}`).join('\n') };

  it('a text longer than its box keeps every button that allows off until its end was in sight; No is never off', async () => {
    await withBoxSizes(600, async () => {
      mounted = await mount(
        <RightQuestionCard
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
    expect(cards.map(card => card.key)).toEqual(['A8']);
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

describe('the words are drawn as words', () => {
  it('Markdown in the question is drawn, not shown as stars and back-ticks; the command stays plain letters in the same box', async () => {
    mounted = await mount(
      <RightQuestionCard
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
