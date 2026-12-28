/** Marked words of a drawn page, kept as words and found again. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, must } from '@ferretry/app/testing';
import { findWords, headingOver, wordsAt } from '../../../app/lib/find-words.ts';

ensureDom();

const page = (html: string): HTMLElement => {
  document.body.innerHTML = `<div data-page>${html}</div>`;
  return must(document.querySelector<HTMLElement>('[data-page]'), 'the page');
};
afterEach(() => {
  document.body.innerHTML = '';
});
/** Marks from the first letter of `from` to the last of `to`, each a text of the page. */
const mark = (root: Element, from: string, to: string): Range => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
    if (node.data.includes(from) && range.startContainer === document) range.setStart(node, node.data.indexOf(from));
    if (node.data.includes(to)) range.setEnd(node, node.data.indexOf(to) + to.length);
  }
  return range;
};

describe('the words a comment stands on', () => {
  it('are the words as they are seen, through bold and links, and are found again', () => {
    const root = page('<p>Each bed is watered <b>once</b> a <a href="#">day</a>.</p>');
    const words = wordsAt(root, mark(root, 'watered', 'day'));
    expect(words).toEqual({ quote: 'watered once a day', nth: 0 });
    expect(findWords(root, 'watered once a day')?.toString()).toBe('watered once a day');
  });

  it('are told apart when they stand on the page more than once', () => {
    const root = page('<p>once a day</p><p>and again <i>once a day</i></p>');
    const second = must(root.querySelector('i')?.firstChild, 'the second');
    const range = document.createRange();
    range.selectNodeContents(second);
    expect(wordsAt(root, range)).toEqual({ quote: 'once a day', nth: 1 });
    expect(findWords(root, 'once a day', 1)?.startContainer).toBe(second);
    expect(findWords(root, 'once a day', 2)).toBeNull();
  });

  it('may run over two paragraphs, whatever line breaks the browser gives', () => {
    const root = page('<p>First\n   line.</p><p>Second line.</p>');
    expect(wordsAt(root, mark(root, 'line.', 'Second'))).toEqual({ quote: 'line. Second', nth: 0 });
    expect(findWords(root, 'line.\n\nSecond')?.toString()).toContain('Second');
  });

  it('are never our own numbers beside the text, and never nothing', () => {
    const root = page('<p>Rain <span data-not-words>1</span>counts.</p>');
    expect(findWords(root, 'Rain counts.')).not.toBeNull();
    expect(findWords(root, '1')).toBeNull();
    expect(findWords(root, ' ')).toBeNull();
    const range = document.createRange();
    range.selectNodeContents(must(root.querySelector('span'), 'the number'));
    expect(wordsAt(root, range)).toBeNull();
  });

  it('stand under the last heading above them', () => {
    const root = page('<p>Before.</p><h2>Why</h2><p>Cool hours.</p><h2>When</h2><p>At dawn.</p>');
    expect(headingOver(root, mark(root, 'Cool', 'hours.'))).toBe('Why');
    expect(headingOver(root, mark(root, 'At', 'dawn.'))).toBe('When');
    // They run on under two headings, and begin above both.
    expect(headingOver(root, mark(root, 'Before', 'dawn.'))).toBeNull();
    const whole = document.createRange();
    whole.selectNodeContents(must(root.querySelectorAll('h2')[1], 'the second heading'));
    expect(headingOver(root, whole)).toBe('When');
  });

  it('are not found when the page says something else now', () => {
    expect(findWords(page('<p>Each bed is watered twice.</p>'), 'watered once')).toBeNull();
  });
});
