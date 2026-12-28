import { afterEach, describe, expect, it } from 'bun:test';
import { diffView } from '@ferretry/app/diff';
import { settleUntil, WithViewPlace } from '@ferretry/app/testing';
import { diffLinesMarked, fileQuoteAt, FileQuote, linesMarked } from '../../../../app/features/files/file-quote.tsx';
import { parseUnifiedDiff } from '../../../../app/features/files/files-model.ts';
import { DiffBody, FileBody } from '../../../../app/features/files/files-views.tsx';
import { interact, type Mounted, mount, must } from '../support/dom.ts';

/** WORDS MARKED IN A FILE: which lines they are, counted in the real drawing of a file and of a diff. */

const CONTENT = 'alpha one\nbeta two\n\n\nepsilon five\nzeta six\n';
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const place = (node: Element, at: number): [Node, number] => {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
    const size = text.textContent?.length ?? 0;
    if (left <= size) return [text, left];
    left -= size;
  }
  throw new Error('past the end');
};
const rangeOf = (from: [Node, number], to: [Node, number]): Range => {
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return range;
};
const drawFile = async (path = 'src/a.ts', content = CONTENT): Promise<HTMLElement> => {
  view = await mount(
    <WithViewPlace place={{ daemon: 'garden', machine: 'Garden' } as never}>
      <FileQuote path={path}>
        <FileBody file={{ path, size: content.length, content }} path={path} />
      </FileQuote>
    </WithViewPlace>,
  );
  return view.container;
};
const pre = async (path?: string): Promise<Element> =>
  must((await drawFile(path)).querySelector('.kt-fs-pre'), 'the code');
const words = (node: Element, text: string, until = text): Range => {
  const all = node.textContent ?? '';
  return rangeOf(place(node, all.indexOf(text)), place(node, all.indexOf(until) + until.length));
};

describe('the lines of marked code', () => {
  it('one line, and a run of lines, however the highlighter cut the text', async () => {
    for (const path of ['notes.txt', 'src/a.ts']) {
      const code = await pre(path);
      if (path.endsWith('.ts'))
        await settleUntil(() => code.isConnected && (code.textContent ?? '') === CONTENT, 'the code', interact);
      const now = must(view?.container.querySelector('.kt-fs-pre'), 'the code now');
      expect(linesMarked(words(now, 'beta'))).toEqual({ line: 2, endLine: 2 });
      expect(linesMarked(words(now, 'two', 'zeta'))).toEqual({ line: 2, endLine: 6 });
      await view?.unmount();
    }
  });

  it('empty lines at either end are not counted: a triple click ends at the start of the next line', async () => {
    const code = await pre('notes.txt');
    const next = CONTENT.indexOf('beta');
    expect(linesMarked(rangeOf(place(code, 0), place(code, next)))).toEqual({ line: 1, endLine: 1 });
    const blank = CONTENT.indexOf('two') + 4;
    expect(linesMarked(rangeOf(place(code, blank), place(code, CONTENT.indexOf('five') + 4)))).toEqual({
      line: 5,
      endLine: 5,
    });
    expect(linesMarked(rangeOf(place(code, blank), place(code, blank + 1)))).toBeUndefined();
  });

  it('a mark that starts above the code or ends under it counts the code it covers', async () => {
    const root = await drawFile('notes.txt');
    const range = document.createRange();
    range.selectNodeContents(root);
    expect(linesMarked(range)).toEqual({ line: 1, endLine: 6 });
  });

  it('no code, no lines', async () => {
    view = await mount(<p>words of a page</p>);
    const range = document.createRange();
    range.selectNodeContents(view.container);
    expect(linesMarked(range)).toBeUndefined();
    expect(fileQuoteAt('README.md', range)).toEqual({ token: '@README.md' });
  });
});

describe('the lines of a marked diff', () => {
  const diff = ['@@ -10,3 +10,4 @@', ' kept ten', '-old eleven', '+new eleven', '+new twelve', ' kept thirteen'].join(
    '\n',
  );
  const rows = async (): Promise<Element> => {
    view = await mount(
      <FileQuote path="src/a.ts">
        <DiffBody parsed={parseUnifiedDiff(diff)} path="src/a.ts" />
      </FileQuote>,
    );
    return must(view.container.querySelector('.kt-fs-diff'), 'the diff');
  };
  const text = (root: Element, said: string): Element =>
    must(
      [...root.querySelectorAll('[data-diff-text]')].find(each => each.textContent === said),
      said,
    );
  const between = (root: Element, from: string, to: string): Range =>
    rangeOf(place(text(root, from), 0), place(text(root, to), to.length));

  it('names the lines as they are in the file now', async () => {
    const root = await rows();
    expect(diffLinesMarked(between(root, 'new twelve', 'new twelve'))).toEqual({ line: 12, endLine: 12 });
    expect(fileQuoteAt('src/a.ts', between(root, 'kept ten', 'kept thirteen'))).toEqual({ token: '@src/a.ts:10-13' });
  });

  it('the same with lines that run on, and in two halves, where a line that stayed has two numbers', async () => {
    for (const choice of [{ wrap: false }, { split: true, wrap: true }]) {
      await interact(() => diffView.set(choice));
      const root = await rows();
      expect(diffLinesMarked(between(root, 'new twelve', 'new twelve'))).toEqual({ line: 12, endLine: 12 });
      const [first] = [...root.querySelectorAll('[data-diff-text]')].filter(
        each => each.textContent === 'kept thirteen',
      );
      const kept = must(first, 'kept thirteen');
      expect(diffLinesMarked(rangeOf(place(kept, 0), place(kept, 4)))).toEqual({ line: 13, endLine: 13 });
      await view?.unmount();
      view = null;
    }
    diffView.forget();
  });

  it('a line that is gone has no number in the file: it says so', async () => {
    const root = await rows();
    expect(fileQuoteAt('src/a.ts', between(root, 'old eleven', 'old eleven'))).toEqual({
      token: '@src/a.ts',
      note: '(deleted lines)',
    });
  });
});
