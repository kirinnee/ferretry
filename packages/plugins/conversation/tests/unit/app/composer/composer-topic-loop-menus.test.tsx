/**
 * The `#` (topics) and `~` (loops) menus of the message box, and the Enter rule that guards every direct sign.
 *
 * Both are DIRECT signs like `+`: they open only where the grammar would read a token, with at least one more character, and with NO row
 * selected, so Enter sends the message unless the reader chose a row. The Enter rule is the owner's care point: `#5259`, `+1`, `100%`,
 * `# Title` and a bare `~` are prose, and none of them may ever open a menu that catches Enter — on a computer or on a phone-width box.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  acceptsDirectReferenceQuery,
  DIRECT_REFERENCE_SIGILS,
  REFERENCE_KINDS,
  writeMdComposePref,
} from '@ferretry/app';
import { ensureDom, render, run, runAsync, settleUntil } from '@ferretry/app/testing';
import { Layers, Repeat } from 'lucide-react';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { ReferenceCatalogEntry, ReferenceCatalogPrefix } from '../../../../contract/index.ts';
import {
  COMPOSER_REFERENCE_TIERS,
  type ComposerAutocompleteCandidate,
  type ComposerTriggerMatch,
  composerSuggestionSwitches,
  composerSuggestionsAllow,
  detectComposerTrigger,
} from '../../../../app/composer/composer-autocomplete.ts';
import { ComposerAutocompletePopover } from '../../../../app/composer/composer-autocomplete-popover.tsx';
import {
  createComposerAutocompleteProviders,
  createDirectReferenceProviders,
} from '../../../../app/composer/composer-autocomplete-providers.ts';
import { Composer, type ComposerProps } from '../../../../app/composer/composer.tsx';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { withClient } from '../../../support/app/composer-host.tsx';
import { type RecordedCall, fakeClient } from '../../../support/app/fake-client.ts';
import { pageClock } from '../../../support/app/page-clock.ts';

ensureDom();

const daemon = daemonConnection('daemon-a');
const scope = daemonFerretScope(daemon, 'ferret-1');

const TOPICS: readonly ReferenceCatalogEntry[] = [
  { token: 'A12', label: 'Harbour timetable', detail: 'open' },
  { token: 'A9', label: 'Old plan', detail: 'archived', closed: true },
];
const LOOPS: readonly ReferenceCatalogEntry[] = [
  { token: 'L4', label: 'Nightly sweep', detail: 'on' },
  { token: 'L2', label: 'Old sweep', detail: 'done', closed: true },
];

const clientOver = (catalogs: Partial<Record<ReferenceCatalogPrefix, readonly ReferenceCatalogEntry[]>>) =>
  fakeClient((call: RecordedCall) => {
    const prefix = call.query.prefix as ReferenceCatalogPrefix;
    return {
      ferret: call.params.ferretId,
      prefix,
      provided: catalogs[prefix] !== undefined,
      entries: catalogs[prefix] ?? [],
    };
  });

const providerOver = (
  trigger: '#' | '~',
  catalogs: Partial<Record<ReferenceCatalogPrefix, readonly ReferenceCatalogEntry[]>>,
) => {
  const client = clientOver(catalogs);
  const provider = createDirectReferenceProviders({ daemon, scope, client }).find(each => each.trigger === trigger);
  if (provider === undefined) throw new Error(`no ${trigger} provider`);
  return { provider, client };
};

const asked = (trigger: '#' | '~', query: string) => ({
  query,
  match: { trigger, triggerText: trigger, query, start: 0, end: query.length + 1, caret: query.length + 1 },
  signal: new AbortController().signal,
});

const caretAt = (text: string) => ({ start: text.length, end: text.length });

describe('the grammar names # and ~ as direct signs', () => {
  test('they join the five that already open a menu, after them', () => {
    expect([...DIRECT_REFERENCE_SIGILS]).toEqual([':', '&', '^', '$', '+', '#', '~']);
  });

  test('a half-typed topic or loop starts on a letter, as a project handle does; a digit never does', () => {
    for (const sigil of ['#', '~'] as const) {
      expect(acceptsDirectReferenceQuery(sigil, 'top')).toBe(true);
      expect(acceptsDirectReferenceQuery(sigil, 'T1')).toBe(true);
      expect(acceptsDirectReferenceQuery(sigil, 'L4')).toBe(true);
      expect(acceptsDirectReferenceQuery(sigil, '5259')).toBe(false);
      expect(acceptsDirectReferenceQuery(sigil, '1')).toBe(false);
      expect(acceptsDirectReferenceQuery(sigil, 'a'.repeat(65))).toBe(false);
    }
  });
});

describe('# and ~ open at the start of a word, with at least one more character', () => {
  test.each([
    ['#top', '#', 'top'],
    ['see #T1', '#', 'T1'],
    ['and\n#harbour', '#', 'harbour'],
    ['~lo', '~', 'lo'],
    ['run ~L4', '~', 'L4'],
    ['and\n~nightly', '~', 'nightly'],
  ])('%j opens the %s menu on %j', (text, trigger, query) => {
    expect(detectComposerTrigger(text, caretAt(text))).toMatchObject({ trigger, query });
  });

  test('the Enter rule: none of these opens anything', () => {
    for (const text of ['#5259', '+1', '100%', '# Title', '~', '#', '# ', 'see # ', '~ ', '#12', '~7', '#1a', '~42x'])
      expect(detectComposerTrigger(text, caretAt(text))).toBeNull();
  });

  test('inside a word they open nothing: a#b, a~b, C#x, 1~2, ~/path, ~~x', () => {
    for (const text of ['a#b', 'a~b', 'C#x', '1~2', '~/work', '~~x'])
      expect(detectComposerTrigger(text, caretAt(text))).toBeNull();
  });

  test('they open in every "Open suggestions with" mode, as + does: neither has a rung on the @ ladder', () => {
    for (const keys of ['ladder', 'symbols', 'both'] as const) {
      const switches = composerSuggestionSwitches(keys, false);
      for (const text of ['#top', '~lo']) {
        const found = detectComposerTrigger(text, caretAt(text)) as ComposerTriggerMatch;
        expect(composerSuggestionsAllow(switches, found)).toBe(true);
      }
    }
  });
});

describe('the # topics menu', () => {
  test('reads the # catalog and offers open topics: title, then #T12 and its state', async () => {
    const { provider, client } = providerOver('#', { '#': TOPICS });
    const result = await provider.candidates(asked('#', 't'));
    expect(result.candidates.map(each => each.replacement)).toEqual(['#T12']);
    expect(result.candidates[0]).toMatchObject({
      kind: 'topic',
      label: 'Harbour timetable',
      detail: '#T12 · open',
      group: 'Topics',
      append: 'space',
    });
    expect(result.contextLabel).toBe('# topics');
    expect(client.calls.map(call => call.query.prefix)).toEqual(['#']);
  });

  test('an archived topic stays hidden until its number is typed exactly, then says archived', async () => {
    const { provider } = providerOver('#', { '#': TOPICS });
    expect((await provider.candidates(asked('#', 'old'))).candidates.map(each => each.replacement)).not.toContain(
      '#T9',
    );
    const exact = await provider.candidates(asked('#', 'T9'));
    expect(exact.candidates.find(each => each.replacement === '#T9')).toMatchObject({ badge: 'archived' });
  });

  test('offers nothing, and no error, when nobody provides the prefix', async () => {
    const { provider } = providerOver('#', {});
    const result = await provider.candidates(asked('#', 'top'));
    expect(result.candidates).toEqual([]);
    expect(result.notice).toBeUndefined();
  });

  test('inserts nothing for an id the grammar cannot write', async () => {
    const { provider } = providerOver('#', { '#': [{ token: 'not an id', label: 'x' }] });
    expect((await provider.candidates(asked('#', 'x'))).candidates).toEqual([]);
  });
});

describe('the ~ loops menu', () => {
  test('reads the ~ catalog and offers live loops: name, then ~L4 and its state', async () => {
    const { provider, client } = providerOver('~', { '~': LOOPS });
    const result = await provider.candidates(asked('~', 'lo'));
    expect(result.candidates.map(each => each.replacement)).toEqual(['~L4']);
    expect(result.candidates[0]).toMatchObject({
      kind: 'loop',
      label: 'Nightly sweep',
      detail: '~L4 · on',
      group: 'Loops',
      append: 'space',
    });
    expect(result.contextLabel).toBe('~ loops');
    expect(client.calls.map(call => call.query.prefix)).toEqual(['~']);
  });

  test('a finished loop stays hidden until its number is typed exactly, then says its state', async () => {
    const { provider } = providerOver('~', { '~': LOOPS });
    expect((await provider.candidates(asked('~', 'old'))).candidates.map(each => each.replacement)).not.toContain(
      '~L2',
    );
    const exact = await provider.candidates(asked('~', 'l2'));
    expect(exact.candidates.find(each => each.replacement === '~L2')).toMatchObject({ badge: 'done' });
  });

  test('offers nothing, and no error, when nobody provides the prefix', async () => {
    const { provider } = providerOver('~', {});
    const result = await provider.candidates(asked('~', 'lo'));
    expect(result.candidates).toEqual([]);
    expect(result.notice).toBeUndefined();
  });
});

describe('every composer carries both menus, after +', () => {
  test('the providers, in order', () => {
    const triggers = createComposerAutocompleteProviders({ daemon, scope }).map(provider => provider.trigger);
    expect(triggers).toEqual(['/', '$', '@', ':', '^', '&', '+', '#', '~', '%']);
  });

  test('the ladder has a rung for topics (five @) and none for loops', () => {
    expect(COMPOSER_REFERENCE_TIERS.map(tier => tier.trigger).slice(0, 5)).toEqual(['@', '@@', '@@@', '@@@@', '@@@@@']);
    expect(COMPOSER_REFERENCE_TIERS.flatMap(tier => tier.kinds)).not.toContain('loop');
  });
});

describe('a row is drawn with the icon and the word of its kind in REFERENCE_KINDS', () => {
  const surface = (candidates: readonly ComposerAutocompleteCandidate[]) => ({
    open: true,
    status: 'ready' as const,
    provider: null,
    match: null,
    candidates,
    activeIndex: -1,
    listboxId: 'composer-autocomplete-test',
    accept: () => undefined,
  });

  test('the table says layers and topic, repeat and loop', () => {
    expect(REFERENCE_KINDS.topic).toMatchObject({ icon: 'layers', word: 'topic' });
    expect(REFERENCE_KINDS.loop).toMatchObject({ icon: 'repeat', word: 'loop' });
  });

  test('a topic row wears layers and a loop row wears repeat, hidden from a screen reader', async () => {
    const { provider: topics } = providerOver('#', { '#': TOPICS });
    const { provider: loops } = providerOver('~', { '~': LOOPS });
    const rows = [
      ...(await topics.candidates(asked('#', 't'))).candidates,
      ...(await loops.candidates(asked('~', 'lo'))).candidates,
    ];
    const view = render(<ComposerAutocompletePopover surface={surface(rows)} />);
    try {
      const options = view.root.findAllByProps({ role: 'option' });
      expect(options.map(row => row.props['data-kind'])).toEqual(['topic', 'loop']);
      expect(options[0]?.findAllByType(Layers)).toHaveLength(1);
      expect(options[0]?.findAllByType(Repeat)).toHaveLength(0);
      expect(options[1]?.findAllByType(Repeat)).toHaveLength(1);
      expect(options[1]?.findAllByType(Layers)).toHaveLength(0);
      expect(options[0]?.findByType(Layers).props['aria-hidden']).toBe('true');
      expect(view.root.findAllByType('fieldset').map(group => group.props['aria-label'])).toEqual(['Topics', 'Loops']);
    } finally {
      run(() => view.unmount());
    }
  });
});

describe('Enter sends unless the reader chose a row', () => {
  // Typed words arm the draft's save timer: on a clock moved by hand a busy computer never lets it run out in the middle of a row.
  const clock = pageClock();
  beforeEach(() => writeMdComposePref('off'));
  afterEach(() => writeMdComposePref('on'));

  const renderers: ReactTestRenderer[] = [];
  afterEach(() => {
    run(() => {
      for (const renderer of renderers.splice(0)) renderer.unmount();
    });
  });

  const client = clientOver({ '#': TOPICS, '~': LOOPS });

  /** One composer; `phone` is the narrow box (`compact`), which draws the menu as a sheet. */
  const composerFor = (ferretId: string, sent: string[], phone: boolean): ReactTestRenderer => {
    const view = render(
      withClient(
        <Composer
          api={
            {
              send: async (_id: string, body: { message: string }) => {
                sent.push(body.message);
              },
            } as unknown as ComposerProps['api']
          }
          compact={phone}
          daemon={daemon}
          enterKeyPreference="send"
          ferretId={ferretId}
          phoneEnterKeyPreference="send"
        />,
        client,
      ),
    );
    renderers.push(view);
    return view;
  };

  const textarea = (view: ReactTestRenderer) => view.root.findByType('textarea');
  const options = (view: ReactTestRenderer): ReactTestInstance[] => view.root.findAllByProps({ role: 'option' });

  const type = (view: ReactTestRenderer, value: string): void => {
    run(() =>
      textarea(view).props.onChange({
        currentTarget: { value, selectionStart: value.length, selectionEnd: value.length },
      }),
    );
  };

  const press = async (view: ReactTestRenderer, key: string): Promise<boolean> => {
    let prevented = false;
    await runAsync(async () =>
      textarea(view).props.onKeyDown({
        key,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {
          prevented = true;
        },
      }),
    );
    return prevented;
  };

  const widths = [
    ['a computer', false],
    ['a phone-width box', true],
  ] as const;

  describe.each(widths)('on %s', (_name, phone) => {
    test.each(['#5259', '+1', '100%', '# Title', '~', '# ', '#12'])(
      '%j opens no menu and Enter sends it',
      async text => {
        const sent: string[] = [];
        const view = composerFor(`ferret-${text.length}-${String(phone)}`, sent, phone);
        type(view, text);
        expect(options(view)).toHaveLength(0);
        expect(textarea(view).props['aria-expanded']).not.toBe(true);
        await press(view, 'Enter');
        // A send drops the space at the end of the draft; the words are what the reader typed.
        expect(sent).toEqual([text.trimEnd()]);
      },
    );

    test.each([
      ['#top', '#T12'],
      ['~lo', '~L4'],
    ])(
      '%j opens its menu with no row selected: Enter sends, ArrowDown then Enter takes the row',
      async (text, token) => {
        const sent: string[] = [];
        const view = composerFor(`ferret-open-${text.length}-${String(phone)}`, sent, phone);
        type(view, text);
        await settleUntil(() => options(view).length > 0, `the ${text} rows`, runAsync);
        expect(options(view).map(row => row.props['aria-selected'])).toEqual([false]);
        expect(textarea(view).props['aria-activedescendant']).toBeUndefined();

        await press(view, 'Enter');
        expect(sent).toEqual([text]);

        const second = composerFor(`ferret-pick-${text.length}-${String(phone)}`, sent, phone);
        type(second, text);
        await settleUntil(() => options(second).length > 0, `the ${text} rows`, runAsync);
        await press(second, 'ArrowDown');
        expect(options(second).map(row => row.props['aria-selected'])).toEqual([true]);
        await press(second, 'Enter');
        expect(textarea(second).props.value).toBe(`${token} `);
        expect(sent).toEqual([text]);
      },
    );

    test.each([
      ['#fff', '#harbour'],
      ['~zz', '~nightly'],
    ])(
      '%j matches no topic or loop, so the menu that %j opened by its title is gone (not "Nothing matches yet"), and Enter sends',
      async (text, title) => {
        const sent: string[] = [];
        const view = composerFor(`ferret-none-${text.length}-${String(phone)}`, sent, phone);
        // A menu that never comes would say nothing about one that goes.
        type(view, title);
        await settleUntil(() => options(view).length > 0, `the ${title} rows`, runAsync);
        expect(view.root.findAllByProps({ className: 'fy-ac-pop' })).toHaveLength(1);
        type(view, text);
        // Let the catalog read answer: an answer with no row must leave nothing on the screen.
        await clock.wait(200);
        expect(view.root.findAllByProps({ className: 'fy-ac-pop' })).toHaveLength(0);
        expect(JSON.stringify(view.toJSON())).not.toContain('Nothing matches yet');
        expect(textarea(view).props['aria-expanded']).not.toBe(true);
        await press(view, 'Enter');
        expect(sent).toEqual([text]);
      },
    );

    test.each(['a#b', 'a~b'])('%j mid-word opens no menu and Enter sends it', async text => {
      const sent: string[] = [];
      const view = composerFor(`ferret-mid-${text}-${String(phone)}`, sent, phone);
      type(view, text);
      expect(options(view)).toHaveLength(0);
      await press(view, 'Enter');
      expect(sent).toEqual([text]);
    });
  });
});
