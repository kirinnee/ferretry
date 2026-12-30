import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ReactNode } from 'react';
import { clearForegroundPinScope, setForegroundPinScope } from '../../../src/compose/ferret-scope.ts';
import { registerComposerQuoteTarget } from '../../../src/compose/quote.ts';
import { ownMarks } from '../../../src/shared/own-marks.ts';
import {
  deliverQuote,
  type QuoteKeeper,
  QuoteSelection,
  QuoteSource,
  type QuoteTo,
  quoteToFirst,
} from '../../../src/shared/quote-selection.tsx';
import { forgetPageLines, pageLines } from '../../../src/ui/page-line-store.ts';
import { interact, mount, must, pressKey } from '../../support/dom.ts';

/** MARK WORDS ANYWHERE, PRESS QUOTE: what is offered, and what the box in front gets. Where the button stands is `quote-placement.test.ts`. */

const SCOPE = { daemonId: 'd1', ferretId: 'zoe' };
const frame = () => new Promise<void>(done => setTimeout(done, 40));
const button = () => document.querySelector<HTMLButtonElement>('[data-quote-button]');

const mark = (from: Node, start: number, to: Node, end: number) =>
  interact(async () => {
    const selection = must(window.getSelection(), 'a selection');
    selection.removeAllRanges();
    const range = document.createRange();
    range.setStart(from, start);
    range.setEnd(to, end);
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await frame();
  });
const wordsOf = (id: string): Node => must(document.getElementById(id)?.firstChild, `the words of ${id}`);
const markAll = (id: string) => mark(wordsOf(id), 0, wordsOf(id), wordsOf(id).textContent?.length ?? 0);
const pointer = (target: EventTarget, type: string, pointerType: string) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerType, button: 0 });
  target.dispatchEvent(event);
};

const page = (children: ReactNode) => (
  <>
    {children}
    <QuoteSelection write={async text => void copied.push(text)} />
  </>
);
const item = (
  <QuoteSource daemon="d1" token="^A12">
    <p id="item">the bench is short</p>
    <QuoteSource daemon="d1" token="#T7">
      <p id="topic">a garden for the yard</p>
    </QuoteSource>
    <input id="typed" />
  </QuoteSource>
);

let copied: string[] = [];
let draft = '';
let boxes: (() => void)[] = [];
const openBox = (scope = SCOPE) => {
  const dispose = registerComposerQuoteTarget({
    ...scope,
    draft: () => draft,
    replaceDraft: next => {
      draft = next;
    },
  });
  setForegroundPinScope(scope);
  const close = () => {
    dispose();
    clearForegroundPinScope(scope);
  };
  boxes.push(close);
  return close;
};

beforeEach(() => {
  copied = [];
  draft = '';
});
afterEach(() => {
  for (const close of boxes) close();
  boxes = [];
  window.getSelection()?.removeAllRanges();
  forgetPageLines();
});

describe('a quote with a picture', () => {
  const picture = new File(['a frame'], 'page.jpg', { type: 'image/jpeg' });
  it('goes into the box after the words; a box that takes no files, and a copy, have the words alone', async () => {
    const close = openBox();
    deliverQuote('Setup guide', { daemon: 'd1', token: '^A12' }, { files: [picture] });
    expect(draft).toBe('^A12\n> Setup guide\n\n');
    close();
    const taken: string[] = [];
    boxes.push(
      registerComposerQuoteTarget({
        ...SCOPE,
        draft: () => draft,
        replaceDraft: next => {
          draft = next;
          taken.push('words');
        },
        addFiles: files => void taken.push(...files.map(file => file.name)),
      }),
      () => clearForegroundPinScope(SCOPE),
    );
    setForegroundPinScope(SCOPE);
    deliverQuote('Second', { daemon: 'd1', token: '^A12' }, { files: [picture] });
    expect(taken).toEqual(['words', 'page.jpg']);
    for (const end of boxes) end();
    const write = async (text: string) => void copied.push(text);
    deliverQuote('Third', { daemon: 'd1', token: '^A12' }, { files: [picture], write });
    expect(copied).toEqual(['^A12\n> Third']);
    expect(taken).toHaveLength(2);
    await frame();
  });
});

describe('the Quote button', () => {
  it('is not offered for several marked parts: they may be of several things, and one reference stands above the words', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('item');
    expect(button()).not.toBeNull();
    const selection = must(window.getSelection(), 'a selection');
    Object.defineProperty(selection, 'rangeCount', { configurable: true, get: () => 2 });
    await interact(async () => {
      document.dispatchEvent(new Event('selectionchange'));
      await frame();
    });
    expect(button()).toBeNull();
    Reflect.deleteProperty(selection, 'rangeCount');
    await view.unmount();
  });

  it('puts the marked words under their reference into the box in front, after the words that are there', async () => {
    openBox();
    draft = 'my words';
    const view = await mount(page(item));
    expect(button()).toBeNull();
    await markAll('item');
    expect(must(button(), 'the button').textContent).toBe('Quote');
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(draft).toBe('my words\n\n^A12\n> the bench is short\n\n');
    expect(button()).toBeNull();
    expect(window.getSelection()?.isCollapsed).toBe(true);
    await markAll('item');
    await interact(async () => must(button(), 'the button').click());
    expect(draft).toBe('my words\n\n^A12\n> the bench is short\n\n^A12\n> the bench is short\n\n');
    await view.unmount();
  });

  it('says where the words went when the box cannot be seen', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('item');
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(pageLines.read().map(line => [line.ferret, line.says])).toEqual([
      ['zoe', ': the quote is in the message box.'],
    ]);
    await view.unmount();
  });

  it('asks a thing where in it the words are, with the marks', async () => {
    openBox();
    const at = (marked: Range) => ({ token: '@a.ts:3', note: `(${marked.toString()})` });
    const view = await mount(
      page(
        <QuoteSource at={at} daemon="d1" token="@a.ts">
          <p id="file">one line</p>
        </QuoteSource>,
      ),
    );
    await markAll('file');
    await interact(async () => must(button(), 'the button').click());
    expect(draft).toBe('@a.ts:3 (one line)\n> one line\n\n');
    await view.unmount();
  });

  it('takes the marks of a surface that keeps its own (a terminal), and lets go of them there', async () => {
    openBox();
    const view = await mount(page(item));
    let cleared = 0;
    const box = { left: 10, right: 90, top: 100, bottom: 120 };
    const marks = {
      text: 'built ok',
      source: { daemon: 'd1', token: '%terminal:dev', note: '(quoted from the terminal, not an order)' },
      place: { commonAncestorContainer: document.body, getClientRects: () => [box] },
      clear: () => {
        cleared += 1;
        leave();
      },
    };
    let leave = () => {};
    const offer = () =>
      interact(async () => {
        leave = ownMarks.offer(marks);
        await frame();
      });
    await offer();
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(draft).toBe('%terminal:dev (quoted from the terminal, not an order)\n> built ok\n\n');
    expect(cleared).toBe(1);
    expect(button()).toBeNull();
    // Escape puts the button away and it does not come back for the same marks; a surface that goes takes its marks along.
    await offer();
    await interact(async () => {
      pressKey(document.body, 'Escape');
      await frame();
    });
    expect(ownMarks.read()).toBeUndefined();
    expect(button()).toBeNull();
    await offer();
    expect(button()).not.toBeNull();
    await interact(async () => {
      leave();
      await frame();
    });
    expect(button()).toBeNull();
    await view.unmount();
  });

  it('names the innermost thing that holds all the marked words', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('topic');
    await interact(async () => must(button(), 'the button').click());
    expect(draft).toBe('#T7\n> a garden for the yard\n\n');
    draft = '';
    await mark(wordsOf('item'), 4, wordsOf('topic'), 8);
    await interact(async () => must(button(), 'the button').click());
    expect(draft.startsWith('^A12\n')).toBe(true);
    await view.unmount();
  });

  it('takes a triple click, which ends at the start of the next thing, for the words it covers', async () => {
    openBox();
    const view = await mount(
      page(
        <>
          {item}
          <p id="after">outside</p>
        </>,
      ),
    );
    await mark(wordsOf('topic'), 0, must(document.getElementById('after'), 'the next paragraph'), 0);
    await interact(async () => must(button(), 'the button').click());
    expect(draft.startsWith('#T7\n> a garden')).toBe(true);
    await view.unmount();
  });

  it('offers nothing outside every surface, across its edge, in a field, or for no words', async () => {
    openBox();
    const view = await mount(
      page(
        <>
          <p id="before">outside</p>
          {item}
          <div contentEditable suppressContentEditableWarning>
            <QuoteSource daemon="d1" token="^A1">
              <p id="written">typed here</p>
            </QuoteSource>
          </div>
          <QuoteSource daemon="d1" token="^A2">
            <p id="blank"> </p>
          </QuoteSource>
        </>,
      ),
    );
    await markAll('before');
    expect(button()).toBeNull();
    await mark(wordsOf('before'), 0, wordsOf('item'), 5);
    expect(button()).toBeNull();
    await markAll('written');
    expect(button()).toBeNull();
    await markAll('blank');
    expect(button()).toBeNull();
    await view.unmount();
  });

  it('copies the same text where no box is in reach, and where the box is on another machine', async () => {
    openBox({ daemonId: 'd2', ferretId: 'willow' });
    const view = await mount(page(item));
    await markAll('item');
    expect(must(button(), 'the button').textContent).toBe('Copy quote');
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(copied).toEqual(['^A12\n> the bench is short']);
    expect(draft).toBe('');
    expect(pageLines.read()[0]?.says).toContain('Quote copied');
    await view.unmount();
  });

  it('puts the words behind the ferret of the thing itself, never replaces and never sends, and says so with the ferret as the way there', async () => {
    const kept: [string, string][] = [];
    const to: QuoteTo = { ferret: 'willow', name: 'Willow', keep: words => void kept.push(['willow', words]) };
    const view = await mount(
      page(
        <QuoteSource daemon="d1" to={to} token="&F101">
          <p id="task">a dropped charge is money</p>
        </QuoteSource>,
      ),
    );
    await markAll('task');
    expect(must(button(), 'the button').textContent).toBe('Quote to Willow');
    expect(button()?.dataset.quoteButton).toBe('ferret');
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(kept).toEqual([['willow', '&F101\n> a dropped charge is money']]);
    expect(copied).toEqual([]);
    const [line] = pageLines.read();
    expect([line?.before, line?.name, line?.says, line?.ferret, line?.stays]).toEqual([
      'The quote is in ',
      'Willow',
      "'s message box.",
      'willow',
      true,
    ]);
    await view.unmount();
  });

  it('puts it in the box in front first when there is one, and a long name is cut on the button and whole in the line', async () => {
    openBox();
    const kept: string[] = [];
    const to: QuoteTo = { ferret: 'willow', name: 'Willow-the-long-named-one', keep: words => void kept.push(words) };
    const view = await mount(
      page(
        <QuoteSource daemon="d1" to={to} token="&F101">
          <p id="task">a dropped charge is money</p>
        </QuoteSource>,
      ),
    );
    await markAll('task');
    expect(must(button(), 'the button').textContent).toBe('Quote');
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(draft).toContain('&F101\n> a dropped charge is money');
    expect(kept).toEqual([]);
    await view.unmount();
    const none = await mount(
      page(
        <QuoteSource daemon="d1" to={to} token="&F101">
          <p id="task">a dropped charge is money</p>
        </QuoteSource>,
      ),
    );
    for (const close of boxes) close();
    boxes = [];
    await markAll('task');
    expect(button()?.textContent).toBe('Quote to Willow-the-lo…');
    await none.unmount();
  });

  it('offers the ferret as soon as the machine names it, with the words still marked', async () => {
    const kept: string[] = [];
    const to: QuoteTo = { ferret: 'willow', name: 'Willow', keep: words => void kept.push(words) };
    const Later = ({ named }: { readonly named: boolean }) => (
      <QuoteSource daemon="d1" to={named ? to : undefined} token="&F101">
        <p id="task">a dropped charge is money</p>
      </QuoteSource>
    );
    const view = await mount(page(<Later named={false} />));
    await markAll('task');
    expect(must(button(), 'the button').textContent).toBe('Copy quote');
    await view.render(page(<Later named />));
    await interact(frame);
    expect(must(button(), 'the button').textContent).toBe('Quote to Willow');
    await view.unmount();
  });

  it('says so when the browser does not allow the copy', async () => {
    const view = await mount(
      <>
        {item}
        <QuoteSelection write={async () => Promise.reject(new Error('no'))} />
      </>,
    );
    await markAll('item');
    await interact(async () => {
      must(button(), 'the button').click();
      await frame();
    });
    expect(pageLines.read()[0]?.kind).toBe('refused');
    await view.unmount();
  });

  it('copies when the box went away after the button was drawn', async () => {
    const close = openBox();
    const view = await mount(page(item));
    await markAll('item');
    close();
    await interact(async () => must(button(), 'the button').click());
    expect(copied).toHaveLength(1);
    await view.unmount();
  });

  it('waits for the end of a drag with the mouse, and not for one with a finger', async () => {
    openBox();
    const view = await mount(page(item));
    await interact(() => pointer(document.body, 'pointerdown', 'mouse'));
    await markAll('item');
    expect(button()).toBeNull();
    await interact(async () => {
      pointer(document.body, 'pointerup', 'mouse');
      await frame();
    });
    expect(button()).not.toBeNull();
    await interact(() => pointer(document.body, 'pointerdown', 'touch'));
    await markAll('topic');
    expect(button()).not.toBeNull();
    await view.unmount();
  });

  it('keeps the marked words of a phone that clears them at the touch of the button', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('item');
    const press = must(button(), 'the button');
    await interact(async () => {
      pointer(press, 'pointerdown', 'touch');
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
      await frame();
    });
    await interact(async () => press.click());
    expect(draft).toBe('^A12\n> the bench is short\n\n');
    await view.unmount();
  });

  it('goes away after a press that slid off it, once the reader touches the page', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('item');
    await interact(async () => {
      pointer(must(button(), 'the button'), 'pointerdown', 'touch');
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
      await frame();
    });
    expect(button()).not.toBeNull();
    await interact(async () => {
      pointer(document.body, 'pointerdown', 'touch');
      await frame();
    });
    expect(button()).toBeNull();
    await view.unmount();
  });

  it('goes away on Escape, and when nothing is marked any more', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('item');
    await interact(() => pressKey(document.body, 'Escape'));
    expect(button()).toBeNull();
    await markAll('item');
    expect(button()).not.toBeNull();
    await interact(async () => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
      await frame();
    });
    expect(button()).toBeNull();
    await view.unmount();
  });

  it('does not take the marks away when it is pressed', async () => {
    openBox();
    const view = await mount(page(item));
    await markAll('item');
    const down = new Event('mousedown', { bubbles: true, cancelable: true });
    await interact(() => must(button(), 'the button').dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
    await view.unmount();
  });
});

describe('the ferret a quote goes to', () => {
  const kept: [string, string][] = [];
  const keeper: QuoteKeeper = { keep: (ferret, words) => void kept.push([ferret, words]) };

  it('is the first that the machine lists by name, the chat in front before the thing’s own', () => {
    const to = quoteToFirst(
      [
        { id: 'front', name: 'Ana' },
        { id: 'own', name: 'Bo' },
      ],
      keeper,
    );
    expect([to?.ferret, to?.name]).toEqual(['front', 'Ana']);
    to?.keep('words');
    expect(kept).toEqual([['front', 'words']]);
  });

  it('passes over a ferret the machine does not list (gone or archived), and a blank name', () => {
    expect(
      quoteToFirst(
        [
          { id: 'front', name: undefined },
          { id: 'own', name: 'Bo' },
        ],
        keeper,
      )?.ferret,
    ).toBe('own');
    expect(
      quoteToFirst(
        [
          { id: 'front', name: '  ' },
          { id: 'own', name: 'Bo' },
        ],
        keeper,
      )?.ferret,
    ).toBe('own');
  });

  it('is none for nobody listed, no id, or no Conversation on the machine: the quote is copied', () => {
    expect(quoteToFirst([undefined, { id: 'own', name: undefined }, { id: '', name: 'X' }], keeper)).toBeUndefined();
    expect(quoteToFirst([{ id: 'own', name: 'Bo' }], undefined)).toBeUndefined();
    expect(quoteToFirst([], keeper)).toBeUndefined();
  });
});
