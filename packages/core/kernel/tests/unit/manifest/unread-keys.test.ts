import { expect, test } from 'bun:test';
import { definePlugin, unreadKeyProblems } from '../../../manifest/index.ts';

const base = { id: 'probe', title: 'Probe', version: '5.0.0', api: 5, core: false, kinds: [] } as const;

test('a key the host does not read is named, with where it most likely belonged', () => {
  // The Mailbox wrote its state beside `data` instead of in it: the host read no file, so every ledger call refused.
  expect(unreadKeyProblems({ ...base, data: { publishes: [] }, state: [] })).toEqual([
    'plugin probe: "state" is not a key the host reads from a manifest, so what it declares is never used (did you mean data.state?)',
  ]);
});

test('a key inside a section the host reads nothing from is named too', () => {
  expect(unreadKeyProblems({ ...base, data: { states: [] } })).toEqual([expect.stringContaining('"data.states"')]);
  expect(unreadKeyProblems({ ...base, actions: { route: [] } })).toEqual([expect.stringContaining('"actions.route"')]);
  expect(unreadKeyProblems({ ...base, hooks: { take: [] } })).toEqual([expect.stringContaining('"hooks.take"')]);
  expect(unreadKeyProblems({ ...base, ui: { screen: [] } })).toEqual([expect.stringContaining('"ui.screen"')]);
});

test('every key the manifest type has is accepted, and a plain manifest has no problem', () => {
  expect(unreadKeyProblems({ ...base })).toEqual([]);
  expect(
    unreadKeyProblems({ ...base, data: { state: [], config: [], publishes: [] }, priority: 50, doctor: [] }),
  ).toEqual([]);
});

test('definePlugin never throws at run time for a stray key (one odd key must not keep a daemon from starting)', () => {
  expect(() => definePlugin({ ...base, state: [] } as never)).not.toThrow();
});

test('the type refuses a stray top-level key at the declaration', () => {
  // @ts-expect-error `state` is not a key of a manifest: it belongs in `data`
  definePlugin({ ...base, state: [] });
});
