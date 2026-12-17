import { describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { clearTermMarks, markTerms } from '../../../app/views/detail/term-marks.ts';

ensureDom();

/**
 * THE GLOSSARY IS MARKED ON WHAT IS DRAWN, never in the source: a term is the first use in the PROSE under a root, and
 * code, links, buttons, Durian parts and the tip are left alone. A text node is split, not replaced, and every mark can be
 * taken back.
 */

const term = (word: string) => ({ term: word, meaning: `what ${word} means` });
/** A root holding `html` inside the Work renderer's own box, as a task's prose is drawn. */
const rootOf = (html: string, inProse = true): HTMLElement => {
  const root = document.createElement('div');
  root.innerHTML = inProse ? `<div class="fy-work-prose">${html}</div>` : html;
  document.body.append(root);
  return root;
};
const marks = (root: Element): string[] =>
  [...root.querySelectorAll('a[href^="#fy-term-"]')].map(a => `${a.getAttribute('href')}:${a.textContent}`);

describe('markTerms', () => {
  it('marks the first use of each term in reading order, once, and leaves the words as they were', () => {
    const root = rootOf('<p>Upgrade the cache. The cache is a Terminal thing.</p><p>Another cache.</p>');
    const before = root.textContent;
    markTerms(root, [term('cache'), term('terminal')]);
    expect(marks(root)).toEqual(['#fy-term-0:cache', '#fy-term-1:Terminal']);
    expect(root.textContent).toBe(before);
    expect(root.querySelectorAll('a').length).toBe(2);
  });

  it('reads a plural and a case, never half a word', () => {
    const root = rootOf('<p>The cachet is nice; the Caches hum.</p>');
    markTerms(root, [term('cache')]);
    expect(marks(root)).toEqual(['#fy-term-0:Caches']);
  });

  it('marks nothing in code, a code block, a link, a button, a Durian part or the tip', () => {
    const root = rootOf(
      [
        '<pre><code>$ echo cache</code></pre>',
        '<p><code>cache</code> <a href="/x">cache</a> <button>cache</button> <kbd>cache</kbd></p>',
        '<div data-dh-part="terminal">cache</div>',
        '<div class="fy-term-tip">cache</div>',
        '<p>   </p>',
      ].join(''),
    );
    markTerms(root, [term('cache')]);
    expect(marks(root)).toEqual([]);
    expect(root.querySelectorAll('a').length).toBe(1);
  });

  it('marks only inside the task’s own prose: never a heading, a badge, a label, the Terms table or the changed-since view', () => {
    const root = rootOf(
      [
        '<h3>How to test</h3><span class="badge">test</span>',
        '<section data-section="terms"><table><tr><th>test</th><td><div class="fy-work-prose">a test</div></td></tr></table></section>',
        '<div data-work-changed=""><div class="fy-work-prose">the old test</div></div>',
        '<div class="fy-work-prose"><p>Write a test.</p></div>',
      ].join(''),
      false,
    );
    markTerms(root, [term('test')]);
    expect(marks(root)).toEqual(['#fy-term-0:test']);
    expect(root.querySelector('.fy-work-prose p a')?.textContent).toBe('test');
    expect(root.querySelectorAll('a').length).toBe(1);
  });

  it('ignores a blank term and a term that is not there', () => {
    const root = rootOf('<p>nothing to see</p>');
    markTerms(root, [term('  '), term('absent')]);
    expect(marks(root)).toEqual([]);
    expect(root.innerHTML).toBe('<div class="fy-work-prose"><p>nothing to see</p></div>');
  });

  it('never marks inside a mark it made (a term that contains another)', () => {
    const root = rootOf('<p>the build cache</p>');
    markTerms(root, [term('build cache'), term('cache')]);
    expect(marks(root)).toEqual(['#fy-term-0:build cache']);
  });

  it('can mark a later term that sits before an earlier one, and a second term in the same text', () => {
    const root = rootOf('<p>alpha beta gamma</p>');
    markTerms(root, [term('gamma'), term('alpha'), term('beta')]);
    expect(marks(root)).toEqual(['#fy-term-1:alpha', '#fy-term-2:beta', '#fy-term-0:gamma']);
    expect(root.textContent).toBe('alpha beta gamma');
  });

  it('marks again from scratch, clearing what it made before', () => {
    const root = rootOf('<p>the cache and the log</p>');
    markTerms(root, [term('cache')]);
    markTerms(root, [term('log')]);
    expect(marks(root)).toEqual(['#fy-term-0:log']);
    expect(root.querySelector('p')?.textContent).toBe('the cache and the log');
  });
});

describe('clearTermMarks', () => {
  it('puts the renderer’s own text node back as it was', () => {
    const root = rootOf('<p>alpha beta gamma</p>');
    const original = root.querySelector('p')?.firstChild as Text;
    markTerms(root, [term('gamma'), term('alpha'), term('beta')]);
    clearTermMarks(root);
    expect(root.innerHTML).toBe('<div class="fy-work-prose"><p>alpha beta gamma</p></div>');
    // The renderer's node itself is still the paragraph's text, so its own later updates still land.
    expect(root.querySelector('p')?.firstChild).toBe(original);
    expect(original.data).toBe('alpha beta gamma');
  });

  it('keeps what the renderer wrote meanwhile, and takes away only what it added', () => {
    const root = rootOf('<p>the cache is warm</p>');
    const original = root.querySelector('p')?.firstChild as Text;
    markTerms(root, [term('cache')]);
    // The renderer rewrites its own node (its update lands on the node it made).
    original.data = 'a new text';
    clearTermMarks(root);
    expect(root.querySelector('p')?.textContent).toBe('a new text');
    expect(root.querySelector('a')).toBeNull();
  });

  it('does nothing for a root that was never marked', () => {
    const root = rootOf('<p>plain</p>');
    clearTermMarks(root);
    expect(root.innerHTML).toBe('<div class="fy-work-prose"><p>plain</p></div>');
  });
});
