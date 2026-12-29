/** The `+` project menu: opens in every mode, offers live projects by handle, hides an archived one until typed exactly. */
import { describe, expect, it } from 'bun:test';
import type { ReferenceCatalogEntry, ReferenceCatalogPrefix } from '../../../../contract/index.ts';
import {
  COMPOSER_DIRECT_ONLY_MARKS,
  type ComposerTriggerMatch,
  composerSuggestionSwitches,
  composerSuggestionsAllow,
  detectComposerTrigger,
  rankComposerCandidates,
} from '../../../../app/composer/composer-autocomplete.ts';
import { createDirectReferenceProviders } from '../../../../app/composer/composer-autocomplete-providers.ts';
import { daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { type RecordedCall, fakeClient } from '../../../support/app/fake-client.ts';

const daemon = daemonConnection('daemon-a');
const scope = daemonFerretScope(daemon, 'ferret-1');

const PROJECTS: readonly ReferenceCatalogEntry[] = [
  { token: 'ferretry', label: 'Ferretry', detail: '/work/ferretry' },
  { token: 'new-name', label: 'New Name', detail: '/work/new', aliases: ['old-name'] },
  { token: 'shelved', label: 'Shelved', detail: '/work/shelved', closed: true },
];

const providerOver = (catalogs: Partial<Record<ReferenceCatalogPrefix, readonly ReferenceCatalogEntry[]>>) => {
  const client = fakeClient((call: RecordedCall) => {
    const prefix = call.query.prefix as ReferenceCatalogPrefix;
    return {
      ferret: call.params.ferretId,
      prefix,
      provided: catalogs[prefix] !== undefined,
      entries: catalogs[prefix] ?? [],
    };
  });
  const provider = createDirectReferenceProviders({ daemon, scope, client }).find(each => each.trigger === '+');
  if (provider === undefined) throw new Error('no + provider');
  return { provider, client };
};

const plus = (query: string): { query: string; match: ComposerTriggerMatch; signal: AbortSignal } => ({
  query,
  match: { trigger: '+', triggerText: '+', query, start: 0, end: query.length + 1, caret: query.length + 1 },
  signal: new AbortController().signal,
});

describe('the + project menu', () => {
  it('reads the + catalog and offers live projects by handle: name, then handle and folder', async () => {
    const { provider, client } = providerOver({ '+': PROJECTS });
    const result = await provider.candidates(plus(''));
    expect(result.candidates.map(each => each.replacement)).toEqual(['+ferretry', '+new-name']);
    expect(result.candidates[0]).toMatchObject({
      label: 'Ferretry',
      detail: '+ferretry · /work/ferretry',
      kind: 'project',
    });
    expect(client.calls.map(call => call.query.prefix)).toEqual(['+']);
  });

  it('hides an archived project until its handle is typed exactly, then says archived', async () => {
    const { provider } = providerOver({ '+': PROJECTS });
    expect((await provider.candidates(plus('shel'))).candidates.map(each => each.replacement)).not.toContain(
      '+shelved',
    );
    const exact = await provider.candidates(plus('SHELVED'));
    expect(exact.candidates.find(each => each.replacement === '+shelved')).toMatchObject({ badge: 'archived' });
  });

  it('finds a renamed project by its old handle, and always inserts the current one', async () => {
    const { provider } = providerOver({ '+': PROJECTS });
    const result = await provider.candidates(plus('old-name'));
    expect(rankComposerCandidates(result.candidates, 'old-name', result.limit).map(each => each.replacement)).toEqual([
      '+new-name',
    ]);
  });

  it('inserts nothing for a handle the grammar cannot write, and offers nothing when nobody provides the menu', async () => {
    const odd = providerOver({ '+': [{ token: 'Bad Handle!', label: 'x' }] });
    expect((await odd.provider.candidates(plus(''))).candidates).toEqual([]);
    const none = providerOver({});
    const result = await none.provider.candidates(plus(''));
    expect(result.candidates).toEqual([]);
    expect(result.notice).toBeUndefined();
  });
});

describe('+ opens in every "Open suggestions with" mode', () => {
  const caretAt = (text: string) => ({ start: text.length, end: text.length });

  it.each(['ladder', 'symbols', 'both'] as const)('in the %s mode', keys => {
    const switches = composerSuggestionSwitches(keys, false);
    const found = detectComposerTrigger('ask +fer', caretAt('ask +fer'));
    expect(found).toMatchObject({ trigger: '+', query: 'fer' });
    expect(composerSuggestionsAllow(switches, found as ComposerTriggerMatch)).toBe(true);
  });

  it('only where the grammar would read a token: C++, a+b, +1 and a bare + open nothing', () => {
    for (const text of ['C++x', 'a+b', '+1', '+', 'call +1555', 'x ++y'])
      expect(detectComposerTrigger(text, caretAt(text))).toBeNull();
  });

  it('is a rung of the ladder now (@@@@@@), so the marks taught beside it are the ones without a rung', () => {
    expect(COMPOSER_DIRECT_ONLY_MARKS).toEqual([{ trigger: '~', label: 'Loops' }]);
  });
});
