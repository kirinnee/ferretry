import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { memo, type ReactNode } from 'react';
import { provideToShell } from '../../../src/connect/provides.ts';
import type { ProseTerm } from '../../../src/prose/prose-view.tsx';
import {
  type ProseWords,
  PROSE_WORDS_HOOK,
  type ShownText,
  ShownTextProvider,
  useShownWords,
} from '../../../src/prose/shown-words.tsx';
import { AddressesStay } from '../../../src/links/own-pages.tsx';
import { WorkProse } from '../../../src/prose/work-prose.tsx';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { interact, type Mounted, mount } from '../../support/dom.ts';
import { entryOf, manifestOf } from '../shell/frame-fixtures.tsx';

/**
 * THE WORDS OF A TEXT come through ONE door (`shown-words.tsx`): a page says what it shows, whoever keeps words answers the hook, and
 * a text only reads what the page read ONCE. Nothing there, a text that may not take words, or the inside of a tip: drawn as before.
 */

const NAS: ProseTerm = { term: 'NAS', meaning: 'The disk at home', from: 'item' };
const BED: ProseTerm = { term: 'bed', meaning: 'A strip of earth', from: 'project' };
const OWN: ProseTerm = { term: 'NAS', meaning: 'Ours' };

/** A plugin that keeps words: what it was asked (every watch is one read), and a way to change them. */
const keeper = (start: readonly ProseTerm[] = [NAS]) => {
  let words = start;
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

/** What the shell's prose view is: a section that names the words it was handed. */
const durian = (): SurfaceEntry => {
  const manifest = manifestOf('conversation', { ui: { screens: [] } });
  return entryOf(
    manifest,
    provideToShell(implementApp(manifest, { build: () => ({}) }), {
      prose: function Durian({ text, terms }) {
        return (
          <section
            data-mark="durian"
            data-terms={terms?.map(term => `${term.term}:${term.meaning}`).join('|') ?? 'none'}
          >
            {text}
          </section>
        );
      },
    }),
  );
};

const inShell = (provided: Record<string, unknown>, child: ReactNode, daemon = 'd1') => {
  const runtime = {
    surfaces: [durian()],
    standing: () => ({ state: 'allowed' }),
    subscribe: () => () => undefined,
    appHook: (_daemon: string, name: string): unknown => provided[name],
  };
  return (
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      <WithViewPlace place={{ daemon, machine: 'Durian' } as unknown as ViewPlace}>{child}</WithViewPlace>
    </ShellContext.Provider>
  );
};

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const termsOf = (): string[] =>
  [...document.querySelectorAll('[data-mark="durian"]')].map(each => each.getAttribute('data-terms') ?? '');

describe('the words of a shown text', () => {
  test('are read ONCE for the page, however many texts stand under it, and again when they change', async () => {
    const plugin = keeper();
    view = await mount(
      inShell(
        { [PROSE_WORDS_HOOK]: plugin.value },
        <ShownTextProvider shown={{ item: 'A12', stamp: '3' }}>
          <WorkProse text="one" />
          <WorkProse text="two" />
          <WorkProse text="three" />
        </ShownTextProvider>,
      ),
    );
    expect(termsOf()).toEqual(['NAS:The disk at home', 'NAS:The disk at home', 'NAS:The disk at home']);
    expect(plugin.asked).toEqual([{ item: 'A12', stamp: '3' }]);
    await interact(() => plugin.change([BED]));
    expect(termsOf()).toEqual(['bed:A strip of earth', 'bed:A strip of earth', 'bed:A strip of earth']);
    expect(plugin.asked.length).toBe(1);
    await view.unmount();
    view = undefined;
    expect(plugin.watching.size).toBe(0);
  });

  test('every kind of page names what it shows: an item, a topic, a task, a ferret’s chat', async () => {
    for (const shown of [{ item: 'A1' }, { topic: 'T1' }, { task: 'F1' }, { ferret: 'abc' }] as const) {
      const plugin = keeper();
      view = await mount(
        inShell(
          { [PROSE_WORDS_HOOK]: plugin.value },
          <ShownTextProvider shown={shown}>
            <WorkProse text="x" />
          </ShownTextProvider>,
        ),
      );
      expect(plugin.asked).toEqual([shown]);
      await view.unmount();
      view = undefined;
    }
  });

  test('stand behind the ones the page hands over, and the same list when nothing is added', async () => {
    const plugin = keeper([
      { ...NAS, term: 'nas' },
      { ...BED, aliases: ['Nas', 'beds'] },
    ]);
    view = await mount(
      inShell(
        { [PROSE_WORDS_HOOK]: plugin.value },
        <ShownTextProvider shown={{ topic: 'T7' }}>
          <WorkProse terms={[OWN]} text="x" />
        </ShownTextProvider>,
      ),
    );
    // The page's own NAS wins in any case; a name that is taken goes alone and its word stays.
    expect(termsOf()).toEqual(['NAS:Ours|bed:A strip of earth']);
  });

  test('do not reach a text of strangers or a file, nor what stands inside a place that shows nothing', async () => {
    const plugin = keeper();
    view = await mount(
      inShell(
        { [PROSE_WORDS_HOOK]: plugin.value },
        <ShownTextProvider shown={{ item: 'A12' }}>
          <WorkProse text="ours" />
          <WorkProse illustrations="diagrams" text="strangers" />
          <WorkProse fileKey="file:/a.md" text="a file" />
          {/* The inside of a word's own tip says nothing, so its meaning is not explained again. */}
          <ShownTextProvider shown={undefined}>
            <WorkProse text="a tip" />
          </ShownTextProvider>
        </ShownTextProvider>,
      ),
    );
    expect(termsOf()).toEqual(['NAS:The disk at home', 'none', 'none', 'none']);
    // The place that shows nothing asks nothing either.
    expect(plugin.asked.length).toBe(1);
  });

  test('never explain a word where Ferretry itself asks for a yes: only the page’s own words stand there', async () => {
    const plugin = keeper();
    view = await mount(
      inShell(
        { [PROSE_WORDS_HOOK]: plugin.value },
        <ShownTextProvider shown={{ item: 'A12' }}>
          <WorkProse terms={[OWN]} text="an ordinary text" />
          <AddressesStay>
            <WorkProse terms={[OWN]} text="a text with a yes beside it" />
            <WorkProse text="a text that has no words of its own" />
          </AddressesStay>
          <AddressesStay when={false}>
            <WorkProse text="a text where the page says no" />
          </AddressesStay>
        </ShownTextProvider>,
      ),
    );
    expect(termsOf()).toEqual(['NAS:Ours', 'NAS:Ours', 'none', 'NAS:The disk at home']);
  });

  test('plugin off, blocked, absent or of another shape: not one request, not one word', async () => {
    for (const provided of [{}, { [PROSE_WORDS_HOOK]: { read: 'no' } }, { [PROSE_WORDS_HOOK]: undefined }]) {
      view = await mount(
        inShell(
          provided,
          <ShownTextProvider shown={{ item: 'A12' }}>
            <WorkProse terms={[OWN]} text="x" />
          </ShownTextProvider>,
        ),
      );
      // Only the page's own words, exactly as before.
      expect(termsOf()).toEqual(['NAS:Ours']);
      await view.unmount();
      view = undefined;
    }
  });

  test('a page that names nothing, or no machine, does not ask', async () => {
    const plugin = keeper();
    view = await mount(
      <ShellContext.Provider
        value={{ runtime: { appHook: () => plugin.value, subscribe: () => () => undefined } } as unknown as ShellModel}
      >
        <ShownTextProvider shown={{ item: 'A12' }}>
          <Probe />
        </ShownTextProvider>
        <ShownTextProvider shown={{}}>
          <Probe />
        </ShownTextProvider>
      </ShellContext.Provider>,
    );
    expect(plugin.asked).toEqual([]);
  });

  test('a long chat reads once and draws a row again only when the words changed, never for the same words', async () => {
    const plugin = keeper();
    const draws = new Map<number, number>();
    const Row = memo(function Row({ at }: { readonly at: number }) {
      useShownWords();
      draws.set(at, (draws.get(at) ?? 0) + 1);
      return null;
    });
    const rows = Array.from({ length: 200 }, (_, at) => ({ at, id: `row-${String(at)}` })).map(row => (
      <Row at={row.at} key={row.id} />
    ));
    const chat = (shown: ShownText) => <ShownTextProvider shown={shown}>{rows}</ShownTextProvider>;
    view = await mount(inShell({ [PROSE_WORDS_HOOK]: plugin.value }, chat({ ferret: 'abc' })));
    const total = (): number => [...draws.values()].reduce((sum, each) => sum + each, 0);
    expect(plugin.asked).toEqual([{ ferret: 'abc' }]);
    const first = total();
    // The page is drawn again with the very same shown: not one row follows.
    await view.render(inShell({ [PROSE_WORDS_HOOK]: plugin.value }, chat({ ferret: 'abc' })));
    expect(total()).toBe(first);
    expect(plugin.asked.length).toBe(1);
    // Another list: each row once. The very same words as another list from the plugin is the plugin's to hold back (its contract).
    await interact(() => plugin.change([BED]));
    expect(total()).toBe(first + 200);
    expect(plugin.asked.length).toBe(1);
  });
});

function Probe() {
  useShownWords();
  return null;
}
