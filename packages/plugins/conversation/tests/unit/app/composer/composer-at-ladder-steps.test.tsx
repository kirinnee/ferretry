/**
 * The @ ladder's steps 5, 6 and 7, and its row of icons (docs/reference-standard.md §5, owner decision 2026-12-26):
 * `@@@@@` topics, `@@@@@@` projects, `@@@@@@@` "Open here" (terminals, pages and phones in one list). Loops are NOT on the ladder.
 *
 * Every row here is either the ladder reading the ONE table (`REFERENCE_KINDS`: `step`, `many`) or a menu that must equal the one of the
 * direct sign for the same family — a second reading would be a second definition.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { NavIcon, REFERENCE_KINDS, type ReferenceKindName, writeMdComposePref } from '@ferretry/app';
import { ensureDom, render, run, runAsync, settleUntil } from '@ferretry/app/testing';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { readFileSync } from 'node:fs';
import {
  REFERENCE_CATALOG_PREFIXES,
  type ReferenceCatalogEntry,
  type ReferenceCatalogPrefix,
} from '../../../../contract/index.ts';
import {
  COMPOSER_DIRECT_ONLY_MARKS,
  COMPOSER_REFERENCE_TIERS,
  type ComposerTriggerMatch,
  composerSuggestionSwitches,
  composerSuggestionsAllow,
  detectComposerTrigger,
} from '../../../../app/composer/composer-autocomplete.ts';
import { autocompleteFooterHint } from '../../../../app/composer/composer-autocomplete-popover.tsx';
import {
  createComposerAutocompleteProviders,
  createDirectReferenceProviders,
  createReferencesProvider,
  createSurfacesProvider,
} from '../../../../app/composer/composer-autocomplete-providers.ts';
import { Composer, type ComposerProps } from '../../../../app/composer/composer.tsx';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { withClient } from '../../../support/app/composer-host.tsx';
import { type RecordedCall, fakeClient } from '../../../support/app/fake-client.ts';

ensureDom();

const daemon = daemonConnection('daemon-a');
const scope = daemonFerretScope(daemon, 'ferret-1');

type Catalogs = Partial<Record<string, readonly ReferenceCatalogEntry[]>>;

const TOPICS: readonly ReferenceCatalogEntry[] = [
  { token: 'A12', label: 'Harbour timetable', detail: 'open' },
  { token: 'A9', label: 'Old plan', detail: 'archived', closed: true },
];
const PROJECTS: readonly ReferenceCatalogEntry[] = [
  { token: 'harbour', label: 'Harbour', detail: '/work/harbour' },
  { token: 'shelved', label: 'Shelved', detail: '/work/shelved', closed: true },
];
const TERMINALS: readonly ReferenceCatalogEntry[] = [{ token: 'dev', label: 'dev', detail: 'running' }];
const PAGES: readonly ReferenceCatalogEntry[] = [{ token: 'shop', label: 'shop', detail: 'Harbour shop' }];
const PHONES: readonly ReferenceCatalogEntry[] = [{ token: 'pixel', label: 'pixel', detail: 'Android 17' }];
const AGENDA: readonly ReferenceCatalogEntry[] = [{ token: 'A3', label: 'Harbour question', detail: 'question' }];

const CATALOGS: Catalogs = {
  '#': TOPICS,
  '+': PROJECTS,
  '^': AGENDA,
  '%terminal': TERMINALS,
  '%browser': PAGES,
  '%phone': PHONES,
  '~': [{ token: 'L4', label: 'Nightly sweep', detail: 'on' }],
};

const clientOver = (catalogs: Catalogs = CATALOGS) =>
  fakeClient((call: RecordedCall) => {
    const prefix = call.query.prefix as ReferenceCatalogPrefix;
    return {
      ferret: call.params.ferretId,
      prefix,
      provided: catalogs[prefix] !== undefined,
      entries: catalogs[prefix] ?? [],
    };
  });

const caretAt = (text: string) => ({ start: text.length, end: text.length });

const referenceAsked = (tier: number, query: string) => {
  const triggerText = '@'.repeat(tier);
  return {
    query,
    match: {
      trigger: '@',
      triggerText,
      referenceTier: tier,
      query,
      start: 0,
      end: triggerText.length + query.length,
      caret: triggerText.length + query.length,
    } satisfies ComposerTriggerMatch,
    signal: new AbortController().signal,
  };
};

const directAsked = (trigger: '#' | '+' | '%', query: string) => ({
  query,
  match: { trigger, triggerText: trigger, query, start: 0, end: query.length + 1, caret: query.length + 1 },
  signal: new AbortController().signal,
});

const replacements = (result: { readonly candidates: readonly { readonly replacement: string }[] }): string[] =>
  result.candidates.map(candidate => candidate.replacement);

describe('the table has a step column, and only the ladder reads it', () => {
  const kindsOf = (step: number): ReferenceKindName[] =>
    (Object.keys(REFERENCE_KINDS) as ReferenceKindName[]).filter(kind => REFERENCE_KINDS[kind].step === step);

  test('every step 1..7 has exactly the kinds named, and loops, skills, pulls and sent files have none', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(kindsOf)).toEqual([
      ['file'],
      ['agent'],
      ['attention'],
      ['task'],
      ['topic'],
      ['project'],
      ['terminal', 'browser', 'phone'],
    ]);
    for (const kind of ['loop', 'skill', 'pull', 'attachment'] as const)
      expect(REFERENCE_KINDS[kind].step, kind).toBeUndefined();
  });

  test('a step carries the word of the many: one word for all the kinds of one step', () => {
    const many = [1, 2, 3, 4, 5, 6, 7].map(step => [...new Set(kindsOf(step).map(kind => REFERENCE_KINDS[kind].many))]);
    expect(many).toEqual([['Files'], ['Ferrets'], ['Agenda'], ['Tasks'], ['Topics'], ['Projects'], ['Open here']]);
  });

  test('COMPOSER_REFERENCE_TIERS is the table read, not a second list: seven steps, one @ more each', () => {
    expect(COMPOSER_REFERENCE_TIERS.map(item => item.tier)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(COMPOSER_REFERENCE_TIERS.map(item => item.trigger)).toEqual([
      '@',
      '@@',
      '@@@',
      '@@@@',
      '@@@@@',
      '@@@@@@',
      '@@@@@@@',
    ]);
    expect(COMPOSER_REFERENCE_TIERS.map(item => item.label)).toEqual([
      'Files',
      'Ferrets',
      'Agenda',
      'Tasks',
      'Topics',
      'Projects',
      'Open here',
    ]);
  });

  test('each step names its icon (the table’s, and the open-window icon for "Open here") and its direct sign', () => {
    expect(COMPOSER_REFERENCE_TIERS.map(item => item.icon)).toEqual([
      REFERENCE_KINDS.file.icon,
      REFERENCE_KINDS.agent.icon,
      REFERENCE_KINDS.attention.icon,
      REFERENCE_KINDS.task.icon,
      REFERENCE_KINDS.topic.icon,
      REFERENCE_KINDS.project.icon,
      'app-window',
    ]);
    expect(new Set(COMPOSER_REFERENCE_TIERS.map(item => item.icon)).size).toBe(7);
    expect(COMPOSER_REFERENCE_TIERS.map(item => item.direct)).toEqual([undefined, ':', '^', '&', '#', '+', '%']);
  });

  test('every icon of the ladder is in the one icon set (a name it does not know would draw nothing)', () => {
    for (const item of COMPOSER_REFERENCE_TIERS) {
      const view = render(<NavIcon name={item.icon} />);
      expect(view.toJSON(), item.icon).not.toBeNull();
      run(() => view.unmount());
    }
  });

  test('the teaching of marks without a rung names the loop sign and nothing else', () => {
    expect(COMPOSER_DIRECT_ONLY_MARKS).toEqual([{ trigger: '~', label: 'Loops' }]);
  });
});

describe('steps 5, 6 and 7 open at their @ count, and 8 or more @ is plain text', () => {
  test.each([
    ['@@@@@', 5, ''],
    ['@@@@@har', 5, 'har'],
    ['see @@@@@@ha', 6, 'ha'],
    ['@@@@@@@', 7, ''],
    ['and\n@@@@@@@de', 7, 'de'],
  ])('%j opens tier %d on %j', (text, tier, query) => {
    expect(detectComposerTrigger(text, caretAt(text))).toMatchObject({
      trigger: '@',
      referenceTier: tier,
      query,
      triggerText: '@'.repeat(tier),
    });
  });

  test.each(['@@@@@@@@', '@@@@@@@@@@har', 'x @@@@@@@@ y', '@@@@@@@@@@@@'])('%j never opens anything', text => {
    expect(detectComposerTrigger(text, caretAt(text))).toBeNull();
  });

  test('a caret inside a run of eight reads the whole run, not the part before it', () => {
    expect(detectComposerTrigger('@@@@@@@@', { start: 3, end: 3 })).toBeNull();
  });

  test('they follow the ladder rule of "Open suggestions with": ladder and both open them, symbols does not', () => {
    for (const text of ['@@@@@x', '@@@@@@x', '@@@@@@@x']) {
      const found = detectComposerTrigger(text, caretAt(text)) as ComposerTriggerMatch;
      expect(composerSuggestionsAllow(composerSuggestionSwitches('ladder', true), found), text).toBe(true);
      expect(composerSuggestionsAllow(composerSuggestionSwitches('both', true), found), text).toBe(true);
      expect(composerSuggestionsAllow(composerSuggestionSwitches('symbols', true), found), text).toBe(false);
    }
    // The direct signs stay as they are: they open in every mode.
    for (const text of ['#top', '+har', '%dev']) {
      const found = detectComposerTrigger(text, caretAt(text)) as ComposerTriggerMatch;
      for (const keys of ['ladder', 'symbols', 'both'] as const)
        expect(composerSuggestionsAllow(composerSuggestionSwitches(keys, true), found), `${text} ${keys}`).toBe(true);
    }
  });

  test('the footer names the keys only: the row of icons says what one more @ reaches', () => {
    expect(autocompleteFooterHint(undefined)).toBe('↑↓ choose · esc');
    expect(autocompleteFooterHint(undefined, true)).toBeNull();
  });
});

describe('the menus of steps 5 and 6 are the menus of # and +, from the same read', () => {
  const providers = () => {
    const client = clientOver();
    const options = { daemon, scope, client };
    const ladder = createReferencesProvider(options);
    const direct = (trigger: '#' | '+') => {
      const found = createDirectReferenceProviders(options).find(each => each.trigger === trigger);
      if (found === undefined) throw new Error(`no ${trigger} provider`);
      return found;
    };
    return { client, ladder, direct };
  };

  test.each([
    [5, '#', 'har', 'Topics'],
    [5, '#', 'T12', 'Topics'],
    [6, '+', 'har', 'Projects'],
    [6, '+', 'shelved', 'Projects'],
  ] as const)('@ x%d and %s list the same rows for %j', async (tier, sign, query, heading) => {
    const { ladder, direct } = providers();
    const onLadder = await ladder.candidates(referenceAsked(tier, query));
    const onSign = await direct(sign).candidates(directAsked(sign, query));
    expect(replacements(onLadder)).toEqual(replacements(onSign));
    expect(onLadder.candidates).toEqual(onSign.candidates);
    expect(onLadder.filterQuery).toBe(onSign.filterQuery);
    expect(onLadder.limit).toBe(onSign.limit);
    expect(onLadder.contextLabel).toBe(heading);
  });

  test('with nothing typed the ladder lists the open ones (the direct sign needs a letter)', async () => {
    const { ladder } = providers();
    expect(replacements(await ladder.candidates(referenceAsked(5, '')))).toEqual(['#T12']);
    expect(replacements(await ladder.candidates(referenceAsked(6, '')))).toEqual(['+harbour']);
  });

  test('one read per catalog, shared with the direct sign of a composer', async () => {
    const client = clientOver();
    const all = createComposerAutocompleteProviders({ daemon, scope, client });
    const ladder = all.find(each => each.trigger === '@');
    const hash = all.find(each => each.trigger === '#');
    await ladder?.candidates(referenceAsked(5, 'har'));
    await hash?.candidates(directAsked('#', 'har'));
    expect(client.calls.map(call => call.query.prefix)).toEqual(['#']);
  });

  test('a topic or a project that is not read yet is unknown, not empty', async () => {
    const { ladder } = providers();
    expect(ladder.initialCandidates?.(referenceAsked(5, 'har'))).toBeUndefined();
    await ladder.candidates(referenceAsked(5, 'har'));
    expect(ladder.initialCandidates?.(referenceAsked(5, 'har'))).toMatchObject({ contextLabel: 'Topics' });
  });
});

describe('step 7 is "Open here": every kind of the surfaces catalogs in one list', () => {
  // The phone catalog's prefix is listed by the daemon's contract in the piece that also provides it (the phones' own); the list takes it up
  // with no change here. These rows stand in for that piece: the prefix is listed for the length of this block only.
  beforeAll(() => {
    (REFERENCE_CATALOG_PREFIXES as unknown as string[]).push('%phone');
  });
  afterAll(() => {
    (REFERENCE_CATALOG_PREFIXES as unknown as string[]).splice(
      REFERENCE_CATALOG_PREFIXES.indexOf('%phone' as never),
      1,
    );
  });
  const merged = () => {
    const client = clientOver();
    return { client, options: { daemon, scope, client } };
  };

  test('terminals, pages and a made-up phone kind are merged, each with its own sign and icon', async () => {
    const { options } = merged();
    const result = await createReferencesProvider(options).candidates(referenceAsked(7, ''));
    expect(result.contextLabel).toBe('Open here');
    // The kind stands once, by its icon: no word of it at the right of a row.
    expect(result.candidates.map(each => [each.replacement, each.badge, each.icon])).toEqual([
      ['%terminal:dev', undefined, REFERENCE_KINDS.terminal.icon],
      ['%browser:shop', undefined, REFERENCE_KINDS.browser.icon],
      ['%phone:pixel', undefined, REFERENCE_KINDS.phone.icon],
    ]);
  });

  test('the % menu is the same list', async () => {
    const { options } = merged();
    const ladder = await createReferencesProvider(options).candidates(referenceAsked(7, ''));
    const percent = await createSurfacesProvider(options).candidates(directAsked('%', ''));
    expect(percent.candidates).toEqual(ladder.candidates);
    expect(percent.contextLabel).toBe('Open here');
  });

  test('while the contract does not list the phone catalog, it is not asked for and the list is terminals and pages', async () => {
    const phones = (REFERENCE_CATALOG_PREFIXES as unknown as string[]).indexOf('%phone');
    (REFERENCE_CATALOG_PREFIXES as unknown as string[]).splice(phones, 1);
    try {
      const client = clientOver();
      const result = await createReferencesProvider({ daemon, scope, client }).candidates(referenceAsked(7, ''));
      expect(replacements(result)).toEqual(['%terminal:dev', '%browser:shop']);
      expect(client.calls.map(call => call.query.prefix).sort()).toEqual(['%browser', '%terminal']);
    } finally {
      (REFERENCE_CATALOG_PREFIXES as unknown as string[]).push('%phone');
    }
  });

  test('a phone catalog nobody provides yet leaves terminals and pages as they are, and is read like the others', async () => {
    const client = clientOver({ ...CATALOGS, '%phone': undefined });
    const result = await createReferencesProvider({ daemon, scope, client }).candidates(referenceAsked(7, ''));
    expect(replacements(result)).toEqual(['%terminal:dev', '%browser:shop']);
    expect(client.calls.map(call => call.query.prefix).sort()).toEqual(['%browser', '%phone', '%terminal']);
  });

  test('a catalog that cannot be read leaves the others on the list', async () => {
    const client = fakeClient((call: RecordedCall) => {
      const prefix = call.query.prefix as ReferenceCatalogPrefix;
      if (prefix === '%phone') throw new Error('phones offline');
      return {
        ferret: call.params.ferretId,
        prefix,
        provided: true,
        entries: CATALOGS[prefix] ?? [],
      };
    });
    const result = await createReferencesProvider({ daemon, scope, client }).candidates(referenceAsked(7, ''));
    expect(replacements(result)).toEqual(['%terminal:dev', '%browser:shop']);
  });
});

describe('the ladder row of icons at the foot of the menu', () => {
  beforeEach(() => writeMdComposePref('off'));
  afterEach(() => writeMdComposePref('on'));

  const renderers: ReactTestRenderer[] = [];
  afterEach(() => {
    run(() => {
      for (const renderer of renderers.splice(0)) renderer.unmount();
    });
  });

  let counter = 0;
  const composerFor = (phone: boolean, sent: string[] = []): ReactTestRenderer => {
    counter += 1;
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
          ferretId={`ferret-ladder-${counter}`}
          phoneEnterKeyPreference="send"
        />,
        clientOver(),
      ),
    );
    renderers.push(view);
    return view;
  };

  const textarea = (view: ReactTestRenderer) => view.root.findByType('textarea');
  const rows = (view: ReactTestRenderer): ReactTestInstance[] => view.root.findAllByProps({ role: 'option' });
  const steps = (view: ReactTestRenderer): ReactTestInstance[] =>
    view.root.findAll(node => node.type === 'button' && node.props['data-step'] !== undefined);
  const heading = (view: ReactTestRenderer): string | undefined => {
    const title = view.root.findAll(node => node.type === 'span' && node.props.className === 'fy-ac-title')[0];
    return title?.children.join('');
  };

  const type = (view: ReactTestRenderer, value: string, caret = value.length): void => {
    run(() => textarea(view).props.onChange({ currentTarget: { value, selectionStart: caret, selectionEnd: caret } }));
  };

  const press = (view: ReactTestRenderer, step: number): { prevented: boolean } => {
    const button = steps(view).find(node => node.props['data-step'] === step);
    if (button === undefined) throw new Error(`no ladder icon for step ${step}`);
    const outcome = { prevented: false };
    run(() =>
      button.props.onPointerDown({
        pointerId: 1,
        preventDefault: () => {
          outcome.prevented = true;
        },
      }),
    );
    run(() => button.props.onPointerUp({ pointerId: 1 }));
    return outcome;
  };

  const widths = [
    ['a computer', false],
    ['the compact (phone) composer', true],
  ] as const;

  describe.each(widths)('on %s', (_name, phone) => {
    test('seven real buttons, one per step, in order, each with its word for a screen reader and as a tooltip', async () => {
      const view = composerFor(phone);
      type(view, '@@@@@har');
      await settleUntil(() => rows(view).length > 0, 'the topics', runAsync);
      const buttons = steps(view);
      expect(buttons.map(button => button.props['data-step'])).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(buttons.map(button => button.props['aria-label'])).toEqual([
        'Files, 1 time @',
        'Ferrets, 2 times @',
        'Agenda, 3 times @',
        'Tasks, 4 times @',
        'Topics, 5 times @',
        'Projects, 6 times @',
        'Open here, 7 times @',
      ]);
      expect(buttons.map(button => button.props.title)).toEqual(buttons.map(button => button.props['aria-label']));
      for (const button of buttons) {
        expect(button.props.type).toBe('button');
        // The icon and the number are drawn for the eye; the button's own word is what a screen reader reads.
        const hidden = button.findAll(
          node => node.props['aria-hidden'] === 'true' || node.props['aria-hidden'] === true,
        );
        expect(hidden.length, `step ${String(button.props['data-step'])}`).toBeGreaterThanOrEqual(2);
        expect(button.props.tabIndex).not.toBe(-1);
      }
    });

    test('the step the caret is in is marked, and only that one', async () => {
      const view = composerFor(phone);
      type(view, '@@@@@har');
      await settleUntil(() => rows(view).length > 0, 'the topics', runAsync);
      expect(
        steps(view)
          .filter(button => button.props['data-active'] === true)
          .map(button => button.props['data-step']),
      ).toEqual([5]);
      expect(heading(view)).toBe('Topics');
    });

    test('a press changes the step and keeps the typed words: @@@har becomes @@@@@har and lists topics matching har', async () => {
      const view = composerFor(phone);
      type(view, '@@@har');
      await settleUntil(() => rows(view).length > 0, 'the agenda', runAsync);
      expect(heading(view)).toBe('Agenda');
      const outcome = press(view, 5);
      // The pointer never takes the caret (or a phone's keyboard) away from the message box.
      expect(outcome.prevented).toBe(true);
      expect(textarea(view).props.value).toBe('@@@@@har');
      await settleUntil(() => heading(view) === 'Topics' && rows(view).length > 0, 'the topics', runAsync);
      expect(rows(view).map(row => row.props['data-kind'])).toEqual(['topic']);
      expect(
        steps(view)
          .filter(button => button.props['data-active'] === true)
          .map(button => button.props['data-step']),
      ).toEqual([5]);
    });

    test('the words after the caret stay too, and the caret stays at the end of what it followed', async () => {
      const view = composerFor(phone);
      type(view, 'look @@@har and more', 'look @@@har'.length);
      await settleUntil(() => rows(view).length > 0, 'the agenda', runAsync);
      press(view, 6);
      expect(textarea(view).props.value).toBe('look @@@@@@har and more');
      // The query is still "har" and the token is still the one under the caret: it lists projects matching har.
      await settleUntil(() => heading(view) === 'Projects' && rows(view).length > 0, 'the projects', runAsync);
      expect(rows(view).map(row => row.props['data-kind'])).toEqual(['project']);
    });

    test('a press can also go down: @@@@@@@ to @', async () => {
      const view = composerFor(phone);
      type(view, 'x @@@@@@@dev');
      await settleUntil(() => rows(view).length > 0, 'open here', runAsync);
      expect(heading(view)).toBe('Open here');
      press(view, 1);
      expect(textarea(view).props.value).toBe('x @dev');
    });

    test('the menu of a direct sign has the ladder too, with its step marked, and a press swaps the sign for the @ run', async () => {
      const view = composerFor(phone);
      type(view, '#har');
      await settleUntil(() => rows(view).length > 0, 'the topics', runAsync);
      expect(steps(view)).toHaveLength(7);
      expect(
        steps(view)
          .filter(button => button.props['data-active'] === true)
          .map(button => button.props['data-step']),
      ).toEqual([5]);
      press(view, 7);
      expect(textarea(view).props.value).toBe('@@@@@@@har');
    });

    test('% marks "Open here", and ~ draws no ladder at all (loops are not on it)', async () => {
      const view = composerFor(phone);
      type(view, '%d');
      await settleUntil(() => rows(view).length > 0, 'open here', runAsync);
      expect(heading(view)).toBe('Open here');
      expect(
        steps(view)
          .filter(button => button.props['data-active'] === true)
          .map(button => button.props['data-step']),
      ).toEqual([7]);
      type(view, '~no');
      await settleUntil(() => rows(view).length > 0 && heading(view) === '~ loops', 'the loops', runAsync);
      expect(steps(view)).toHaveLength(0);
    });

    test('pressing the step already shown rewrites nothing', async () => {
      const view = composerFor(phone);
      type(view, '@@@@@har');
      await settleUntil(() => rows(view).length > 0, 'the topics', runAsync);
      press(view, 5);
      expect(textarea(view).props.value).toBe('@@@@@har');
    });

    test('a keyboard press (a click with no pointer) works too', async () => {
      const view = composerFor(phone);
      type(view, '@@@har');
      await settleUntil(() => rows(view).length > 0, 'the agenda', runAsync);
      const button = steps(view).find(node => node.props['data-step'] === 4);
      run(() => button?.props.onClick({ detail: 0 }));
      expect(textarea(view).props.value).toBe('@@@@har');
    });

    test('the menu of 5, 6 and 7 preselects its first row like @@ to @@@@ do; Enter takes it', async () => {
      const view = composerFor(phone);
      type(view, '@@@@@');
      await settleUntil(() => rows(view).length > 0, 'the topics', runAsync);
      expect(rows(view).map(row => row.props['aria-selected'])).toEqual([true]);
      type(view, '@@@@@@@');
      await settleUntil(() => heading(view) === 'Open here' && rows(view).length === 3, 'open here', runAsync);
      // A terminal, a page and a phone, in one list, the first row chosen.
      expect(rows(view).map(row => row.props['aria-selected'])).toEqual([true, false, false]);
    });

    test('eight @ open no menu and Enter sends the text', async () => {
      const sent: string[] = [];
      const view = composerFor(phone, sent);
      type(view, '@@@@@@@@');
      await runAsync(async () => new Promise<void>(done => setTimeout(done, 10)));
      expect(rows(view)).toHaveLength(0);
      expect(steps(view)).toHaveLength(0);
      await runAsync(async () =>
        textarea(view).props.onKeyDown({
          key: 'Enter',
          shiftKey: false,
          nativeEvent: { isComposing: false },
          preventDefault: () => undefined,
        }),
      );
      expect(sent).toEqual(['@@@@@@@@']);
    });
  });

  test('the style: a step is a 44px target on a phone, and the old header legend is gone', () => {
    const css = readFileSync(new URL('../../../../app/chat/chat.css', import.meta.url), 'utf8');
    expect(css).toContain('.fy-ac-step');
    // The phone's media block (the one that names the step) gives it the 44px floor, both ways.
    const phoneRule =
      /@media \(pointer: coarse\), \(max-width: 700px\) \{[^@]*?\.fy-ac-step \{[^}]*\}/u.exec(css)?.[0] ?? '';
    expect(phoneRule).toContain('min-height: 44px');
    expect(phoneRule).toContain('min-width: 44px');
    expect(css).not.toContain('.fy-ac-tier');
  });
});
