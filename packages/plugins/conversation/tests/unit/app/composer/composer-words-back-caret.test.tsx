/**
 * THE WORDS A REFUSED SEND GIVES BACK, AND WORDS WRITTEN INTO THE BOX FROM OUTSIDE, MEET THE NEXT KEY (the quote-bar walk, Dec 31). The caret stands
 * behind them (it stood in front, so the next words landed before the person's own: "# a big heading> a quoted line"). A key typed before the box has
 * drawn them lands with them and never over them (it threw them away, from the box and from the saved draft). Send, Vim and the other keys that edit
 * from the draft of the last drawing never work on a draft that is about to change under them.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ReactTestRenderer } from 'react-test-renderer';
import { Composer, type ComposerProps } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { giveWordsBack } from '../../../../app/composer/instant-send.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { composerQuoteTarget, writeMdComposePref } from '@ferretry/app';
import { ensureDom } from '@ferretry/app/testing';
ensureDom();
import { render, run, runAsync } from '@ferretry/app/testing';

beforeEach(() => writeMdComposePref('off'));
afterEach(() => writeMdComposePref('on'));

const renderers: ReactTestRenderer[] = [];
afterEach(() => {
  run(() => {
    for (const renderer of renderers.splice(0)) renderer.unmount();
  });
});

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const daemon = daemonConnection('calm');

/** A textarea that mirrors the controlled value and records every caret placement. */
const mount = (stored: string, props: Partial<ComposerProps> = {}) => {
  const store = new DaemonDraftStore(new MemoryStorage());
  const scope = daemonFerretScope(daemon, 'back');
  if (stored !== '') store.save(scope, stored);
  const carets: Array<readonly [number, number]> = [];
  let view: ReactTestRenderer | undefined;
  const element = {
    get value(): string {
      return view === undefined ? '' : String(view.root.findByType('textarea').props.value);
    },
    selectionStart: 0,
    selectionEnd: 0,
    style: {},
    focus: () => undefined,
    setSelectionRange(start: number, end: number): void {
      carets.push([start, end]);
    },
  };
  view = render(
    <Composer
      api={{ send: async () => ({}) as never }}
      connectionLive
      daemon={daemon}
      draftStore={store}
      ferretId="back"
      {...props}
    />,
    { createNodeMock: node => (node.type === 'textarea' ? element : null) },
  );
  renderers.push(view);
  return { view, store, scope, carets };
};

const shown = (view: ReactTestRenderer): string => String(view.root.findByType('textarea').props.value);
/** A key: the field arrives with the text it still shows plus the letter. */
const key = (view: ReactTestRenderer, value: string): void => {
  const at = { value, selectionStart: value.length, selectionEnd: value.length };
  view.root.findByType('textarea').props.onChange({ currentTarget: at, target: at });
};

describe('the words a refused send gave back', () => {
  test('come back into an empty box with the caret behind them', () => {
    const { view, store, scope, carets } = mount('');
    run(() => {
      giveWordsBack(store, scope, '> a quoted line');
    });
    expect(shown(view)).toBe('> a quoted line');
    expect(carets.at(-1)).toEqual([15, 15]);
  });

  test('come back in front of what was typed since, and the caret goes behind it all', () => {
    const { view, store, scope, carets } = mount('and then this');
    run(() => {
      giveWordsBack(store, scope, 'first words');
    });
    expect(shown(view)).toBe('first words\nand then this');
    expect(carets.at(-1)).toEqual([25, 25]);
  });
});

describe('a key beside the words that come back', () => {
  for (const drawn of [true, false])
    test(`the box is ${drawn ? '' : 'NOT '}drawn between the two: no word is lost, in the box or in the saved draft`, () => {
      const { view, store, scope } = mount('and then');
      if (drawn) {
        run(() => {
          giveWordsBack(store, scope, 'first words');
        });
        run(() => key(view, `${shown(view)}x`));
      } else
        run(() => {
          giveWordsBack(store, scope, 'first words');
          // The key arrives with the text the field still SHOWS, plus its letter.
          key(view, 'and thenx');
        });
      expect(shown(view)).toBe('first words\nand thenx');
      // The saved draft follows the box: read as the box leaves, so no clock is waited for.
      run(() => view.unmount());
      expect(store.load(scope)).toBe('first words\nand thenx');
    });

  test('several keys before the box is drawn all land, in order, behind the shown text', () => {
    const { view, store, scope, carets } = mount('and then');
    run(() => {
      giveWordsBack(store, scope, 'first words');
      key(view, 'and thenx');
      key(view, 'and thenxy');
    });
    expect(shown(view)).toBe('first words\nand thenxy');
    expect(carets.at(-1)).toEqual([22, 22]);
  });

  for (const [stored, words, typed, wanted] of [
    ['c', 'please check', 'ch', 'please check\nch'],
    ['t', 'then go home', 'th', 'then go home\nth'],
    ['a', 'what a day', 'an', 'what a day\nan'],
    ['go', 'go on, then go home', 'go n', 'go on, then go home\ngo n'],
  ] as const)
    test(`a short text in the box ("${stored}") does not take the key into the words (${words})`, () => {
      const { view, store, scope } = mount(stored);
      run(() => {
        giveWordsBack(store, scope, words);
        key(view, typed);
      });
      expect(shown(view)).toBe(wanted);
    });

  test('a write taken back before it is drawn leaves no note: a key much later does not bring its words back', () => {
    const { view, store, scope } = mount('');
    run(() => {
      giveWordsBack(store, scope, 'first words');
      composerQuoteTarget(scope)?.replaceDraft('');
    });
    run(() => key(view, 'x'));
    expect(shown(view)).toBe('x');
  });
});

describe('words that replace the box, or empty it, before a key', () => {
  test('a recalled message that replaces a half-typed box stays, and the key goes behind it', () => {
    const { view, scope } = mount('half typed');
    run(() => {
      composerQuoteTarget(scope)?.replaceDraft('the recalled message');
      key(view, 'half typedx');
    });
    expect(shown(view)).toBe('the recalled messagex');
  });

  test('a send that empties the box does not bring the sent words back with the next key', () => {
    const { view, scope } = mount('hello there');
    run(() => {
      composerQuoteTarget(scope)?.replaceDraft('');
      key(view, 'hello therex');
    });
    expect(shown(view)).toBe('x');
  });

  test('a phone keyboard that rewrites the last word lands as one edit inside the written words', () => {
    const { view, store, scope } = mount('and teh');
    run(() => {
      giveWordsBack(store, scope, 'first words');
      key(view, 'and the ');
    });
    expect(shown(view)).toBe('first words\nand the ');
  });
});

describe('the note of the last write', () => {
  test('is taken away at every draw: a write and a key that give the text drawn before leave no note, and Send comes back', async () => {
    const sent: string[] = [];
    const { view, scope } = mount('hello', {
      api: {
        send: async (...args: unknown[]) => {
          sent.push(JSON.stringify(args));
          return {} as never;
        },
      } as never,
    });
    run(() => {
      composerQuoteTarget(scope)?.replaceDraft('hell');
      key(view, 'helloo');
    });
    expect(shown(view)).toBe('hello');
    const el = { value: 'hello', selectionStart: 5, selectionEnd: 5, setSelectionRange() {}, focus() {} };
    await runAsync(async () => {
      view.root.findByType('textarea').props.onKeyDown({
        key: 'Enter',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: el,
        preventDefault() {},
      });
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('hello');
  });
});

describe('the other presses in that moment', () => {
  test('Send sends BOTH texts once the box has the words back: nothing is lost', async () => {
    const sent: string[] = [];
    const { view, store, scope } = mount('and then', {
      api: {
        send: async (...args: unknown[]) => {
          sent.push(JSON.stringify(args));
          return {} as never;
        },
      } as never,
    });
    await runAsync(async () => {
      giveWordsBack(store, scope, 'first words');
      view.root.findByType('form').props.onSubmit({ preventDefault() {} });
    });
    await runAsync(async () => undefined);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('first words');
    expect(sent[0]).toContain('and then');
  });

  test('a Vim key is not taken on the draft of the last drawing: the written words stay', () => {
    const { view, store, scope } = mount('and then', { vimMode: true });
    const el = { value: 'and then', selectionStart: 8, selectionEnd: 8, setSelectionRange() {}, focus() {} };
    const event = (name: string) => ({
      key: name,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      nativeEvent: { isComposing: false },
      currentTarget: el,
      preventDefault() {},
    });
    run(() => view.root.findByType('textarea').props.onKeyDown(event('Escape')));
    run(() => {
      giveWordsBack(store, scope, 'first words');
      view.root.findByType('textarea').props.onKeyDown(event('x'));
    });
    expect(shown(view)).toBe('first words\nand then');
  });
});
