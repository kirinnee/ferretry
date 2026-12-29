import { afterEach, describe, expect, it } from 'bun:test';
import { type ProseTerm, ShownWhole } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { inShell } from './surface-fixture.tsx';

/**
 * A TEXT WITH A YES BESIDE IT STAYS LETTER FOR LETTER THE SAME WITH WORDS ON IT. A word that is explained is drawn dotted, and its meaning is
 * a tip the reader asks for: the signs of the text that stand on the page, and the page the yes waits for ("shown whole"), do not move.
 */
ensureDom();

const WORDS: readonly ProseTerm[] = [
  { term: 'cache', aliases: ['caches'], meaning: 'work kept for later', from: 'From the project' },
  { term: 'lane', meaning: 'a column of the board', from: 'From the topic' },
];
const TEXTS = [
  'The cache is warm.\n\nA lane per ferret, and the caches stay.',
  '# The cache\n\n- one lane\n- another lane\n\n> the cache again',
];

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const stands = async (text: string, terms: readonly ProseTerm[] | undefined, openTip = false) => {
  let whole: boolean | undefined;
  const mounted = await mount(
    inShell(
      <ShownWhole onShown={shown => (whole = shown)} plain={text} written={text}>
        <HypermediaProse text={text} {...(terms === undefined ? {} : { terms })} />
      </ShownWhole>,
    ) as never,
  );
  view = mounted;
  await settleUntil(() => whole === true, 'the text stands', interact);
  if (openTip) {
    await interact(() => (mounted.container.querySelector('button.glossary-term') as HTMLButtonElement).click());
    await interact(() => new Promise(done => setTimeout(done, 50)));
  }
  const shown = {
    whole,
    kind: mounted.container.querySelector('[data-shown-whole]')?.getAttribute('data-shown-whole'),
    letters: (mounted.container.textContent ?? '').replace(/\s+/gu, ''),
  };
  await view.unmount();
  view = undefined;
  return shown;
};

describe('a text with a yes beside it, with words on it', () => {
  for (const text of TEXTS)
    it(`draws the same letters and is shown whole just the same: ${JSON.stringify(text.slice(0, 24))}`, async () => {
      const plain = await stands(text, undefined);
      const explained = await stands(text, WORDS);
      expect(explained).toEqual(plain);
      expect(plain.kind).toBe('page');
    });

  it('stays shown whole while a reader has the meaning of a word open', async () => {
    const text = TEXTS[0] as string;
    const open = await stands(text, WORDS, true);
    const plain = await stands(text, undefined);
    // The meaning on show is not of the text: the letters of the page are the text's own, and it stays a page.
    expect({ whole: open.whole, kind: open.kind }).toEqual({ whole: plain.whole, kind: plain.kind });
    expect(plain.kind).toBe('page');
  });
});
