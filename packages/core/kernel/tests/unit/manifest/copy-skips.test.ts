import { describe, expect, test } from 'bun:test';
import { defineState } from '../../../contract/define.ts';
import { placeCovers } from '../../../contract/copies.ts';
import { composeCopySkips, skipFor } from '../../../manifest/copy-skips.ts';
import { definePlugin } from '../../../manifest/index.ts';

const plugin = (id: string, extra: Record<string, unknown> = {}) =>
  definePlugin({ id, title: id, version: '5.0.0', api: 5, core: false, kinds: [], ...extra });

describe('what a copy of the home never takes', () => {
  test('a private place of a plugin is skipped, because it is on the list the fence reads', () => {
    const logins = plugin('logins', {
      privacy: { private: ['credentials'] },
      data: { state: [defineState({ name: 'credentials', path: 'credentials/*', store: 'opaque', format: 1 })] },
    });
    expect(composeCopySkips([logins])).toEqual([{ place: 'state/logins/credentials', why: 'private' }]);
  });

  test('a harness home, a download folder and a def that says another program writes it are skipped as outside writers', () => {
    const harness = plugin('claude-code', {
      permissions: { roots: ['agent-homes', 'downloads', 'work'] },
      data: {
        state: [
          defineState({ name: 'historyPool', path: 'history-pool/*', store: 'opaque', format: 1 }),
          defineState({ name: 'leases', path: 'leases/*', store: 'opaque', format: 1, outsideWriter: true }),
          defineState({ name: 'settings', path: 'settings.json', store: 'json', format: 1 }),
        ],
      },
    });
    const places = composeCopySkips([harness]).map(skip => skip.place);
    expect(places).toEqual([
      'state/claude-code/agent-homes',
      'state/claude-code/downloads',
      'state/claude-code/leases',
    ]);
    expect(composeCopySkips([harness]).every(skip => skip.why === 'outside-writer')).toBe(true);
  });

  test('a place that is both private and outside-written says private, once', () => {
    const both = plugin('both', {
      permissions: { roots: ['downloads'] },
      privacy: { private: ['downloads'] },
    });
    expect(composeCopySkips([both])).toEqual([{ place: 'state/both/downloads', why: 'private' }]);
  });

  test('a store nobody named is in the copy by itself', () => {
    const fresh = plugin('fresh', {
      data: { state: [defineState({ name: 'notes', path: 'notes.json', store: 'json', format: 1 })] },
    });
    expect(skipFor(composeCopySkips([fresh]), 'state/fresh/notes.json')).toBeUndefined();
  });

  test('a place covers itself and what is under it, a * stands for one segment, and a sibling is not covered', () => {
    expect(placeCovers('state/a/b', 'state/a/b')).toBe(true);
    expect(placeCovers('state/a/b', 'state/a/b/c/d')).toBe(true);
    expect(placeCovers('state/a/b', 'state/a/bc')).toBe(false);
    expect(placeCovers('state/a/b', 'state/a')).toBe(false);
    expect(placeCovers('state/ferrets/sessions/*/environment.json', 'state/ferrets/sessions/f1/environment.json')).toBe(
      true,
    );
    expect(
      placeCovers('state/ferrets/sessions/*/environment.json', 'state/ferrets/sessions/f1/turns/turn-001.md'),
    ).toBe(false);
    expect(placeCovers('state/ferrets/sessions/*/environment.json', 'state/ferrets/sessions/environment.json')).toBe(
      false,
    );
  });
});
