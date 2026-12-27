/**
 * `conversation.keep-words`: the shared action Projects' "Ask a ferret about this" calls. The words go to the END of the named
 * ferret's own unsent words (after a blank line), in that machine's scope only, and are never sent.
 */
import { describe, expect, test } from 'bun:test';
import { daemonFerretScope } from '@ferretry/app';
import { CONVERSATION_KEEP_WORDS_HOOK, CONVERSATION_PROVIDED_APP_HOOKS } from '../../../../contract/app-hooks.ts';
import { keepWordsFor } from '../../../../app/composer/keep-words-hook.ts';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';

describe('conversation.keep-words', () => {
  test('the provided value passes the contract narrowing; anything else does not', () => {
    const narrow = CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_KEEP_WORDS_HOOK];
    expect(narrow(keepWordsFor('m1'))).toBe(true);
    expect(narrow({})).toBe(false);
    expect(narrow(undefined)).toBe(false);
  });

  test('a half-written message stands FIRST, the words after a blank line (keepWords adds one space after it); an empty box gets the words as they are', () => {
    const store = new DaemonDraftStore();
    const half = daemonFerretScope({ daemonId: 'm-keep-1' }, 'f-a');
    store.save(half, 'why does this');
    keepWordsFor('m-keep-1', store).keep('f-a', 'src/a.ts:2-3\n\n> one\n\n');
    expect(store.load(half)).toBe('why does this \n\nsrc/a.ts:2-3\n\n> one\n\n');

    keepWordsFor('m-keep-1', store).keep('f-empty', 'src/b.ts\n\n');
    expect(store.load(daemonFerretScope({ daemonId: 'm-keep-1' }, 'f-empty'))).toBe('src/b.ts\n\n');
  });

  test('goes to the named ferret on the named machine only, and blank words or a blank ferret do nothing', () => {
    const store = new DaemonDraftStore();
    const keep = keepWordsFor('m-keep-2', store).keep;
    keep('f-a', 'hello');
    keep('', 'lost');
    keep('f-b', '   ');
    expect(store.load(daemonFerretScope({ daemonId: 'm-keep-2' }, 'f-a'))).toBe('hello');
    expect(store.load(daemonFerretScope({ daemonId: 'm-keep-2' }, 'f-b'))).toBe('');
    expect(store.load(daemonFerretScope({ daemonId: 'other' }, 'f-a'))).toBe('');
  });

  test('a kept text over 16,000 characters stays in the box when words are kept after it, and both stand after a reload', () => {
    const held = new Map<string, string>();
    const storage: DraftStorage = {
      getItem: key => held.get(key) ?? null,
      setItem: (key, value) => void held.set(key, value),
    };
    const long = `${'a long paste of notes. '.repeat(800)}the end`;
    expect(long.length).toBeGreaterThan(16_000);
    const scope = daemonFerretScope({ daemonId: 'm-keep-3' }, 'f-a');
    const before = new DaemonDraftStore(storage);
    before.save(scope, long);
    keepWordsFor('m-keep-3', before).keep('f-a', 'src/a.ts:2-3\n\n> one\n\n');
    // A reload: a new store over the same browser storage.
    const after = new DaemonDraftStore(storage).load(scope);
    expect(after.startsWith(long)).toBe(true);
    expect(after.endsWith('src/a.ts:2-3\n\n> one\n\n')).toBe(true);
    expect(after.length).toBeGreaterThan(long.length);
  });
});
