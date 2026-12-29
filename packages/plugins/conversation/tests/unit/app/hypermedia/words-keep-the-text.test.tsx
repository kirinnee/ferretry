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
  '## The cache\n\n- one lane\n- another lane, with `cache` in code\n\n> the cache again',
  'See [the cache](https://example.com/cache) and the lane.\n\n| a | b |\n|---|---|\n| cache | lane |',
];

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const stands = async (text: string, terms: readonly ProseTerm[] | undefined) => {
  let whole: boolean | undefined;
  view = await mount(
    inShell(
      <ShownWhole onShown={shown => (whole = shown)} plain={text} written={text}>
        <HypermediaProse text={text} {...(terms === undefined ? {} : { terms })} />
      </ShownWhole>,
    ) as never,
  );
  await settleUntil(() => whole !== undefined && document.body.textContent !== '', 'the text stands', interact);
  const shown = {
    whole,
    kind: view.container.querySelector('[data-shown-whole]')?.getAttribute('data-shown-whole'),
    letters: (view.container.textContent ?? '').replace(/\s+/gu, ''),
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
});
