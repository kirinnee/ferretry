/**
 * COMMENTS ON A DESIGN'S PAGE (`views/detail/use-comment-layer.tsx`): a comment is on the marked words, else on the whole page; it waits until all
 * are sent with one press; an answer is written back to or settled by the owner; refused words stay in their box; words that are gone are said to
 * be gone; and a machine that keeps no comments shows nothing about them. Every name is invented.
 */
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, RouterProvider, WithViewPlace } from '@ferretry/app/testing';
import type { DesignComment, DesignView } from '../../../contract/index.ts';
import { BOARD_UNSURE_MESSAGE } from '../../../contract/unsure.ts';
import type { CommentAct } from '../../../app/lib/board-client.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { commentWords, unsentOf } from '../../../app/lib/doc-comments.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { DesignDocument } from '../../../app/views/design-document.tsx';
import { boardTask, fakeEnvironment, fakePort, flush } from './board-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  window.getSelection()?.removeAllRanges();
});

const AT = '2026-08-01T09:00:00.000Z';
const SHA = 'a'.repeat(64);
const TEXT = '## When\n\nEach bed is watered **once** a day.\n\nIt is quiet then.';
const DESIGN: DesignView = {
  task: 'F1',
  version: 2,
  state: 'waits',
  at: AT,
  pages: [{ id: 'when', title: 'When it waters', sha: SHA, bytes: TEXT.length }],
  pictures: [],
  newest: 2,
  inForce: null,
  approver: 'owner',
  canApprove: true,
  reasons: [],
  reads: [],
};
const comment = (number: number, over: Partial<DesignComment> = {}): DesignComment => ({
  number,
  page: 'when',
  sha: SHA,
  version: 1,
  says: [{ by: 'owner', words: `words ${number}`, at: AT, sent: true }],
  state: 'open',
  ...over,
});

const RAIN = 'Rain is **asked** for first.';
const TWO: DesignView = {
  ...DESIGN,
  pages: [...DESIGN.pages, { id: 'rain', title: 'Rain', sha: 'b'.repeat(64), bytes: RAIN.length }],
};

/** A machine that keeps comments as the contract says. */
const world = (start: readonly DesignComment[] | null, design = DESIGN) => {
  const own = {
    comments: start,
    acts: [] as CommentAct[],
    refuse: false as boolean | 'unsure',
    next: undefined as string | undefined,
  };
  const swap = (number: number, change: (one: DesignComment) => DesignComment | null): void => {
    own.comments = (own.comments ?? []).flatMap(one => (one.number === number ? (change(one) ?? []) : one));
  };
  const store = new DaemonBoardStore(
    fakePort({
      designOf: async () => design,
      designPart: async (_daemon, _id, sha) => ({ kind: 'page', text: sha === SHA ? TEXT : RAIN }),
      designComments: async () => own.comments,
      commentDesign: async (_daemon, _id, act) => {
        own.acts.push(act);
        if (own.refuse === 'unsure')
          return { ok: false, error: { status: 503, message: BOARD_UNSURE_MESSAGE, boardCode: null } };
        if (own.refuse) return { ok: false, error: { status: 503, message: 'the store is full', boardCode: null } };
        if (act.kind === 'say') {
          const { words, ...place } = act.comment;
          const says = [{ by: 'owner' as const, words, at: AT, sent: false }];
          own.comments = [...(own.comments ?? []), { ...place, number: 7, version: 2, says, state: 'draft' }];
        } else if (act.kind === 'send') {
          const says = (one: DesignComment) => one.says.map(say => ({ ...say, sent: true }));
          own.comments = (own.comments ?? []).map(one => ({ ...one, says: says(one), state: 'open' }));
          return { ok: true, value: { kind: 'sent', sent: 1, ...(own.next === undefined ? {} : { next: own.next }) } };
        } else if (act.kind === 'settle') swap(act.number, one => ({ ...one, state: 'settled' }));
        else {
          // Only what this window shows may be changed: anything else is refused, with the comment as it is.
          const one = own.comments?.find(each => each.number === act.number) ?? null;
          const waits = one === null ? null : unsentOf(one);
          if (JSON.stringify(waits) !== JSON.stringify(act.unsent))
            return { ok: true, value: { kind: 'comment', comment: one, refused: 'Other words wait there now.' } };
          if (act.kind === 'drop') swap(act.number, () => null);
          else
            swap(act.number, each => ({
              ...each,
              state: 'open',
              says: [...each.says.filter(say => say.sent), { by: 'owner', words: act.words, at: AT, sent: false }],
            }));
        }
        return { ok: true, value: { kind: 'comment', comment: null } };
      },
    }),
    fakeEnvironment(),
  );
  return Object.assign(own, { store });
};

const settle = async (): Promise<void> =>
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await flush();
  });
const show = async (w: ReturnType<typeof world>): Promise<void> => {
  view = await mount(
    <WithViewPlace place={{ daemon: 'daemon/laptop', machine: 'Durian' } as never}>
      <RouterProvider>
        <DesignDocument machine={THIS_MACHINE} none={null} store={w.store} task={boardTask('F1')} />
      </RouterProvider>
    </WithViewPlace>,
  );
  await settle();
};
const find = (selector: string): HTMLElement => must(document.querySelector<HTMLElement>(selector), selector);
const all = (selector: string): readonly string[] =>
  [...document.querySelectorAll(selector)].map(each => each.textContent ?? '');
const button = (words: string, within: ParentNode = document): HTMLButtonElement | undefined =>
  [...within.querySelectorAll('button')].find(each => each.textContent?.trim() === words);
const press = async (target: HTMLElement): Promise<void> => {
  await interact(() => {
    target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    target.click();
  });
  await settle();
};
const write = async (words: string): Promise<void> => {
  const box = find('.fy-doc-comment__box textarea');
  // React listens to the browser's own setter, not to an assignment it made itself.
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  await interact(() => {
    set?.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const thread = (number: number): HTMLElement => find(`.fy-doc-comments [data-comment="${number}"]`);

describe('comments on a design', () => {
  it('are nothing at all on a machine that keeps none', async () => {
    await show(world(null));
    expect(find('.fy-work-doc').textContent).toContain('watered once a day');
    expect(document.querySelector('[data-comment-add], [data-comments-send], .fy-doc-comments')).toBeNull();
  });

  it('are on the whole page without marked words, wait, and go together with one press', async () => {
    const w = world([]);
    await show(w);
    await press(find('[data-comment-add]'));
    expect(find('.fy-doc-comment').textContent).toContain('About the whole page “When it waters”.');
    await write('  Say what happens in winter. ');
    await press(must(button('Keep'), 'Keep'));
    expect(w.acts).toEqual([
      { kind: 'say', comment: { page: 'when', sha: SHA, words: 'Say what happens in winter.' } },
    ]);
    expect(document.querySelector('.fy-doc-comment__box')).toBeNull();
    expect(all('[data-comment-state]')).toEqual(['Not sent yet']);
    await press(must(button('Send 1 comment'), 'send'));
    expect(w.acts.at(-1)).toEqual({ kind: 'send' });
    expect(all('[data-comment-state]')).toEqual(['Sent']);
    expect(document.querySelector('[data-comments-send]')).toBeNull();
  });

  it('are on the words that were marked when the press began, under their heading', async () => {
    const w = world([]);
    await show(w);
    const range = document.createRange();
    range.selectNodeContents(must(find('.fy-work-doc__text').querySelector('strong'), 'the bold word'));
    window.getSelection()?.addRange(range);
    await press(find('[data-comment-add]'));
    expect(find('.fy-doc-comment__quote').textContent).toBe('once');
    await write('Twice.');
    await press(must(button('Keep'), 'Keep'));
    expect(w.acts).toEqual([
      { kind: 'say', comment: { page: 'when', sha: SHA, heading: 'When', quote: 'once', nth: 0, words: 'Twice.' } },
    ]);
    // The number stands over the text and is no word of it.
    expect(all('[data-comment-mark]')).toEqual(['7']);
  });

  it('are on the marked words of the page that is open now, not of the one before', async () => {
    const w = world([], TWO);
    await show(w);
    await press(find('[data-step="Next"]'));
    const range = document.createRange();
    range.selectNodeContents(must(find('.fy-work-doc__text').querySelector('strong'), 'the bold word'));
    window.getSelection()?.addRange(range);
    await press(find('[data-comment-add]'));
    expect(find('.fy-doc-comment__quote').textContent).toBe('asked');
  });

  it('keep the words in their box when the machine refuses them, and say why', async () => {
    const w = world([]);
    w.refuse = true;
    await show(w);
    await press(find('[data-comment-add]'));
    await write('Twice.');
    await press(must(button('Keep'), 'Keep'));
    expect((find('.fy-doc-comment__box textarea') as HTMLTextAreaElement).value).toBe('Twice.');
    expect(find('[data-comments-said]').textContent).toBe(
      'Nothing was saved, and your words are kept here: the store is full',
    );
  });

  it('do not say that nothing was saved for a settle or a send: the machine may have done part of it first', async () => {
    const says = [
      { by: 'owner' as const, words: 'Earlier.', at: AT, sent: true },
      { by: 'ferret' as const, words: 'Now before sunrise.', at: AT, sent: true, version: 2 },
    ];
    const settling = world([comment(1, { says, state: 'answered' })]);
    await show(settling);
    settling.refuse = true;
    await press(must(button('Fine', thread(1)), 'Fine'));
    const settled = find('[data-comments-said]').textContent ?? '';
    expect(settled).not.toContain('Nothing was saved');
    expect(settled).toContain('not sure whether this was done');
    await view?.unmount();
    view = null;
    const sending = world([comment(1, { says: [{ by: 'owner', words: 'x', at: AT, sent: false }], state: 'draft' })]);
    await show(sending);
    sending.refuse = true;
    await press(must(button('Send 1 comment'), 'send'));
    const sent = find('[data-comments-said]').textContent ?? '';
    expect(sent).not.toContain('Nothing was saved');
    expect(sent).toContain('not sure whether this was done');
  });

  it('say only that nothing was saved when taking words away is refused: there is no box to keep them in', async () => {
    const w = world([comment(1)]);
    await show(w);
    await press(must(button('Write back', thread(1)), 'write back'));
    await write('Waiting.');
    await press(must(button('Write back', find('.fy-doc-comment__box')), 'say it'));
    w.refuse = true;
    await press(must(button('Take away', thread(1)), 'take away'));
    const said = find('[data-comments-said]').textContent ?? '';
    expect(said).toBe('Nothing was saved: the store is full');
  });

  it('say that it is not sure when a save got no answer, and never that nothing was saved', async () => {
    const w = world([]);
    w.refuse = 'unsure';
    await show(w);
    await press(find('[data-comment-add]'));
    await write('Twice.');
    await press(must(button('Keep'), 'Keep'));
    expect((find('.fy-doc-comment__box textarea') as HTMLTextAreaElement).value).toBe('Twice.');
    expect(find('[data-comments-said]').textContent).toBe(BOARD_UNSURE_MESSAGE);
  });

  it('say when nobody could be told now', async () => {
    const w = world([comment(1, { says: [{ by: 'owner', words: 'x', at: AT, sent: false }], state: 'draft' })]);
    w.next = 'Nobody works on it now. It waits.';
    await show(w);
    await press(must(button('Send 1 comment'), 'send'));
    expect(find('[data-comments-said]').textContent).toBe('Nobody works on it now. It waits.');
  });

  it('are answered by the ferret, and only the owner settles them or writes back', async () => {
    const says = [
      { by: 'owner' as const, words: 'Earlier.', at: AT, sent: true },
      { by: 'ferret' as const, words: 'Now before sunrise.', at: AT, sent: true, version: 2 },
    ];
    const w = world([comment(1, { says, state: 'answered' }), comment(2)]);
    await show(w);
    expect(all('[data-comment-state]')).toEqual(['Changed in version 2', 'Sent']);
    expect(button('Fine', thread(2))).toBeUndefined();
    await press(must(button('Write back', thread(1)), 'write back'));
    await write('Even earlier.');
    await press(must(button('Write back', find('.fy-doc-comment__box')), 'say it'));
    expect(w.acts).toEqual([{ kind: 'write', number: 1, words: 'Even earlier.', unsent: null }]);
    expect(button('Fine', thread(1))).toBeUndefined();
    await press(must(button('Take away', thread(1)), 'take away'));
    expect(w.acts.at(-1)).toEqual({ kind: 'drop', number: 1, unsent: { words: 'Even earlier.', at: AT } });
    expect(all('.fy-doc-comments [data-comment-state]')).toEqual(['Sent']);
  });

  it('never wipe out words of another window: both texts stand there, and only a second press replaces the other one', async () => {
    const w = world([comment(1)]);
    await show(w);
    await press(must(button('Write back', thread(1)), 'write back'));
    await write('ok');
    // Meanwhile, at the desk, a long answer is typed and waits.
    const LATER = '2026-08-01T10:00:00.000Z';
    const long = { by: 'owner' as const, words: 'a long answer', at: LATER, sent: false };
    w.comments = [comment(1, { says: [...comment(1).says, long] })];
    await press(must(button('Write back', find('.fy-doc-comment__box')), 'say it'));
    expect(w.acts.at(-1)).toEqual({ kind: 'write', number: 1, words: 'ok', unsent: null });
    expect(find('[data-comment-other]').textContent).toContain('Other words wait there now.');
    expect((find('.fy-doc-comment__box textarea') as HTMLTextAreaElement).value).toBe('ok');
    expect(thread(1).textContent).toContain('a long answer');
    expect(document.querySelector('[data-comments-said]')).toBeNull();
    await press(must(button('Keep', find('.fy-doc-comment__box')), 'say it again'));
    expect(w.acts.at(-1)).toEqual({
      kind: 'write',
      number: 1,
      words: 'ok',
      unsent: { words: 'a long answer', at: LATER },
    });
    expect(document.querySelector('.fy-doc-comment__box')).toBeNull();
    expect(thread(1).textContent).not.toContain('a long answer');
  });

  it('are not said to be taken away when they were sent from another window meanwhile', async () => {
    const mine = { by: 'owner' as const, words: 'x', at: AT, sent: false };
    const w = world([comment(1, { says: [mine], state: 'draft' })]);
    await show(w);
    w.comments = [comment(1, { says: [{ ...mine, sent: true }] })];
    await press(must(button('Take away', thread(1)), 'take away'));
    expect(find('[data-comments-said]').textContent).toBe('Other words wait there now.');
    expect(all('.fy-doc-comments [data-comment-state]')).toEqual(['Sent']);
  });

  it('are done after Fine: last in the list, and no number at the text', async () => {
    const says = [
      { by: 'owner' as const, words: 'Earlier.', at: AT, sent: true },
      { by: 'ferret' as const, words: 'It stays.', at: AT, sent: true },
    ];
    await show(world([comment(1, { says, state: 'answered' }), comment(2)]));
    await press(must(button('Fine', thread(1)), 'fine'));
    expect(all('[data-comment-state]')).toEqual(['Sent', 'Done']);
    expect(all('[data-comment-mark]')).toEqual(['2']);
  });

  it('say that their words were changed, and open behind their number where the view is narrow', async () => {
    await show(world([comment(1, { quote: 'twice a day', nth: 0 }), comment(2, { quote: 'quiet then', nth: 0 })]));
    expect(find('.fy-doc-comment__quote').textContent).toBe('twice a day');
    expect(all('.fy-doc-comment__lost')).toEqual(['These words were changed since version 1.']);
    // The column at the right is not drawn in a narrow view, so its threads have no place on the screen.
    const drawn = spyOn(Element.prototype, 'getClientRects').mockReturnValue([] as never);
    try {
      await press(find('[data-comment-mark="2"]'));
    } finally {
      drawn.mockRestore();
    }
    expect(find('[role="dialog"] [data-comment="2"]').textContent).toContain('words 2');
  });

  it('are gone to beside the page where the view is wide, with nothing laid over it', async () => {
    await show(world([]));
    expect(document.querySelector('.fy-work-doc__main[data-beside]')).toBeNull();
    await view?.unmount();
    await show(world([comment(1), comment(2)]));
    // The room beside the page is there for the comments, and only then.
    expect(document.querySelector('.fy-work-doc__main[data-beside] > .fy-work-doc__beside')).not.toBeNull();
    await press(find('[data-comment-mark="2"]'));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(thread(2).contains(document.activeElement)).toBe(true);
  });
});

describe('how a comment stands, in words', () => {
  const ferret = (version?: number) => ({
    by: 'ferret' as const,
    words: 'x',
    at: AT,
    sent: true,
    ...(version === undefined ? {} : { version }),
  });
  it.each([
    ['Sent', comment(1)],
    ['Answered', comment(1, { says: [ferret(1)], state: 'answered' })],
    ['Changed in version 3', comment(1, { says: [ferret(3)], state: 'answered' })],
    ['Done', comment(1, { says: [ferret(3)], state: 'settled' })],
    ['Not sent yet', comment(1, { says: [{ ...ferret(), by: 'owner', sent: false }], state: 'draft' })],
  ])('%s', (words, one) => {
    expect(commentWords(one as DesignComment)).toBe(words as string);
  });
});
