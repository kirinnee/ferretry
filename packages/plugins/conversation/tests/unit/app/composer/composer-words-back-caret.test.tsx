/**
 * THE WORDS A REFUSED SEND GIVES BACK STAND WITH THE CARET BEHIND THEM (the quote-bar walk, Dec 31: a refused send put the words back with the
 * caret in FRONT, so what was typed next landed before the person's own: "# a big heading> a quoted line"). Behind the last letter, as for every
 * other programmatic edit; words typed meanwhile stay, and the caret goes behind them all.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ReactTestRenderer } from 'react-test-renderer';
import { Composer } from '../../../../app/composer/composer.tsx';
import { composerQuoteTarget } from '@ferretry/app';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { giveWordsBack } from '../../../../app/composer/instant-send.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { writeMdComposePref } from '@ferretry/app';
import { ensureDom } from '@ferretry/app/testing';
ensureDom();
import { render, run } from '@ferretry/app/testing';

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
const api = { send: async () => ({}) as never };

/** A textarea that mirrors the controlled value and records every caret placement. */
const mount = (stored: string) => {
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
  view = render(<Composer api={api} connectionLive daemon={daemon} draftStore={store} ferretId="back" />, {
    createNodeMock: node => (node.type === 'textarea' ? element : null),
  });
  renderers.push(view);
  return { view, store, scope, carets };
};

const shown = (view: ReactTestRenderer): string => String(view.root.findByType('textarea').props.value);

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
  const key = (view: ReactTestRenderer, value: string): void => {
    const at = { value, selectionStart: value.length, selectionEnd: value.length };
    view.root.findByType('textarea').props.onChange({ currentTarget: at, target: at });
  };

  for (const drawn of [true, false])
    test(`the box is ${drawn ? '' : 'NOT '}drawn between the two: no word is lost, in the box or in the saved draft`, async () => {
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
      await new Promise(done => setTimeout(done, 1_500));
      expect(shown(view)).toBe('first words\nand thenx');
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
});

describe('words that replace the box, or empty it, before a key', () => {
  const key = (view: ReactTestRenderer, value: string): void => {
    const at = { value, selectionStart: value.length, selectionEnd: value.length };
    view.root.findByType('textarea').props.onChange({ currentTarget: at, target: at });
  };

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
