import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { type ProseWords, type ShownText, ShownTextProvider, useShownWords } from '../../../src/prose/shown-words.tsx';
import type { ProseTerm } from '../../../src/prose/prose-view.tsx';
import { WithViewPlace } from '../../../src/shell/view-place.tsx';
import { WithAppHooks } from '../../../src/testing/app-hooks.tsx';
import { interact, type Mounted, mount } from '../../support/dom.ts';

const NAS: ProseTerm = { term: 'NAS', meaning: 'The disk at home', from: 'From this item' };
const BED: ProseTerm = { term: 'bed', meaning: 'A strip of earth' };
const OWN: ProseTerm = { term: 'NAS', meaning: 'Ours' };

/** A plugin that keeps words: what it was asked, and a way to change them. */
const keeper = () => {
  let words: readonly ProseTerm[] = [NAS];
  const asked: ShownText[] = [];
  const watching = new Set<() => void>();
  const value: ProseWords = {
    read: () => words,
    watch: (shown, changed) => {
      asked.push(shown);
      watching.add(changed);
      return () => void watching.delete(changed);
    },
  };
  return {
    value,
    asked,
    watching,
    change: (next: readonly ProseTerm[]) => {
      words = next;
      for (const changed of watching) changed();
    },
  };
};

let mounted: Mounted | undefined;
let seen: (readonly ProseTerm[] | undefined)[] = [];
beforeEach(() => {
  seen = [];
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

function Text({ own }: { readonly own?: readonly ProseTerm[] }) {
  seen.push(useShownWords(own));
  return null;
}
const draw = async (provided: Record<string, unknown>, shown: ShownText | undefined, own?: readonly ProseTerm[]) => {
  mounted = await mount(
    <WithAppHooks provided={provided}>
      <WithViewPlace place={{ daemon: 'd' } as never}>
        <ShownTextProvider shown={shown}>
          <Text {...(own === undefined ? {} : { own })} />
        </ShownTextProvider>
      </WithViewPlace>
    </WithAppHooks>,
  );
};

describe('the words of a shown text', () => {
  test('come from the plugin that keeps them, live, and it is asked for this item only', async () => {
    const plugin = keeper();
    await draw({ 'prose.words': plugin.value }, { item: 'A12', stamp: '3' });
    expect(seen.at(-1)).toEqual([NAS]);
    expect(plugin.asked).toEqual([{ item: 'A12', stamp: '3' }]);
    await interact(() => plugin.change([]));
    expect(seen.at(-1)).toBeUndefined();
    await mounted?.unmount();
    mounted = undefined;
    expect(plugin.watching.size).toBe(0);
  });

  test('stand behind the ones the page hands over, and a page’s own are the same list when nothing is added', async () => {
    const plugin = keeper();
    plugin.change([
      { ...NAS, term: 'nas' },
      { ...BED, aliases: ['Nas', 'beds'] },
    ]);
    const own = [OWN];
    await draw({ 'prose.words': plugin.value }, { topic: 'A7' }, own);
    // The page's own NAS wins, in any case; a name that is taken goes alone and its word stays.
    expect(seen.at(-1)).toEqual([OWN, { ...BED, aliases: ['beds'] }]);
    await interact(() => plugin.change([]));
    expect(seen.at(-1)).toBe(own);
  });

  test('a page that says nothing, a plugin that is off and a value of another shape ask nothing and explain nothing', async () => {
    const plugin = keeper();
    await draw({ 'prose.words': plugin.value }, undefined);
    expect([seen.at(-1), plugin.asked.length]).toEqual([undefined, 0]);
    await mounted?.unmount();
    await draw({}, { item: 'A12' });
    expect(seen.at(-1)).toBeUndefined();
    await mounted?.unmount();
    await draw({ 'prose.words': { read: 'no' } }, { item: 'A12' });
    expect(seen.at(-1)).toBeUndefined();
  });
});
