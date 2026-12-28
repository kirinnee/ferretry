import { afterEach, beforeEach, expect, it } from 'bun:test';
import { composerQuoteTarget, draftWithQuote, sourcedQuote, writeMdComposePref } from '@ferretry/app';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { Composer, type ComposerProps } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';

/** THE CHIPS ABOVE THE BOX: two quotes of one item carry the same reference, so each chip says its quote's first words. */
const laptop = daemonConnection('daemon/laptop');
let view: Mounted | null = null;
beforeEach(() => writeMdComposePref('off'));
afterEach(async () => {
  await view?.unmount();
  view = null;
  writeMdComposePref('on');
});

it('says the first words of each quote, and nothing beside a reference that heads none', async () => {
  const values = new Map<string, string>();
  const storage: DraftStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
  view = await mount(
    <Composer
      api={{ send: async () => undefined } as unknown as ComposerProps['api']}
      daemon={laptop}
      draftStore={new DaemonDraftStore(storage)}
      ferretId="zoe"
    />,
  );
  const { container } = view;
  const target = must(composerQuoteTarget(daemonFerretScope(laptop, 'zoe')), 'the box');
  const one = draftWithQuote('', sourcedQuote('the bench is short', { token: '^A1' }));
  await interact(() => target.replaceDraft(`${draftWithQuote(one, sourcedQuote('a gate', { token: '^A1' }))}and ^A1?`));
  const chips = [...container.querySelectorAll('[data-composer-reference]')].map(chip => [
    chip.getAttribute('data-composer-reference'),
    chip.querySelector('[data-composer-reference-words]')?.textContent,
    chip.querySelector('button')?.getAttribute('aria-label'),
  ]);
  expect(chips).toEqual([
    ['^A1', 'the bench is short', 'Remove ^A1 (the bench is short) from this message'],
    ['^A1', 'a gate', 'Remove ^A1 (a gate) from this message'],
    ['^A1', undefined, 'Remove ^A1 from this message'],
  ]);
});
