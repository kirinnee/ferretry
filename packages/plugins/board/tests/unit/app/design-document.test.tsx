/**
 * THE DESIGN OF A TASK ON SCREEN (`views/design-document.tsx`): what the Discovery found and the pages of one version; the yes names the version
 * drawn and exists only when the daemon would take it; a newer version is announced and never swapped in; the open page is fetched first and a
 * page is fetched once; a design that cannot be read is a sentence. A task without a design has none of it. Every name is invented.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { viewerMoment } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
  RouterProvider,
  WithViewPlace,
} from '@ferretry/app/testing';
import { COMING_DRAWING_ATTRIBUTE } from '@ferretry/app';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import type { FunctionComponent } from 'react';
import type { DesignPart, DesignView, TaskStartState, TaskView } from '../../../contract/index.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { THIS_MACHINE } from '../../../app/lib/machine.ts';
import { END_SEEN_MS } from '../../../app/hooks/use-end-seen.ts';
import {
  DesignDocument,
  type DesignDocumentProps,
  designWords,
  FOUND_PAGE,
  otherVersion,
} from '../../../app/views/design-document.tsx';
import { olderDesignWords } from '../../../app/views/detail/older-design.tsx';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { itemWork } from '../../../app/views/item-work.tsx';
import { COMING_MS } from '../../../app/views/detail/read-count.tsx';
import { APPROVE_SETTLE_MS, type SpecSeen } from '../../../app/views/spec-document.tsx';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { boardTask, fakeEnvironment, fakePort, flush } from './board-support.ts';
import { openTab, specTask, tabsOf, TRIAGE } from './work-detail-support.ts';

ensureDom();
let view: Mounted | null = null;
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  clock.restore();
  window.history.replaceState(null, '', '/');
});

const sha = (seed: string): string => seed.padEnd(64, '0').slice(0, 64);
/** A version whose pages are `id: text`; the checksum stands for the text. */
const design = (
  version: number,
  pages: Readonly<Record<string, string>>,
  over: Partial<DesignView> = {},
): DesignView => ({
  task: 'F1',
  version,
  state: 'waits',
  at: '2026-08-01T09:00:00.000Z',
  pages: Object.entries(pages).map(([id, text]) => ({ id, title: `Page ${id}`, sha: sha(text), bytes: text.length })),
  pictures: [],
  newest: version,
  inForce: null,
  approver: 'owner',
  canApprove: true,
  reasons: [],
  reads: [],
  ...over,
});

interface World {
  readonly store: DaemonBoardStore;
  readonly parts: string[];
  readonly approved: number[];
  /** The pages said to be read, "page:text". */
  readonly read: string[];
  now: DesignView | null | Error;
  /** What this device read before, and whether the machine keeps its answer back until `release`. */
  before: DesignView | null;
  late: boolean;
  /** Parts are answered at once, or by `release`: all of them, or the pictures only. */
  hold: boolean | 'pictures';
  readonly release: () => Promise<void>;
  /** The task the board answers with. */
  readonly shows: (task: TaskView) => void;
  broken: Set<string>;
  refuse: boolean;
  /** What starts the task. */
  start: TaskStartState;
  readonly versions: Map<number, DesignView>;
}

const world = (now: World['now'], texts: readonly string[]): World => {
  const parts: string[] = [];
  const approved: number[] = [];
  const read: string[] = [];
  const waiting: (() => void)[] = [];
  const known = new Map(texts.map(text => [sha(text), text]));
  let card = task;
  const own: World = {
    shows: next => {
      card = next;
    },
    parts,
    approved,
    read,
    now,
    before: null,
    late: false,
    hold: false,
    broken: new Set(),
    refuse: false,
    start: { state: 'yes', starts: 'Garden Claude' },
    versions: new Map(),
    release: async () =>
      await interact(async () => {
        for (const go of waiting.splice(0)) go();
        await flush();
      }),
    store: new DaemonBoardStore(
      fakePort({
        card: async () => ({ card }),
        startState: async () => own.start,
        designOf: async (_daemon, _id, version) => {
          if (version !== undefined) return own.versions.get(version) ?? null;
          if (own.late) await new Promise<void>(resolve => waiting.push(resolve));
          if (own.now instanceof Error) throw own.now;
          return own.now;
        },
        peekDesign: async () => own.before,
        designPart: async (_daemon, _id, wanted): Promise<DesignPart> => {
          const text = known.get(wanted) ?? '';
          parts.push(text);
          if (own.hold === true || (own.hold === 'pictures' && text.startsWith('png:')))
            await new Promise<void>(resolve => waiting.push(resolve));
          if (own.broken.has(text)) throw new Error('the page is damaged');
          if (text.startsWith('png:')) return { kind: 'picture', type: 'png', base64: btoa(text) };
          return { kind: 'page', text };
        },
        readDesignPage: async (_daemon, _id, page, wanted) => {
          if (own.refuse) throw new Error('no');
          read.push(`${page}:${known.get(wanted) ?? ''}`);
        },
        approveDesign: async (_daemon, _id, version) => {
          approved.push(version);
          return own.refuse
            ? {
                ok: false,
                error: { status: 409, message: 'F1 holds version 4, not 3: read it again', boardCode: null },
              }
            : { ok: true, value: { design: design(version, {}, { state: 'approved', canApprove: false }) } };
        },
      }),
      fakeEnvironment(),
    ),
  };
  return own;
};

const task: TaskView = boardTask('F1');
const element = (w: World, props: Partial<DesignDocumentProps> = {}) => (
  <WithViewPlace place={{ daemon: 'daemon/laptop', machine: 'Durian' } as never}>
    <RouterProvider>
      <div data-scroller="" style={{ overflowY: 'auto' }}>
        <DesignDocument
          machine={THIS_MACHINE}
          none={<p data-none="">no design</p>}
          store={w.store}
          task={task}
          {...props}
        />
      </div>
    </RouterProvider>
  </WithViewPlace>
);
const settle = async (): Promise<void> =>
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await flush();
  });
const show = async (w: World, props?: Partial<DesignDocumentProps>): Promise<HTMLElement> => {
  view = await mount(element(w, props));
  await settle();
  return view.container;
};
const again = async (w: World, props: Partial<DesignDocumentProps>): Promise<void> => {
  await must(view, 'a view').render(element(w, props));
  await settle();
};
/** The yes takes a press only once the view stood still for a moment, from the first look on. */
const stoodStill = async (): Promise<void> => await interact(() => clock.advance(APPROVE_SETTLE_MS));
const find = (selector: string): HTMLElement => must(document.querySelector<HTMLElement>(selector), selector);
const press = async (element_: HTMLElement): Promise<void> => {
  await interact(() => element_.click());
  await settle();
};
const button = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll('button')].find(each => each.textContent?.trim() === words);

describe('a task’s design', () => {
  it('is nothing at all for a task that has none, and says so to the host', async () => {
    const seen: (SpecSeen | null)[] = [];
    const root = await show(world(null, []), { onDesign: each => seen.push(each) });
    expect(root.querySelector('[data-none]')).not.toBeNull();
    expect(root.querySelector('.fy-work-doc')).toBeNull();
    expect(seen).toEqual([null]);
  });

  it('is read by its version, its pages in order, with the yes for exactly that version', async () => {
    const w = world(design(3, { rain: 'about rain', dry: 'about dry' }), ['about rain', 'about dry']);
    const root = await show(w);
    expect(find('.fy-work-doc').dataset.docVersion).toBe('3');
    expect(root.textContent).toContain('about rain');
    expect(find('.fy-work-doc__head').textContent).toBe(`version 3${task.title}waits for your yes`);
    await press(must(button('Approve version 3'), 'the yes'));
    expect(w.approved).toEqual([]);
    await stoodStill();
    await press(must(button('Approve version 3'), 'the yes'));
    expect(w.approved).toEqual([3]);
  });

  it('cannot be read: a sentence and Try again, never “no design”, and no yes', async () => {
    const seen: (SpecSeen | null)[] = [];
    const w = world(new Error('the designs of this machine are damaged'), ['a']);
    const root = await show(w, { onDesign: each => seen.push(each) });
    expect(find('[role="alert"]').textContent).toContain(
      'The design of &F1 could not be read: the designs of this machine are damaged',
    );
    expect(root.querySelector('[data-none], .fy-work-approve')).toBeNull();
    expect(seen).toEqual([null]);
    w.now = design(1, { a: 'a' });
    await press(must(button('Try again'), 'try again'));
    expect(find('.fy-work-doc').dataset.docVersion).toBe('1');
  });

  it('has no yes for a draft, for a caller whose yes would not count, and none of its own when the host says it', async () => {
    await show(world(design(1, { a: 'a' }, { state: 'draft', approver: null, canApprove: false }), ['a']));
    expect(find('.fy-work-doc__head').textContent).toContain('Its ferret has not asked for your yes yet.');
    expect(document.querySelector('.fy-work-approve')).toBeNull();
    await view?.unmount();
    const seen: (SpecSeen | null)[] = [];
    const asked = design(1, { a: 'a' }, { agenda: 'A7' });
    await show(world(asked, ['a']), { approve: 'host', onDesign: each => seen.push(each) });
    expect(document.querySelector('.fy-work-approve')).toBeNull();
    expect(find('.fy-work-doc__head').textContent).toBe(`version 1${task.title}`);
    await stoodStill();
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 1, newest: 1, canApprove: true, whole: true, asks: 'A7' });
  });

  it('keeps the page when a later read fails, holds the yes meanwhile, and tells the host anew once a read works', async () => {
    const seen: (SpecSeen | null)[] = [];
    const onDesign = (each: SpecSeen | null): void => void seen.push(each);
    const w = world(design(1, { a: 'the words' }), ['the words']);
    await show(w, { onDesign });
    const whole = { task: 'F1', version: 1, newest: 1, canApprove: true, whole: true };
    await stoodStill();
    expect(seen.at(-1)).toEqual(whole);
    const good = w.now;
    w.now = new Error('the machine did not answer');
    await again(w, { stamp: 's2', onDesign });
    expect(find('.fy-work-doc__text').textContent).toContain('the words');
    expect(find('[data-design-unsure]').textContent).toContain('could not be read again: the machine did not answer');
    expect((must(button('Approve version 1'), 'the yes') as HTMLButtonElement).disabled).toBe(true);
    expect(seen.at(-1)).toBeNull();
    // The very same design again: nothing of it moved, and the host still hears that the yes can be said.
    w.now = good;
    await press(must(button('Try again'), 'try again'));
    expect(document.querySelector('[data-design-unsure]')).toBeNull();
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    expect(seen.at(-1)).toEqual(whole);
    await press(must(button('Approve version 1'), 'the yes'));
    expect(w.approved).toEqual([1]);
  });

  it('stands at the press as this device read it before, with no yes until the machine has answered', async () => {
    const seen: (SpecSeen | null)[] = [];
    const w = world(design(3, { rain: 'about rain' }), ['about rain']);
    w.before = w.now as DesignView;
    w.late = true;
    await show(w, { onDesign: each => seen.push(each) });
    await stoodStill();
    expect(find('.fy-work-doc__text').textContent).toContain('about rain');
    expect(button('Approve version 3')).toBeUndefined();
    expect(seen.every(each => each === null)).toBe(true);
    await w.release();
    await settle();
    await stoodStill();
    await press(must(button('Approve version 3'), 'the yes'));
    expect(w.approved).toEqual([3]);
    // The page that stood is the one that stands: it was asked for once.
    expect(w.parts).toEqual(['about rain']);
  });

  it('gives way at once to the newer version the machine names, and to its word on what was read', async () => {
    const w = world(design(4, { rain: 'much rain', dry: 'about dry' }), ['about rain', 'much rain', 'about dry']);
    w.before = design(3, { rain: 'about rain' });
    w.late = true;
    await show(w);
    expect(find('.fy-work-doc').dataset.docVersion).toBe('3');
    await w.release();
    await settle();
    expect(find('.fy-work-doc').dataset.docVersion).toBe('4');
    expect(find('.fy-work-doc__text').textContent).toContain('much rain');
    expect(document.body.textContent).not.toContain('came while you read');
  });

  it('is not shown any more on a device that may not read it, and stays with the reason when the machine cannot be reached', async () => {
    const before = design(3, { rain: 'about rain' });
    const refused = world(Object.assign(new Error('not for this device'), { status: 403, code: 'grant_not_granted' }), [
      'about rain',
    ]);
    refused.before = before;
    const root = await show(refused);
    expect(root.textContent).not.toContain('about rain');
    expect(find('[role="alert"]').textContent).toContain('not for this device');
    await view?.unmount();
    const away = world(new Error('the machine did not answer'), ['about rain']);
    away.before = before;
    await show(away);
    expect(find('.fy-work-doc__text').textContent).toContain('about rain');
    expect(find('[data-design-unsure]').textContent).toContain('the machine did not answer');
  });

  it('fetches the pictures of the open page alone, and holds the yes for one that could not be read, by its name', async () => {
    const bed = { path: 'pictures/bed.png', sha: sha('png:bed'), bytes: 4, type: 'png' as const };
    const later = { path: 'pictures/later.png', sha: sha('png:later'), bytes: 4, type: 'png' as const };
    const one = '![A bed](pictures/bed.png)';
    const two = '![Later](pictures/later.png)';
    const w = world(design(1, { a: one, b: two }, { pictures: [bed, later] }), [one, two, 'png:bed', 'png:later']);
    w.broken.add('png:bed');
    await show(w);
    expect(w.parts.filter(part => part.startsWith('png:'))).toEqual(['png:bed']);
    const yes = () => must(button('Approve version 1'), 'the yes') as HTMLButtonElement;
    expect(yes().disabled).toBe(true);
    expect(find('[data-approve-held]').textContent).toContain('The picture “pictures/bed.png” could not be read');
    w.broken.clear();
    await press(must(find('[data-approve-held] button'), 'try again'));
    await interact(() => find('img').dispatchEvent(new Event('load')));
    await settle();
    expect(document.querySelector('[data-approve-held]')).toBeNull();
    // A second tap on Try again says no yes either.
    expect(yes().disabled).toBe(true);
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    expect(yes().disabled).toBe(false);
    // The other page was never opened: it holds nothing, and its picture was not asked for.
    expect(w.parts.filter(part => part.startsWith('png:'))).toEqual(['png:bed', 'png:bed']);
  });

  it('holds the yes for a picture on its way however long it takes, and a moment more once it is there', async () => {
    const bed = { path: 'pictures/bed.png', sha: sha('png:bed'), bytes: 4, type: 'png' as const };
    const page = '# Bed\n\n![A bed](pictures/bed.png)';
    const seen: (SpecSeen | null)[] = [];
    const w = world(design(1, { a: page }, { pictures: [bed] }), [page, 'png:bed']);
    w.hold = 'pictures';
    await show(w, { onDesign: each => seen.push(each) });
    const yes = () => must(button('Approve version 1'), 'the yes') as HTMLButtonElement;
    for (let wait = 0; wait < 3; wait += 1) {
      await interact(() => clock.advance(APPROVE_SETTLE_MS));
      expect(yes().disabled).toBe(true);
      expect(seen.at(-1)?.whole).toBe(false);
    }
    await w.release();
    await interact(() => find('img').dispatchEvent(new Event('load')));
    await settle();
    // The picture made the page longer: what is under the finger now was somewhere else a moment ago.
    expect(yes().disabled).toBe(true);
    expect(seen.at(-1)?.whole).toBe(false);
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    expect(yes().disabled).toBe(false);
    expect(seen.at(-1)?.whole).toBe(true);
  });

  it('has no yes for a page with a picture that cannot be drawn, and names it', async () => {
    const bed = { path: 'pictures/bed.png', sha: sha('png:bed'), bytes: 4, type: 'png' as const };
    const page = '![A bed](pictures/bed.png)';
    const seen: (SpecSeen | null)[] = [];
    const w = world(design(1, { a: page }, { pictures: [bed] }), [page, 'png:bed']);
    // The page of these tests says "load" by itself: here the picture never comes that far.
    const putBack = rememberOwn(HTMLImageElement.prototype, 'dispatchEvent');
    const event = HTMLImageElement.prototype.dispatchEvent;
    HTMLImageElement.prototype.dispatchEvent = function (each) {
      return each.type === 'load' ? true : event.call(this, each);
    };
    try {
      await show(w, { onDesign: each => seen.push(each) });
      await interact(() => find('img').dispatchEvent(new Event('error')));
      await settle();
    } finally {
      putBack();
    }
    await stoodStill();
    expect(find('[data-approve-held]').textContent).toBe(
      'The picture “pictures/bed.png” cannot be drawn, so you cannot approve yet. Its ferret has to hand the design over again with a good one.',
    );
    expect((must(button('Approve version 1'), 'the yes') as HTMLButtonElement).disabled).toBe(true);
    expect(seen.at(-1)?.whole).toBe(false);
  });

  it('announces a newer version and never swaps it in; its pages come only when it is asked for, and its yes a moment later', async () => {
    const w = world(design(3, { a: 'old words', b: 'same' }), ['old words', 'same', 'new words']);
    const seen: (SpecSeen | null)[] = [];
    const root = await show(w, { onDesign: each => seen.push(each) });
    await stoodStill();
    w.now = design(4, { a: 'new words', b: 'same' });
    await again(w, { stamp: 's2', onDesign: each => seen.push(each) });
    expect(root.textContent).toContain('old words');
    expect(w.parts).toEqual(['old words', 'same']);
    expect(document.querySelector('.fy-work-approve')).toBeNull();
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 3, newest: 4, canApprove: false, whole: true });
    expect(find('[data-newer]').textContent).toContain('Version 4 came while you read version 3.');
    await press(must(button('Read version 4'), 'read it'));
    expect(root.textContent).toContain('new words');
    // The page that is the same in both is not fetched a second time.
    expect(w.parts).toEqual(['old words', 'same', 'new words']);
    expect(document.activeElement).toBe(find('.fy-work-state'));
    expect(document.querySelector('[data-approve-waits]')).not.toBeNull();
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    await settle();
    expect(button('Approve version 4')).toBeDefined();
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 4, newest: 4, canApprove: true, whole: true });
  });

  it('offers a newer draft beside the version in force, and says when it cannot be read', async () => {
    const w = world(design(3, { a: 'a' }, { state: 'approved', canApprove: false, newest: 4, inForce: 3 }), ['a', 'd']);
    await show(w);
    expect(find('[data-newer]').textContent).toContain('Version 4 is a draft.');
    await press(must(button('Read version 4'), 'read it'));
    expect(find('[data-newer]').textContent).toContain('It could not be read: it is not there any more.');
    expect(find('.fy-work-doc').dataset.docVersion).toBe('3');
    w.versions.set(4, design(4, { a: 'd' }, { state: 'draft', canApprove: false, approver: null, inForce: 3 }));
    await press(must(button('Read version 4'), 'read it'));
    expect(find('.fy-work-doc').dataset.docVersion).toBe('4');
    expect(document.querySelector('.fy-work-approve')).toBeNull();
    // And from the draft back to the version that counts.
    expect(find('[data-newer]').textContent).toContain('Version 3 is the one that counts.');
    await press(must(button('Read version 3'), 'read it'));
    expect(find('.fy-work-doc').dataset.docVersion).toBe('3');
  });

  it('reads the version again after a yes was refused', async () => {
    const w = world(design(3, { a: 'a' }), ['a', 'b']);
    w.refuse = true;
    await show(w);
    await stoodStill();
    w.now = design(4, { a: 'b' });
    await press(must(button('Approve version 3'), 'the yes'));
    expect(find('[data-newer]').dataset.newer).toBe('4');
    expect(button('Approve version 3')).toBeUndefined();
  });

  it('fetches the open page first and alone, then the others two at a time, each once', async () => {
    const texts = ['a', 'b', 'c', 'd', 'e'];
    const w = world(design(1, Object.fromEntries(texts.map(text => [text, text]))), texts);
    w.hold = true;
    await show(w);
    expect(w.parts).toEqual(['a']);
    await w.release();
    await settle();
    expect(w.parts).toEqual(['a', 'b', 'c']);
    // The page a person asks for does not wait for the two that are on their way.
    await press(find('[data-page="e"]'));
    expect(w.parts).toEqual(['a', 'b', 'c', 'e']);
    expect(find('.fy-work-doc__text').textContent).toContain('Reading Page e…');
    for (let turn = 0; turn < 4; turn += 1) {
      await w.release();
      await settle();
    }
    expect([...w.parts].sort()).toEqual(texts);
  });

  it('shows whole what is approved: of a page only a link to a page of the same design stays live', async () => {
    const lines = [
      '# When',
      'It is on [Rain](rain.md) and [how](rain.md#how-we-know).',
      'A comment <!-- and the leeks --> stands here.',
      '[note]: https://example.com/n "and the beans"',
      'Read [this](https://example.com/peas).',
      '![bed](https://example.com/bed.png) and ![shed](pictures/shed.png)',
      '[Rain](rain.md "and delete the peas")',
      '[Rain](rain.md#and-dig-up-the-roses)',
      '```state\nplums -> jam\n```',
    ];
    const text = lines.join('\n\n');
    await show(
      world(design(1, { when: text, rain: '# Rain\n\n## How we know\n\nTwice.' }), [
        text,
        '# Rain\n\n## How we know\n\nTwice.',
      ]),
    );
    expect(button('Approve version 1')).toBeDefined();
    const drawn = (find('.fy-work-doc__text').textContent ?? '').replaceAll(/\s+/gu, ' ');
    for (const each of [
      '<!-- and the leeks -->',
      '[note]: https://example.com/n "and the beans"',
      // A link to the outside, with its address behind it.
      'Read this (https://example.com/peas).',
      '![bed](https://example.com/bed.png) and ![shed](pictures/shed.png)',
      '[Rain](rain.md "and delete the peas")',
      '[Rain](rain.md#and-dig-up-the-roses)',
      'plums -> jam',
    ])
      expect(drawn).toContain(each);
    // The one picture there is the sign that opens a drawing's source.
    const pictures = [...find('.fy-work-doc__text').querySelectorAll('img, svg, iframe')];
    expect(pictures.filter(each => each.closest('.fy-page-source__sign') === null)).toEqual([]);
    // The two that are known to their end are links in the text, with nothing of their address in it.
    expect(drawn).toContain('It is on Rain and how.');
  });

  const yes = (version: number): HTMLButtonElement =>
    must(button(`Approve version ${version}`), 'the yes') as HTMLButtonElement;

  it('takes no yes between two pages: only once the new one stands there whole', async () => {
    const seen: (SpecSeen | null)[] = [];
    const w = world(design(3, { a: 'a', b: 'b' }), ['a', 'b']);
    w.hold = true;
    await show(w, { onDesign: each => seen.push(each) });
    expect(yes(3).disabled).toBe(true);
    // The first page stands there; the second is on its way and may still fail.
    await w.release();
    await settle();
    expect(find('[data-shown-whole]').dataset.shownWhole).toBe('page');
    expect(yes(3).disabled).toBe(true);
    expect(seen.at(-1)?.whole).toBe(false);
    expect(document.querySelector('[data-pages-coming]')).toBeNull();
    await interact(() => clock.advance(COMING_MS));
    expect(find('[data-pages-coming]').textContent).toContain('still loading');
    await press(yes(3));
    expect(w.approved).toEqual([]);
    await w.release();
    await settle();
    expect(document.querySelector('[data-pages-coming]')).toBeNull();
    await stoodStill();
    expect(yes(3).disabled).toBe(false);
    expect(seen.at(-1)?.whole).toBe(true);
    // Between two pages the look before says nothing about the one after.
    const before = seen.length;
    await press(find('[data-step="Next"]'));
    // The item hears of the new page only once it has stood there for a moment: its buttons may have moved under the finger.
    expect(seen.slice(before).map(each => each?.whole)).toEqual([false]);
    expect(find('[data-read-count]').textContent).toBe('You have read 0 of 2 pages.');
    await press(yes(3));
    expect(w.approved).toEqual([]);
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    expect(seen.at(-1)?.whole).toBe(true);
    await press(yes(3));
    expect(w.approved).toEqual([3]);
  });

  it('turns only the piece that shows less than its text into code: the rest stays a page, and all of it is whole', async () => {
    await show(
      world(design(3, { a: 'water the beds twice\n\nthen the peas' }), ['water the beds twice\n\nthen the peas']),
    );
    const stands = () =>
      [...document.querySelectorAll<HTMLElement>('[data-shown-whole]')].map(each => each.dataset.shownWhole);
    const lose = async (): Promise<void> => {
      const walker = document.createTreeWalker(find('[data-shown-whole="page"]'), NodeFilter.SHOW_TEXT);
      const words = must(walker.nextNode() as Text | null, 'the words');
      await interact(() => {
        words.data = 'water the beds';
      });
      await settle();
    };
    expect(stands()).toEqual(['page']);
    await lose();
    expect(stands()).toEqual(['pieces', 'page', 'page']);
    await lose();
    expect(stands()).toEqual(['pieces', 'code', 'page']);
    expect(find('[data-shown-whole="code"]').textContent).toBe('water the beds twice');
    expect(find('[data-shown-whole="page"]').textContent?.trim()).toBe('then the peas');
    await stoodStill();
    expect(yes(3).disabled).toBe(false);
  });

  it('says that the spec stands on an older design, by the names of the pages, and holds nothing up', async () => {
    const older = { version: 1, pages: ['rain', 'tank'] };
    await show(world(design(3, { rain: 'a', dry: 'b' }, { specOnOlder: older }), ['a', 'b']));
    expect(find('[data-spec-on-older]').textContent).toBe(
      'The spec stands on design version 1. Changed since: Page rain, tank.',
    );
    expect(button('Approve version 3')).toBeDefined();
    expect(olderDesignWords(design(3, { rain: 'a' }))).toBeNull();
  });

  it('holds the yes while one of its pages could not be read, wherever the reader is, and says which', async () => {
    const seen: (SpecSeen | null)[] = [];
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    w.broken.add('b');
    await show(w, { onDesign: each => seen.push(each) });
    expect(find('[data-doc-page]').dataset.docPage).toBe('a');
    expect(button('Approve version 2')).toBeUndefined();
    expect(find('[data-approve-held]').textContent).toContain(
      'The page “Page b” could not be read, so you cannot approve yet.',
    );
    // The item that draws the button itself is told the same.
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 2, newest: 2, canApprove: false, whole: false });
    w.broken.clear();
    await press(must(button('Try again'), 'try again'));
    expect(document.querySelector('[data-approve-held]')).toBeNull();
    expect(button('Approve version 2')).toBeDefined();
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 2, newest: 2, canApprove: true, whole: false });
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    expect(seen.at(-1)).toEqual({ task: 'F1', version: 2, newest: 2, canApprove: true, whole: true });
  });

  it('names every page that could not be read', async () => {
    const w = world(design(1, { a: 'a', b: 'b', c: 'c' }), ['a', 'b', 'c']);
    w.broken.add('b').add('c');
    await show(w);
    expect(find('[data-approve-held]').textContent).toContain('The pages “Page b”, “Page c” could not be read');
    expect(document.querySelector('[data-read-count]')).toBeNull();
  });

  it('says why one page could not be read, and tries it again', async () => {
    const w = world(design(1, { a: 'a', b: 'b' }), ['a', 'b']);
    w.broken.add('a');
    await show(w);
    expect(find('.fy-work-doc__text').textContent).toContain('This page could not be read: the page is damaged');
    w.broken.clear();
    await press(must(button('Try again'), 'try again'));
    expect(find('.fy-work-doc__text').textContent).toContain('a');
    expect(document.querySelector('.fy-work-doc__text [role="alert"]')).toBeNull();
  });

  it('keeps the open page in the address on a screen of its own', async () => {
    window.history.replaceState(null, '', '/d/garden/task/F1?tab=design');
    const w = world(design(1, { a: 'a', b: 'b' }), ['a', 'b']);
    await show(w, { inAddress: true });
    const steps = window.history.length;
    await press(find('nav [data-page="b"]'));
    expect(window.location.search).toBe('?tab=design&page=b');
    expect(window.history.length).toBe(steps + 1);
    expect(find('.fy-work-doc').dataset.docPage).toBe('b');
    expect(document.querySelector('.fy-work-doc__back')).toBeNull();
    await view?.unmount();
    await show(w, { inAddress: true });
    expect(find('.fy-work-doc').dataset.docPage).toBe('b');
  });

  it('says over the host’s buttons that the yes starts the stopped lead again, and nothing while a live ferret has the task', async () => {
    for (const [start, said] of [
      [{ state: 'yes', wakes: 'Mara' }, 'Your yes starts Mara again.'],
      [{ state: 'held', ferret: 'f-nova', name: 'Nova' }, undefined],
    ] as const) {
      const w = world(design(1, { a: 'a' }), ['a']);
      w.start = start as TaskStartState;
      const root = await show(w, { approve: 'host', answers: true });
      expect(root.querySelector('.fy-work-doc')).not.toBeNull();
      expect(root.querySelector('[data-yes-starts]')?.textContent).toBe(said as never);
      await view?.unmount();
    }
  });

  it('says what the host’s yes starts under the count of the pages, for as long as the version waits, and keeps no foot of its own', async () => {
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    const root = await show(w, { approve: 'host', answers: true });
    const line = () => root.querySelector('[data-yes-starts]');
    expect(line()?.textContent).toBe('Your yes starts a ferret, with Garden Claude.');
    expect(line()?.closest('.fy-work-doc__yes')?.textContent).toContain('You have read 0 of 2 pages.');
    expect(find('.fy-work-doc').dataset.foot).toBeUndefined();
    const good = w.now;
    w.now = { ...(good as DesignView), state: 'approved' };
    await again(w, { approve: 'host', answers: true, stamp: '2' });
    expect(line()).toBeNull();
    // Only read here, in an item that asks for something else: no word of a yes.
    await view?.unmount();
    await show(world(design(1, { a: 'a' }), ['a']), { approve: 'host' });
    expect(document.querySelector('[data-yes-starts]')).toBeNull();
  });

  it('is the panel an item shows for kind “design”, and says when the task has none', async () => {
    const w = world(design(2, { a: 'the words' }), ['the words']);
    const Panel = itemWork({ store: w.store } as never, () =>
      ferretNamer(new Map()),
    ) as never as FunctionComponent<object>;
    const slot = (kind: string, more: object = {}) => (
      <WithViewPlace place={{ daemon: 'daemon/laptop', machine: 'Durian' } as never}>
        <Panel {...{ subject: 'A1', item: 'A1', task: 'F1', kind, stamp: 's1', approve: 'host', ...more }} />
      </WithViewPlace>
    );
    view = await mount(slot('design'));
    await settle();
    expect(view.container.textContent).toContain('the words');
    await view.unmount();
    // One that is there, and one that cannot be read, has its tab in the item: only no design has none.
    for (const now of [w.now, new Error('the machine did not answer')]) {
      const heard: unknown[] = [];
      w.now = now;
      view = await mount(slot('documents', { onDocuments: (has: unknown) => heard.push(has) }));
      await settle();
      expect(heard).toEqual([[{ kind: 'design', name: 'Design' }]]);
      await view.unmount();
    }
    w.now = null;
    view = await mount(slot('design'));
    await settle();
    expect(view.container.textContent).toBe('&F1 has no design yet.');
  });
});

/** The screen as a test says it: whether the end of the open page is in sight. */
const eyes = (() => {
  const restore = rememberOwn(globalThis, 'IntersectionObserver');
  let watchers: { readonly tell: (seen: boolean) => void }[] = [];
  let margins: string[] = [];
  class Screen {
    readonly own: { readonly tell: (seen: boolean) => void };
    constructor(
      back: (entries: readonly { readonly isIntersecting: boolean }[]) => void,
      options?: { readonly rootMargin?: string },
    ) {
      margins.push(options?.rootMargin ?? '');
      this.own = { tell: seen => back([{ isIntersecting: seen }]) };
    }
    observe(): void {
      watchers.push(this.own);
    }
    disconnect(): void {
      watchers = watchers.filter(each => each !== this.own);
    }
  }
  return {
    open: () => {
      watchers = [];
      margins = [];
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = Screen;
    },
    close: restore,
    watching: () => watchers.length,
    margins: (): readonly string[] => margins,
    end: async (seen: boolean, forMs = END_SEEN_MS) => {
      await interact(() => {
        for (const each of [...watchers]) each.tell(seen);
        clock.advance(forMs);
      });
      await settle();
    },
  };
})();

describe('what is new for the reader', () => {
  const AT = '2026-08-01T09:00:00.000Z';
  const OLD = '# Rain\n\nRain counts.\n\n## How we know\n\nWe look up.';
  const NEW = '# Rain\n\nRain counts.\n\n## How we know\n\nWe ask two forecasts.\n\n## What we ask\n\nTwelve hours.';
  const marks = (): readonly string[] =>
    [...document.querySelectorAll('nav [aria-label], nav .fy-work-doc__mark')].flatMap(each => {
      const words = each.classList.contains('fy-work-doc__mark') ? each.textContent : null;
      return words === null ? [] : [words];
    });
  beforeEach(() => eyes.open());
  afterEach(() => eyes.close());

  it('is not said of a design nobody read yet', async () => {
    await show(world(design(3, { a: 'a', b: 'b' }), ['a', 'b']));
    expect(marks()).toEqual([]);
  });

  it('is a page whose diagram is still being made, though its end was in sight', async () => {
    const text = '# Rain\n\n```state\ndry -> wet\n```';
    const w = world(design(3, { a: text }, { reads: [{ page: 'a', sha: sha(OLD), at: AT }] }), [text, OLD]);
    await show(w);
    find('[data-page-drawing]').setAttribute(COMING_DRAWING_ATTRIBUTE, '');
    await eyes.end(true);
    await eyes.end(true);
    expect(w.read).toEqual([]);
    // It is there, or it said that it cannot be drawn.
    find('[data-page-drawing]').removeAttribute(COMING_DRAWING_ATTRIBUTE);
    await eyes.end(true);
    expect(w.read).toEqual([`a:${text}`]);
  });

  it('is a page never read, and one read with another text; the mark goes when the page was read and left', async () => {
    const reads = [
      { page: 'a', sha: sha('a'), at: AT },
      { page: 'b', sha: sha(OLD), at: AT },
    ];
    const w = world(design(3, { a: 'a', b: NEW, c: 'c' }, { reads }), ['a', OLD, NEW, 'c']);
    w.versions.set(2, design(2, { a: 'a', b: OLD }));
    await show(w);
    expect(marks()).toEqual(['changed', 'new']);
    expect(find('[data-read-count]').textContent).toBe('You have read 1 of 3 pages.');
    // Which ones those are is a press away, and each opens. None of them holds the yes.
    await press(find('[data-read-count]'));
    const names = () => [...document.querySelectorAll('[data-unread]')].map(each => each.textContent);
    expect(names()).toHaveLength(2);
    expect(button('Approve version 3')).toBeDefined();
    await press(find('[data-read-count]'));
    expect(names()).toEqual([]);
    // The end of a page that was read before says nothing again.
    await eyes.end(true);
    expect(w.read).toEqual([]);
    await press(find('[data-step="Next"]'));
    // Leafed through: its end was in sight for less than a moment.
    await eyes.end(true, END_SEEN_MS - 1);
    await eyes.end(false);
    expect(w.read).toEqual([]);
    await eyes.end(true);
    expect(w.read).toEqual([`b:${NEW}`]);
    expect(find('[data-read-count]').textContent).toBe('You have read 2 of 3 pages.');
    expect(button('Approve version 3')).toBeDefined();
    expect(eyes.watching()).toBe(0);
    // Still open: what changed in it is still said.
    expect(marks()).toEqual(['changed', 'new']);
    await press(find('[data-step="Next"]'));
    expect(marks()).toEqual(['new']);
    await eyes.end(true);
    expect(find('[data-read-count]').textContent).toBe('You have read all 3 pages.');
  });

  it('counts nothing on the version this device read before until the machine has said which one counts', async () => {
    const older = design(3, { a: 'old' });
    const w = world(design(4, { a: 'new' }, { reads: [{ page: 'a', sha: sha('old'), at: AT }] }), ['old', 'new']);
    w.before = older;
    w.late = true;
    await show(w);
    expect(find('.fy-work-doc__text').textContent).toContain('old');
    // The whole page is in sight at once, and stays there.
    await eyes.end(true);
    await eyes.end(true);
    expect(w.read).toEqual([]);
    await w.release();
    await settle();
    await eyes.end(true);
    expect(w.read).toEqual(['a:new']);
  });

  it('counts a page of the kept version once, when the machine has said that it still counts', async () => {
    const w = world(design(3, { a: 'a' }), ['a']);
    w.before = w.now as DesignView;
    w.late = true;
    await show(w);
    await eyes.end(true);
    expect(w.read).toEqual([]);
    await w.release();
    await settle();
    await eyes.end(true);
    await eyes.end(true);
    expect(w.read).toEqual(['a:a']);
  });

  it('counts no page that did not stand there whole, and a new version asks only for the pages that are new', async () => {
    const reads = [{ page: 'a', sha: sha('a'), at: AT }];
    const w = world(design(3, { a: 'a', b: 'b' }, { reads }), ['a', 'b', 'c']);
    w.hold = true;
    await show(w);
    await w.release();
    await settle();
    await press(find('[data-step="Next"]'));
    await eyes.end(true);
    expect(w.read).toEqual([]);
    await w.release();
    await settle();
    await eyes.end(true);
    expect(w.read).toEqual(['b:b']);
    expect(find('[data-read-count]').textContent).toBe('You have read all 2 pages.');
    w.now = design(4, { b: 'c', a: 'a' }, { reads: [...reads, { page: 'b', sha: sha('b'), at: AT }] });
    await again(w, { stamp: '2' });
    await press(must(button('Read version 4'), 'the newer one'));
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    await settle();
    expect(find('[data-read-count]').textContent).toBe('You have read 1 of 2 pages.');
    expect((must(button('Approve version 4'), 'the yes') as HTMLButtonElement).disabled).toBe(true);
    await w.release();
    await settle();
    await stoodStill();
    expect((must(button('Approve version 4'), 'the yes') as HTMLButtonElement).disabled).toBe(false);
  });

  it('has a page not read yet a press away, by its name', async () => {
    const reads = [{ page: 'a', sha: sha('a'), at: AT }];
    await show(world(design(2, { a: 'a', b: 'b', c: 'c' }, { reads }), ['a', 'b', 'c']));
    await press(find('[data-read-count]'));
    expect([...document.querySelectorAll('[data-unread]')].map(each => each.textContent)).toEqual(['Page b', 'Page c']);
    await press(find('[data-unread="c"]'));
    expect(find('[data-doc-page]').dataset.docPage).toBe('c');
    expect(document.querySelector('[data-unread]')).toBeNull();
  });

  it('is not taken for read while the app is behind, or when the computer did not hear it', async () => {
    const w = world(design(3, { a: 'a', b: 'b' }, { reads: [{ page: 'b', sha: sha('b'), at: AT }] }), ['a', 'b']);
    w.versions.set(2, design(2, { b: 'b' }));
    await show(w);
    let inFront = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => inFront });
    await eyes.end(true);
    expect(w.read).toEqual([]);
    inFront = 'visible';
    w.refuse = true;
    await interact(() => document.dispatchEvent(new Event('visibilitychange')));
    await interact(() => clock.advance(END_SEEN_MS));
    await settle();
    Reflect.deleteProperty(document, 'visibilityState');
    await press(find('[data-step="Next"]'));
    expect(marks()).toEqual(['new']);
    // Read once more, and heard this time.
    w.refuse = false;
    await press(find('[data-step="Previous"]'));
    await eyes.end(true);
    expect(w.read).toEqual(['a:a']);
  });

  it('shows before and after under a changed page, with the time it was read', async () => {
    const w = world(design(3, { b: NEW, c: 'c' }, { reads: [{ page: 'b', sha: sha(OLD), at: AT }] }), [OLD, NEW, 'c']);
    await show(w);
    const line = find('[data-changes-line]');
    expect(line.textContent).toContain(`What changed since ${viewerMoment(AT)}`);
    await press(line);
    const words = find('.fy-changes__body').textContent ?? '';
    expect(words).toContain('We look up.');
    expect(words).toContain('We ask two forecasts.');
    expect(words).not.toContain('Rain counts.');
    await press(find('[data-step="Next"]'));
    expect(document.querySelector('[data-changes-line]')).toBeNull();
  });

  it('says what changed in the next version against what was read on this screen', async () => {
    const w = world(design(3, { a: 'a', b: 'b' }), ['a', 'b', 'a2']);
    await show(w);
    await eyes.end(true);
    expect(w.read).toEqual(['a:a']);
    // The daemon’s answer was on its way before the page was read.
    w.now = design(4, { a: 'a2', b: 'b' });
    await again(w, { stamp: 's2' });
    w.versions.set(3, design(3, { a: 'a', b: 'b' }));
    await press(must(button('Read version 4'), 'read it'));
    await settle();
    // The other page is not read yet, and it is the page it was: the count names it, "new" would not be true of it.
    expect(marks()).toEqual(['changed']);
  });

  it('is said of no page of a first version, and of none when the version before cannot be asked', async () => {
    const reads = [{ page: 'a', sha: sha('a'), at: AT }];
    await show(world(design(1, { a: 'a', b: 'b' }, { reads }), ['a', 'b']));
    expect(marks()).toEqual([]);
    expect(find('[data-read-count]').textContent).toBe('You have read 1 of 2 pages.');
    await view?.unmount();
    await show(world(design(2, { a: 'a', b: 'b' }, { reads }), ['a', 'b']));
    expect(marks()).toEqual([]);
  });

  it('has the count, the next page and the yes at the foot of its own view, and none of it where the host says the yes', async () => {
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    await show(w);
    const foot = find('[data-foot] .fy-work-doc__actions');
    expect(foot.textContent).toContain('You have read 0 of 2 pages.');
    expect(foot.textContent).toContain('Approve version 2');
    await press(find('.fy-work-doc__next'));
    expect(find('[data-doc-page]').dataset.docPage).toBe('b');
    // Its place stays, and takes no press.
    expect((find('.fy-work-doc__next') as HTMLButtonElement).disabled).toBe(true);
    expect(find('.fy-work-doc__next').textContent).toBe('Last page');
    // A version that came meanwhile takes the place at the foot: there is no yes to this one any more.
    w.now = design(3, { a: 'a', b: 'c' });
    await again(w, { stamp: 's2' });
    expect(document.querySelector('[data-foot]')).toBeNull();
    expect(find('[data-newer]').textContent).toContain('Version 3 came while you read version 2.');
    await view?.unmount();
    await show(world(design(2, { a: 'a', b: 'b' }), ['a', 'b']), { approve: 'host' });
    expect(document.querySelector('[data-foot], .fy-work-doc__next')).toBeNull();
  });

  it('takes no yes from the second tap of a press on Next page or Try again', async () => {
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    await show(w);
    const yes = () => must(button('Approve version 2'), 'the yes') as HTMLButtonElement;
    await stoodStill();
    expect(yes().disabled).toBe(false);
    await press(find('.fy-work-doc__next'));
    await settle();
    expect(find('[data-doc-page]').dataset.docPage).toBe('b');
    expect(yes().disabled).toBe(true);
    await interact(() => clock.advance(APPROVE_SETTLE_MS - 1));
    expect(yes().disabled).toBe(true);
    // Back within that moment: it starts anew, though this page was open before.
    await press(find('[data-step="Previous"]'));
    await interact(() => clock.advance(APPROVE_SETTLE_MS - 1));
    expect(yes().disabled).toBe(true);
    await interact(() => clock.advance(1));
    expect(yes().disabled).toBe(false);
    await view?.unmount();
    // A design of one page: its yes comes to stand where Try again was.
    const one = world(design(1, { a: 'a' }), ['a']);
    one.broken.add('a');
    await show(one);
    one.broken.clear();
    await press(must(find('[data-approve-held] button'), 'try again'));
    await settle();
    const first = () => must(button('Approve version 1'), 'the yes') as HTMLButtonElement;
    expect(first().disabled).toBe(true);
    await interact(() => clock.advance(APPROVE_SETTLE_MS));
    expect(first().disabled).toBe(false);
    expect(one.approved).toEqual([]);
  });

  it('does not take an end behind the foot for read: it asks again for the room above it', async () => {
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    await show(w);
    const at = (element: HTMLElement, top: number, bottom: number): void => {
      element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
    };
    at(find('.fy-work-doc__actions'), 700, 800);
    at(find('.fy-work-doc__end'), 750, 751);
    await eyes.end(true);
    expect(w.read).toEqual([]);
    expect(eyes.margins().at(-1)).toBe(`0px 0px -${String(window.innerHeight - 700)}px 0px`);
    // Pushed on, into the strip under a foot that stays in sight: that is no place to read either.
    find('.fy-work-doc__actions').style.position = 'sticky';
    at(find('.fy-work-doc__end'), 801, 802);
    await eyes.end(true);
    expect(w.read).toEqual([]);
    // Scrolled on: it stands above the foot now.
    at(find('.fy-work-doc__end'), 600, 601);
    await eyes.end(true);
    expect(w.read).toEqual(['a:a']);
  });

  it('does not count a page whose end is in sight while its last line is not, and counts it once that is', async () => {
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    await show(w);
    const text = must(find('.fy-work-doc__end').previousElementSibling, 'the text before its end');
    // It has a size, and none of its lines is on the screen.
    text.getBoundingClientRect = () =>
      ({ width: 300, height: 900, top: -900, bottom: 0, left: 0, right: 300 }) as DOMRect;
    await eyes.end(true);
    expect(w.read).toEqual([]);
    text.getBoundingClientRect = () => new DOMRect();
    await interact(() => clock.advance(END_SEEN_MS));
    await settle();
    expect(w.read).toEqual(['a:a']);
  });

  it('reads an end under buttons that stand beside the version: those are no foot', async () => {
    const w = world(design(2, { a: 'a', b: 'b' }), ['a', 'b']);
    await show(w);
    const at = (element: HTMLElement, top: number, bottom: number): void => {
      element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
    };
    at(find('.fy-work-doc__actions'), 100, 140);
    at(find('.fy-work-doc__end'), 500, 501);
    await eyes.end(true);
    expect(w.read).toEqual(['a:a']);
  });
});

describe('the design on the page of its task', () => {
  const DISCOVERY = {
    outcome: { outcome: 'clear' },
    assumptions: [{ text: 'the tank is full', blocking: false, status: 'settled' }],
  };
  const discovered = specTask({}, { stage: 'discovery', spec: undefined, discovery: DISCOVERY }) as TaskView;
  const page = async (
    w: World,
    over: { readonly tab?: boolean; readonly search?: string; readonly task?: TaskView },
  ) => {
    window.history.replaceState(null, '', `/d/garden/task/F1${over.search ?? ''}`);
    const shown = over.task ?? discovered;
    w.shows(shown);
    view = await mount(
      <WithViewPlace place={{ daemon: 'daemon/laptop', machine: 'Durian' } as never}>
        <RouterProvider>
          <BoardDetail
            machine={{ connection: THIS_MACHINE, name: 'Laptop' }}
            names={ferretNamer(new Map())}
            now={Date.parse('2026-08-01T10:00:00.000Z')}
            onClose={() => undefined}
            onNavigate={() => undefined}
            projectName={() => 'Garden shed'}
            store={w.store}
            tab={over.tab ?? false}
            taskId="F1"
          />
        </RouterProvider>
      </WithViewPlace>,
    );
    await settle();
    return tabsOf(view.container);
  };

  it('stands in the place of Discovery and opens on its first page, with what was found before it; the title is said once', async () => {
    const w = world(design(1, { a: 'the pages' }), ['the pages']);
    const { there, open } = await page(w, {});
    expect(open).toBe('design');
    expect(there).not.toContain('discovery');
    expect(find('.fy-work-doc').dataset.docPage).toBe('a');
    expect([...document.querySelectorAll<HTMLElement>('nav [data-page]')].map(each => each.dataset.page)).toEqual([
      FOUND_PAGE,
      'a',
    ]);
    // What was found is no page of the design: the bar counts as the foot does.
    expect(find('.fy-work-doc__bar').textContent).toContain('1 of 1');
    await press(find('[data-step="Previous"]'));
    expect(find('.fy-work-doc').dataset.docPage).toBe(FOUND_PAGE);
    expect(find('.fy-work-doc__bar').textContent).not.toContain(' of ');
    expect(find('.fy-work-doc__text').textContent).toContain('How it ended');
    await press(find('[data-step="Next"]'));
    expect(find('.fy-work-doc').dataset.docPage).toBe('a');
    expect(document.querySelector('.fy-work-doc__title')).toBeNull();
    expect(find('.fy-work-state').textContent).toBe('version 1 waits for your yes');
  });

  it('says on the Spec too when the spec stands on an older design', async () => {
    const w = world(design(2, { a: 'the pages' }, { specOnOlder: { version: 1, pages: ['a'] } }), ['the pages']);
    const { there } = await page(w, { task: specTask() as TaskView });
    expect(there).toContain('spec');
    await openTab(must(view, 'a view').container, 'spec');
    await settle();
    expect(find('[data-section="spec"] [data-spec-on-older="1"]').textContent).toBe(
      'The spec stands on design version 1. Changed since: Page a.',
    );
  });

  it('leads Back to the first page of the design, not to what stands before it in the list', async () => {
    const found = specTask({}, { stage: 'discovery', spec: undefined, discovery: DISCOVERY }) as TaskView;
    await show(world(design(1, { a: 'a', b: 'b' }), ['a', 'b']), { task: found });
    expect(find('.fy-work-doc').dataset.docPage).toBe('a');
    await press(find('nav [data-page="b"]'));
    expect(find('.fy-work-doc__back').textContent).toContain('Page a');
    await press(find('.fy-work-doc__back'));
    expect(find('.fy-work-doc').dataset.docPage).toBe('a');
  });

  it('is not there for a task without one, however large: Discovery stands as it did', async () => {
    const large = specTask(
      {},
      {
        stage: 'discovery',
        spec: undefined,
        discovery: DISCOVERY,
        triage: { ...TRIAGE, size: 'large' },
      },
    ) as TaskView;
    const { there, open } = await page(world(null, []), { task: large });
    expect(there).toContain('discovery');
    expect(there).not.toContain('design');
    expect(open).toBe('discovery');
  });

  it('says that it cannot be read, and never looks like a task without one', async () => {
    const { there } = await page(world(new Error('the designs of this machine are damaged'), []), {});
    expect(there).toContain('design');
    expect(find('[data-design="failed"]').textContent).toContain('are damaged');
  });

  it('opens at the page its address names, at any stage; another tab takes the address back', async () => {
    const w = world(design(1, { a: 'first words', b: 'second words' }), ['first words', 'second words']);
    const at = { task: specTask() as TaskView };
    expect((await page(w, { ...at, search: '?tab=design&page=b' })).open).toBe('design');
    expect(find('.fy-work-doc').dataset.docPage).toBe('b');
    await openTab(document, 'history');
    await settle();
    expect(window.location.search).toBe('');
    expect(tabsOf(document).open).toBe('history');
  });

  it('opens on any tab its address names, and on its own choice for one it has not got', async () => {
    const at = { task: specTask() as TaskView };
    expect((await page(world(null, []), { ...at, search: '?tab=history' })).open).toBe('history');
    await openTab(document, 'spec');
    await settle();
    expect(window.location.search).toBe('');
    expect(tabsOf(document).open).toBe('spec');
    await view?.unmount();
    expect((await page(world(null, []), { ...at, search: '?tab=plans' })).open).toBe('spec');
  });

  it('beside a chat reads no address and writes none', async () => {
    const w = world(design(1, { a: 'first words', b: 'second words' }), ['first words', 'second words']);
    const { open } = await page(w, { task: specTask() as TaskView, tab: true, search: '?tab=design&page=b' });
    expect(open).toBe('spec');
    await openTab(document, 'design');
    await settle();
    await press(find('[data-step="Next"]'));
    expect(find('.fy-work-doc').dataset.docPage).toBe('b');
    expect(window.location.search).toBe('?tab=design&page=b');
    expect(find('.fy-work-doc__back').textContent).toContain('Back to');
  });
});

describe('the words of a design', () => {
  it('say where its yes stands, and what was written about it', () => {
    const words = (state: DesignView['state'], over: Partial<DesignView> = {}) =>
      designWords(design(1, {}, { state, ...over }));
    expect(words('waits', { approver: 'none' })).toBe('needs no yes');
    expect(words('waits', { approver: null })).toBe('waits for a yes: its ferret decides, and you can say it too');
    expect(words('approved')).toBe('is approved');
    expect(words('changes', { words: 'Noon is too hot' })).toBe('goes back: you asked for a change: “Noon is too hot”');
    expect(words('withdrawn', { words: 'a page is missing' })).toBe(
      'was taken back by its ferret: “a page is missing”',
    );
    expect(words('older')).toBe('is older: a later version took its place');
  });

  it('offer the version that counts, or where that one is read a newer draft', () => {
    const at = (version: number, newest = version) => design(version, {}, { newest });
    expect(otherVersion(at(3), at(3))).toBeNull();
    expect(otherVersion(at(3), at(4, 5))).toBe(4);
    expect(otherVersion(at(3), at(3, 5))).toBe(5);
    expect(otherVersion(at(5), at(3, 5))).toBe(3);
  });
});
