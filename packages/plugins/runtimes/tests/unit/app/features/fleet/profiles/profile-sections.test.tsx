/**
 * The first view of the profile editor, in plain words: Model, Instructions, Tools, Settings and hooks, and what is taken
 * from another profile — each with its Add and a Remove on every row — and the one fold that keeps the old bag of components.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ProfileDraftView, ResolvedEntry } from '../../../../../../contract/index.ts';
import { ProfilesTab } from '../../../../../../app/features/fleet/profiles/profiles-tab.tsx';
import type { Mounted } from '../../../../support/dom.ts';
import { profile, profileCatalog, stack, studioCatalog } from '../components/catalog-fixture.ts';
import { click, mountSettled, scriptedMachine, TAB_PATH, tabProps, text } from '../components/view-support.tsx';
import { openOrder } from './order-fold.ts';

let mounted: Mounted | undefined;
beforeEach(() => window.history.replaceState(null, '', TAB_PATH));
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.replaceState(null, '', '/');
});

const MIX = [
  'hooks/Format on save',
  'mcp/github',
  'modelSets/Claude models',
  'skills/My skills',
  'settings/Claude settings',
  'instructions/Main instructions',
  'profile/Review',
];

const entry = (overrides: Partial<ResolvedEntry>): ResolvedEntry => ({
  harness: 'claude-code',
  field: 'settings',
  key: 'permissions.defaultMode',
  value: 'acceptEdits',
  from: 'settings/Claude settings',
  overridden: [],
  ...overrides,
});

const preview = (resolved: readonly ResolvedEntry[] = []): ProfileDraftView => ({
  harnesses: [stack('claude-code'), stack('codex')],
  scope: { kind: 'scoped', scope: 'claude-code' },
  resolved: [...resolved],
});

const machineWith = (resolved?: readonly ResolvedEntry[]) =>
  scriptedMachine({
    catalog: studioCatalog({
      profiles: profileCatalog([
        profile('Mix', MIX, { scope: { kind: 'scoped', scope: 'claude-code' } }),
        profile('Review', ['mcp/notes']),
      ]),
    }),
    preview: preview(resolved),
  });

const open = async (machine = machineWith(), row = 'Mix') => {
  mounted = await mountSettled(<ProfilesTab {...tabProps(machine)} />);
  await click(mounted.container, `[data-profile-row="${row}"]`);
  return mounted.container;
};

const must = <T,>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
};

/** Everything of the editor that is not behind the fold. */
const firstView = (root: ParentNode): string => {
  const copy = must(root.querySelector<HTMLElement>('[data-profile-editor]')).cloneNode(true) as HTMLElement;
  for (const fold of copy.querySelectorAll('[data-fold]')) fold.remove();
  return copy.textContent ?? '';
};

const itemsOf = (root: ParentNode, section: string): string[] =>
  [
    ...must(root.querySelector(`[data-setup-section="profile-${section}"]`)).querySelectorAll('[data-section-item]'),
  ].map(row => row.getAttribute('data-section-item') ?? '');

describe('the profile editor, first view', () => {
  it('files every kind under its section, in one order, with the quiet words after the name', async () => {
    const root = await open();
    const titles = [...root.querySelectorAll('[data-profile-sections] [data-section-head] h4')].map(
      each => each.textContent,
    );
    expect(titles).toEqual(['Model', 'Instructions', 'Tools', 'Settings and hooks', 'Taken from another profile']);
    expect(itemsOf(root, 'model')).toEqual(['modelSets/Claude models']);
    expect(itemsOf(root, 'instructions')).toEqual(['instructions/Main instructions']);
    expect(itemsOf(root, 'tools')).toEqual(['mcp/github', 'skills/My skills']);
    expect(itemsOf(root, 'settings')).toEqual(['hooks/Format on save', 'settings/Claude settings']);
    expect(itemsOf(root, 'profiles')).toEqual(['profile/Review']);
    expect(text(root, '[data-section-item="mcp/github"]')).toContain('github · MCP server');
    expect(text(root, '[data-section-item="skills/My skills"]')).toContain('Skill');
    expect(text(root, '[data-section-item="hooks/Format on save"]')).toContain('Hook');
    expect(text(root, '[data-section-item="settings/Claude settings"]')).toContain('Settings · Claude only');
    expect(root.querySelectorAll('[data-section-add]')).toHaveLength(5);
  });

  it('says what an empty section means, and offers another profile only where there is one', async () => {
    const root = await open(machineWith(), 'Review');
    for (const [section, words] of [
      ['model', 'The tool picks the model.'],
      ['instructions', 'None. Ferrets work without extra instructions.'],
      ['settings', 'None.'],
    ] as const)
      expect(text(root, `[data-section-empty="${section}"]`)).toBe(words);
    // The other profile in the library makes the last section worth drawing.
    expect(text(root, '[data-section-empty="profiles"]')).toBe('None.');
    await mounted?.unmount();
    const alone = scriptedMachine({
      catalog: studioCatalog({ profiles: profileCatalog([profile('Solo', ['mcp/github'])]) }),
      preview: preview(),
    });
    const only = await open(alone, 'Solo');
    expect(only.querySelector('[data-section-add="profiles"]')).toBeNull();
    expect(only.querySelectorAll('[data-section-add]')).toHaveLength(4);
  });

  it('removes an item with its own Remove, named for it, and says so', async () => {
    const root = await open();
    const remove = must(root.querySelector('[data-section-remove="mcp/github"]'));
    expect(remove.getAttribute('aria-label')).toBe('Remove github');
    await click(root, '[data-section-remove="mcp/github"]');
    expect(itemsOf(root, 'tools')).toEqual(['skills/My skills']);
    expect(text(root, '[data-profile-said]')).toBe('Removed github.');
    expect(root.textContent).toContain('Unsaved changes');
  });

  it('opens the picker narrowed to the section, and what it adds lands in that section', async () => {
    const root = await open(machineWith(), 'Review');
    await click(root, '[data-section-add="tools"]');
    const picker = must(document.querySelector('[data-profile-picker]'));
    const shown = [...picker.querySelectorAll('[data-library-item]')].map(row => row.getAttribute('data-library-item'));
    expect(shown).toEqual(['mcp/github', 'mcp/notes', 'skills/My skills']);
    expect(picker.querySelector('[data-library-kind]')).not.toBeNull();
    await click(picker, '[data-library-add="skills/My skills"]');
    await click(picker, '[data-picker-done]');
    expect(itemsOf(root, 'tools')).toEqual(['mcp/notes', 'skills/My skills']);
    // One kind: the section already chose, so there is no kind menu.
    await click(root, '[data-section-add="model"]');
    const models = must(document.querySelector('[data-profile-picker]'));
    expect(
      [...models.querySelectorAll('[data-library-item]')].map(row => row.getAttribute('data-library-item')),
    ).toEqual(['modelSets/Claude models']);
    expect(models.querySelector('[data-library-kind]')).toBeNull();
    await click(models, '[data-picker-done]');
    // The fold's own library is not narrowed by it.
    await openOrder(root);
    expect(root.querySelectorAll('[data-profile-library] [data-library-item]').length).toBeGreaterThan(5);
  });

  it('says in a plain line who wins, and sums the order up on the closed fold', async () => {
    const root = await open(
      machineWith([
        entry({ overridden: [{ value: 'plan', from: 'instructions/Main instructions' }] }),
        entry({ key: 'model', overridden: [{ value: 'x', from: 'instructions/Main instructions' }] }),
      ]),
    );
    expect(text(root, '[data-profile-wins]')).toBe(
      'Claude settings wins over Main instructions for permissions.defaultMode and model',
    );
    expect(text(root, '[data-fold="profile-order"] [data-fold-summary]')).toBe('7 items, 1 overrides another');
  });

  it('keeps every technical word, the library and the file behind the fold', async () => {
    const root = await open(
      machineWith([entry({ overridden: [{ value: 'plan', from: 'instructions/Main instructions' }] })]),
    );
    const view = firstView(root);
    for (const word of ['component', 'layer', 'scope', 'resolved', 'override', 'harness', 'bag', 'config/', '.yaml'])
      expect(view.toLowerCase()).not.toContain(word);
    expect(root.querySelector('[data-profile-library]')).toBeNull();
    expect(root.querySelector('[data-profile-file]')).toBeNull();
    // The save bar and a refusal are never behind it.
    expect(root.querySelector('[data-change-submit]')).not.toBeNull();
    await openOrder(root);
    expect(root.querySelector('[data-profile-library]')).not.toBeNull();
    expect(text(root, '[data-profile-file]')).toContain('config/profiles/Mix.yaml');
    expect(text(root, '[data-profile-scope]')).toContain('Claude only');
  });

  it('keeps the draft and the live line when the fold is closed and opened again', async () => {
    const root = await open();
    await openOrder(root);
    await click(root, '[data-profile-item="mcp/github"] [data-item-move="up"]');
    expect(document.activeElement?.closest('[data-profile-item]')?.getAttribute('data-profile-item')).toBe(
      'mcp/github',
    );
    await openOrder(root);
    expect(root.querySelector('[data-profile-contents]')).toBeNull();
    expect(text(root, '[data-profile-said]')).toBe('Moved github to position 1 of 7.');
    await click(root, '[data-section-remove="mcp/github"]');
    await openOrder(root);
    expect(root.querySelector('[data-profile-item="mcp/github"]')).toBeNull();
  });

  it('shows a refusal, and the name of a new profile, outside the fold', async () => {
    const machine = scriptedMachine({
      catalog: studioCatalog({
        profiles: profileCatalog([
          profile('Mix', MIX, { scope: { kind: 'scoped', scope: 'claude-code' } }),
          profile('Codex', ['mcp/github'], { scope: { kind: 'scoped', scope: 'codex' } }),
        ]),
      }),
      preview: preview(),
    });
    const root = await open(machine);
    await click(root, '[data-section-add="profiles"]');
    const picker = must(document.querySelector('[data-profile-picker]'));
    await click(picker, '[data-library-add="profile/Codex"]');
    expect(must(picker.querySelector('[data-catalog-note="picker-refused"]')).textContent).toContain('Codex only');
    await click(picker, '[data-picker-done]');
    expect(firstView(root)).toContain('A profile can’t mix Claude-only and Codex-only content.');
    expect(itemsOf(root, 'profiles')).toEqual(['profile/Review']);
    await click(root, '[data-catalog-back]');
    await click(root, '[data-profile-new]');
    expect(root.querySelector('[data-profile-name]')).not.toBeNull();
    expect(firstView(root)).toContain('Profile name');
  });
});
