import { expect, test } from 'bun:test';
import type { HookDecls } from '../../../src/hooks/decls.ts';
import { SHOWN_MENU_TARGETS, SHOWN_TEXT_TARGETS, unshownHooks } from '../../../src/hooks/wired.ts';

const hooks = (value: Partial<HookDecls>): HookDecls => value as HookDecls;

test('a registration for a target that something draws is not reported', () => {
  expect(
    unshownHooks(
      hooks({
        contextMenus: [{ id: 'a', on: 'ferret', label: 'A' }],
        postProcessing: [
          { id: 'b', on: 'ferret-message' },
          { id: 'c', on: 'agenda-text' },
        ],
      }),
    ),
  ).toEqual([]);
  expect(unshownHooks(undefined)).toEqual([]);
});

test('a registration for a target nothing draws yet is named, once, so the author is told it is not shown anywhere', () => {
  expect(
    unshownHooks(
      hooks({
        contextMenus: [
          { id: 'a', on: 'task', label: 'A' },
          { id: 'b', on: 'task', label: 'B' },
          { id: 'c', on: 'ask', label: 'C' },
          { id: 'd', on: 'ferret', label: 'D' },
        ],
        postProcessing: [{ id: 'e', on: 'terminal-output' }],
      }),
    ),
  ).toEqual(['menu rows on task, ask', 'text changes on terminal-output']);
});

test('the shown lists are what the call sites draw today (docs/code-plugins.md lists the same)', () => {
  expect([...SHOWN_MENU_TARGETS]).toEqual(['ferret']);
  expect([...SHOWN_TEXT_TARGETS]).toEqual(['ferret-message', 'agenda-text']);
});
