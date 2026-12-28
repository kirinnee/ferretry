/**
 * THE FOLDED PART UNDER AN ITEM (`item-below.tsx`, `item-history.tsx`): Tasks, Links and History, closed at first, each with its number, History read only
 * when it is opened and never drawing a word of a code. Made-up words only.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { ItemBelow } from '../../../app/features/agenda/item/item-below.tsx';
import { ItemTalkSchema } from '@ferretry/core-asks/contract/v2';
import { mountShell, Shell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = '2026-12-26T20:00:00.000Z';
const CHOICE = {
  type: 'choice',
  options: [
    { id: 'merge', label: 'Merge it' },
    { id: 'wait', label: 'Not now' },
  ],
  recommended: 'merge',
  why: 'Green.',
};
const answered = (choice: string, text?: string) => ({
  action: CHOICE,
  after: 'x',
  reply: { at: AT, by: 'host', answer: { effect: 'choose', choice, ...(text === undefined ? {} : { text }) } },
});
const OPEN = { action: CHOICE, after: 'x' };
const item = (rounds: readonly unknown[], links: object = {}, over: object = {}) =>
  ({ id: 'A9', action: CHOICE, agenda: { rounds, links: { tasks: [], ...links } }, ...over }) as never;

/** A runtime that answers the talk route with `body`, and counts every call. */
const runtimeOf = (body: unknown | (() => unknown)) => {
  const calls: string[] = [];
  const runtime = {
    client: {
      call: async (route: string) => {
        calls.push(route);
        const answer = await (typeof body === 'function' ? (body as () => unknown)() : body);
        if (answer instanceof Error) throw answer;
        // The route always says whether still older answers are gone for good: a body that leaves it out is `older: false`.
        return typeof answer === 'object' && answer !== null && 'entries' in answer
          ? { older: false, ...answer }
          : answer;
      },
    },
  } as never;
  return { runtime, calls };
};
const wait = () => new Promise(resolve => setTimeout(resolve, 0));
const toggles = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>('[data-item-below-toggle]')];
const draw = async (round: unknown, runtime: unknown) =>
  (mounted = await mountShell(
    <ItemBelow
      daemon="fy_d"
      names={new Map([['f1', { callsign: 'Pia' }]])}
      round={round as never}
      runtime={runtime as never}
    />,
  ));

describe('The folded part under an item', () => {
  it('stands closed, in the order Tasks, Links, History, each with its number', async () => {
    const { runtime, calls } = runtimeOf({ entries: [], left: 0 });
    const round = item([answered('wait'), answered('merge'), OPEN], {
      tasks: ['F1', 'F2', 'F3'],
      artifacts: [{ title: 'Shop spec', ref: 'F1/spec', kind: 'spec' }],
    });
    await draw(round, runtime);
    const lines = toggles(mounted?.container as HTMLElement);
    expect(lines.map(line => line.textContent)).toEqual(['Tasks3', 'Links1', 'History2']);
    expect(lines.every(line => line.getAttribute('aria-expanded') === 'false')).toBe(true);
    // History is read only when it is opened: a closed line asked nothing.
    expect(calls).toEqual([]);
  });

  it('draws nothing at all, and no gap, when all three are empty', async () => {
    const { runtime } = runtimeOf({ entries: [], left: 0 });
    await draw(item([OPEN]), runtime);
    expect(mounted?.container.querySelector('[data-item-below]')).toBeNull();
  });

  it('does not draw an empty line: only Links here', async () => {
    const { runtime } = runtimeOf({ entries: [], left: 0 });
    await draw(item([OPEN], { artifacts: [{ title: 'A note', ref: 'F1/design', kind: 'design' }] }), runtime);
    expect(toggles(mounted?.container as HTMLElement).map(line => line.textContent)).toEqual(['Links1']);
  });

  it('takes the number of History from the item\u2019s own read when it carries one', async () => {
    const { runtime } = runtimeOf({ entries: [], left: 0 });
    await draw(item([OPEN], {}, { talk: 7 }), runtime);
    expect(toggles(mounted?.container as HTMLElement).map(line => line.textContent)).toEqual(['History7']);
  });

  it('opens Tasks in place with each task by its number when no Board draws it, and answers nothing', async () => {
    const { runtime } = runtimeOf({ entries: [], left: 0 });
    await draw(item([OPEN], { tasks: ['F1', 'F2'] }), runtime);
    const root = mounted?.container as HTMLElement;
    expect(root.querySelector('[data-item-below-task]')).toBeNull();
    toggles(root)[0]?.click();
    await wait();
    expect([...root.querySelectorAll('[data-item-below-task]')].map(each => each.textContent)).toEqual(['&F1', '&F2']);
    // No button that answers anything stands in the folded part: the only buttons are the folded lines themselves.
    expect(root.querySelectorAll('button')).toHaveLength(1);
    expect(toggles(root)[0]?.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('History', () => {
  const round = () => item([answered('wait', 'later please'), answered('merge'), OPEN]);

  it('reads the talk once it is opened and draws both sides in order, two answers after one reply included', async () => {
    const { runtime, calls } = runtimeOf({
      entries: [
        { kind: 'answer', round: 0, at: AT, by: 'f1', words: 'First, I looked.' },
        { kind: 'reply', round: 1 },
        { kind: 'answer', round: 1, at: AT, by: 'f1', words: 'Then one thing.' },
        { kind: 'answer', round: 1, at: AT, by: 'f1', words: 'And a second thing.' },
        { kind: 'reply', round: 2 },
        { kind: 'not-kept', round: 2, by: 'f1' },
        { kind: 'something-new', round: 2 },
      ],
      left: 0,
    });
    await draw(round(), runtime);
    const root = mounted?.container as HTMLElement;
    toggles(root)[0]?.click();
    await wait();
    await wait();
    expect(calls).toEqual(['GET /v1/agendas/:id/talk']);
    const entries = [...root.querySelectorAll('[data-item-talk-entry]')].map(each => [
      each.getAttribute('data-item-talk-entry'),
      each.textContent,
    ]);
    expect(entries.map(each => each[0])).toEqual(['answer', 'reply', 'answer', 'answer', 'reply', 'not-kept']);
    expect(entries[0]?.[1]).toContain('Pia');
    expect(entries[0]?.[1]).toContain('First, I looked.');
    expect(entries[1]?.[1]).toContain('Not now');
    expect(entries[1]?.[1]).toContain('later please');
    expect(entries[3]?.[1]).toContain('And a second thing.');
    expect(entries[5]?.[1]).toBe('Pia’s answer was not kept.');
    expect(root.querySelectorAll('[data-item-talk-chat]')).toHaveLength(0);
  });

  it('says how many older messages were cut', async () => {
    const { runtime } = runtimeOf({ entries: [{ kind: 'reply', round: 1 }], left: 5 });
    await draw(round(), runtime);
    toggles(mounted?.container as HTMLElement)[0]?.click();
    await wait();
    await wait();
    expect(mounted?.container.querySelector('[data-item-talk-left]')?.textContent).toBe(
      '5 older messages are not shown.',
    );
  });

  it('says when the read failed and reads again on Try again', async () => {
    let fail = true;
    const { runtime, calls } = runtimeOf(() =>
      fail ? new Error('no') : { entries: [{ kind: 'reply', round: 1 }], left: 0 },
    );
    await draw(round(), runtime);
    const root = mounted?.container as HTMLElement;
    toggles(root)[0]?.click();
    await wait();
    await wait();
    expect(root.querySelector('[data-item-talk-failed]')?.textContent).toContain('couldn’t be read');
    fail = false;
    (root.querySelector('.fy-item-talk__again') as HTMLButtonElement).click();
    await wait();
    await wait();
    expect(root.querySelector('[data-item-talk-failed]')).toBeNull();
    expect(root.querySelectorAll('[data-item-talk-entry="reply"]')).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it('does not draw a reply he put away as an answer', async () => {
    const away = { action: CHOICE, after: 'x', reply: { at: AT, by: 'host', answer: { effect: 'dismiss' } } };
    const { runtime } = runtimeOf({ entries: [{ kind: 'reply', round: 1 }], left: 0 });
    await draw(item([away, answered('merge'), OPEN], {}, { talk: 1 }), runtime);
    toggles(mounted?.container as HTMLElement)[0]?.click();
    await wait();
    await wait();
    expect(mounted?.container.querySelector('[data-item-talk-entry]')).toBeNull();
  });

  it('never draws a word of a code: it says You answered', async () => {
    const { runtime } = runtimeOf({ entries: [{ kind: 'reply', round: 1 }], left: 0 });
    // The code was asked in the round the item is on, and that round is the one answered: held.
    const secret = item([answered('wait', 'hunter2-482913')], {}, { request: { cause: 'code' }, closedAs: 'answered' });
    await draw(secret, runtime);
    toggles(mounted?.container as HTMLElement)[0]?.click();
    await wait();
    await wait();
    const root = mounted?.container as HTMLElement;
    expect(root.querySelector('[data-held]')?.textContent).toContain('You answered');
    expect(root.textContent).not.toContain('hunter2');
    expect(root.textContent).not.toContain('482913');
  });

  it('offers Show in the chat only where the page gave a way, and never as a way to answer', async () => {
    const { runtime } = runtimeOf({
      entries: [
        { kind: 'answer', round: 0, at: AT, by: 'f1', words: 'Hello.' },
        { kind: 'not-kept', round: 1, by: 'f1' },
      ],
      left: 0,
    });
    const shown: unknown[] = [];
    mounted = await mountShell(
      <ItemBelow
        daemon="fy_d"
        names={new Map()}
        onShowInChat={entry => void shown.push(entry)}
        round={round()}
        runtime={runtime}
      />,
    );
    const root = mounted.container;
    toggles(root)[0]?.click();
    await wait();
    await wait();
    const chat = root.querySelectorAll<HTMLButtonElement>('[data-item-talk-chat]');
    expect(chat).toHaveLength(1);
    chat[0]?.click();
    expect(shown).toEqual([{ kind: 'answer', round: 0, at: AT, by: 'f1', words: 'Hello.' }]);
  });
});

describe('History, what a reader found', () => {
  const open = async (round: unknown, runtime: unknown) => {
    await draw(round, runtime);
    toggles(mounted?.container as HTMLElement)[0]?.click();
    await wait();
    await wait();
    return mounted?.container as HTMLElement;
  };

  it('asks "held" of the round: a code asked in round 2 does not hold round 1, and the route can say a round is held', async () => {
    const now = item(
      [answered('wait', 'plain words'), answered('merge', 'code-7391'), OPEN],
      {},
      { request: { cause: 'code' } },
    );
    const { runtime } = runtimeOf({
      entries: [
        { kind: 'reply', round: 1 },
        { kind: 'reply', round: 2, held: true },
      ],
      left: 0,
    });
    const root = await open(now, runtime);
    const cards = [...root.querySelectorAll('[data-item-talk-entry="reply"]')].map(each => each.textContent);
    expect(cards[0]).toContain('plain words');
    expect(cards[1]).toContain('You answered');
    expect(root.textContent).not.toContain('code-7391');
  });

  it('says a reply whose round is not among the item\u2019s rounds was not kept, and a ferret\u2019s answer by name', async () => {
    const { runtime } = runtimeOf({
      entries: [
        { kind: 'reply', round: 9 },
        { kind: 'not-kept', round: 1, by: 'f1' },
      ],
      left: 0,
    });
    const root = await open(item([answered('wait'), OPEN], {}, { talk: 3 }), runtime);
    expect([...root.querySelectorAll('[data-item-talk-not-kept]')].map(each => each.textContent)).toEqual([
      'Your answer was not kept.',
      'Pia\u2019s answer was not kept.',
    ]);
  });

  it('names a ferret that is gone "The ferret", never its raw id', async () => {
    const { runtime } = runtimeOf({
      entries: [
        { kind: 'answer', round: 0, at: AT, by: 'my6abc-0001', words: 'Gone now.' },
        { kind: 'not-kept', round: 1, by: 'my6abc-0001' },
      ],
      left: 0,
    });
    const root = await open(item([answered('wait'), OPEN], {}, { talk: 2 }), runtime);
    expect(root.textContent).toContain('The ferret');
    expect(root.textContent).toContain('The ferret’s answer was not kept.');
    expect(root.textContent).not.toContain('my6abc');
  });

  it('reads again when the item moves and keeps what stands meanwhile, with no reading line', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const talkOf = (words: string) => ({ entries: [{ kind: 'answer', round: 0, at: AT, by: 'f1', words }], left: 0 });
    let reads = 0;
    const { runtime, calls } = runtimeOf(() => (++reads === 1 ? talkOf('First.') : gate.then(() => talkOf('Second.'))));
    const names = new Map([['f1', { callsign: 'Pia' }]]);
    const view = (etag: string) => (
      <ItemBelow
        daemon="fy_d"
        names={names}
        round={item([answered('wait'), OPEN], {}, { etag }) as never}
        runtime={runtime as never}
      />
    );
    mounted = await mountShell(view('e1'));
    const root = mounted.container;
    toggles(root)[0]?.click();
    await wait();
    await wait();
    expect(root.textContent).toContain('First.');
    await mounted.render(<Shell>{view('e2')}</Shell>);
    expect(root.querySelector('[data-item-talk-reading]')).toBeNull();
    expect(root.textContent).toContain('First.');
    release();
    for (let turn = 0; turn < 50 && !root.textContent?.includes('Second.'); turn += 1) await wait();
    expect(calls).toHaveLength(2);
    expect(root.textContent).toContain('Second.');
  });
});

describe('History, when still older answers are gone', () => {
  it('says so once, and is not "nothing was said" when that is all there is', async () => {
    const { runtime } = runtimeOf({ entries: [], left: 0, older: true });
    await draw(item([answered('wait'), OPEN], {}, { talk: 1 }), runtime);
    const root = mounted?.container as HTMLElement;
    toggles(root)[0]?.click();
    await wait();
    await wait();
    expect(root.querySelector('[data-item-talk-older]')?.textContent).toBe('Still older messages are no longer kept.');
    expect(root.querySelector('[data-item-talk-empty]')).toBeNull();
  });
});

describe('the talk route\u2019s answer', () => {
  it('leaves out a kind it does not know and an entry that is not whole, and is no talk at all without its numbers', () => {
    expect(ItemTalkSchema.safeParse({ entries: 'x', left: 0, older: false }).success).toBe(false);
    expect(ItemTalkSchema.safeParse({ entries: [] }).success).toBe(false);
    const read = ItemTalkSchema.parse({
      entries: [
        { kind: 'reply', round: 0 },
        { kind: 'answer', round: 1 },
        { kind: 'reply', round: 2 },
        null,
        4,
        { kind: 'new-one', round: 1 },
      ],
      left: 0,
      older: false,
    });
    expect(read.entries).toEqual([{ kind: 'reply', round: 2 }]);
  });
});
