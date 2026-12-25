import { closeBox, labelOf, openBox, optionsOpen } from '../../../../support/select-box.ts';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { openOrder } from './order-fold.ts';
import type { ProfileDraftView, ResolvedEntry } from '../../../../../../contract/index.ts';
import { ProfilesTab } from '../../../../../../app/features/fleet/profiles/profiles-tab.tsx';
import { LoginListSchema } from '@ferretry/plugin-logins/contract';
import {
  type Call,
  COMMITTED,
  credential,
  LANDED_FILE,
  ROLLBACK_INCOMPLETE,
  ROLLED_BACK,
  stagedFrom,
  UNRESTORED_PATH,
} from '../account-support.ts';
import type { RuntimesClient } from '../../../../../../app/lib/client.ts';
import { interact, type Mounted, mount } from '../../../../support/dom.ts';
import {
  profile,
  profileCatalog,
  runtime,
  runtimeCatalog,
  stack,
  studioCatalog,
} from '../components/catalog-fixture.ts';
import {
  choose,
  click,
  followHash,
  type Machine,
  machineClient,
  mountSettled,
  PREVIEW,
  scriptedMachine,
  settle,
  stagedChanges,
  submit,
  TAB_PATH,
  tabProps,
  text,
  type,
} from '../components/view-support.tsx';

let mounted: Mounted | undefined;
beforeEach(() => window.history.replaceState(null, '', TAB_PATH));
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.replaceState(null, '', '/');
});

const open = async (machine: Machine = scriptedMachine(), overrides: Parameters<typeof tabProps>[1] = {}) => {
  mounted = await mountSettled(<ProfilesTab {...tabProps(machine, overrides)} />);
  return mounted.container;
};

const must = <T,>(value: T | null | undefined, what = 'element'): T => {
  if (value === null || value === undefined) throw new Error(`missing ${what}`);
  return value;
};

const resolvedEntry = (overrides: Partial<ResolvedEntry>): ResolvedEntry => ({
  harness: 'claude-code',
  field: 'settings',
  key: 'permissions.defaultMode',
  value: 'acceptEdits',
  from: 'settings/Claude settings',
  overridden: [],
  ...overrides,
});

/** What the daemon answers for Default's contents: Claude settings overrides the instructions' key. */
const defaultPreview = (overrides: Partial<ProfileDraftView> = {}): ProfileDraftView => ({
  harnesses: [stack('claude-code'), stack('codex')],
  scope: { kind: 'scoped', scope: 'claude-code' },
  resolved: [
    resolvedEntry({ field: 'mcp', key: 'github', value: 'npx -y github', from: 'mcp/github' }),
    resolvedEntry({ overridden: [{ value: 'plan', from: 'instructions/Main instructions' }] }),
    resolvedEntry({ field: 'env', key: 'env.API_KEY', value: '‹hidden›', hidden: true }),
    resolvedEntry({ harness: 'codex', field: 'mcp', key: 'github', value: 'npx', from: 'mcp/github' }),
  ],
  ...overrides,
});

const rows = (root: ParentNode): string[] =>
  [...root.querySelectorAll('[data-profile-item]')].map(row => row.getAttribute('data-profile-item') ?? '');

const drag = async (target: Element, kind: 'dragstart' | 'dragover' | 'drop' | 'dragend'): Promise<void> => {
  await interact(async () => {
    target.dispatchEvent(new Event(kind, { bubbles: true, cancelable: true }));
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

/** A full drag: pick `from` up, pass over `over`, drop there, let go. */
const dragTo = async (from: Element, over: Element): Promise<void> => {
  await drag(from, 'dragstart');
  await drag(over, 'dragover');
  await drag(over, 'drop');
  await drag(from, 'dragend');
};

const q = (root: ParentNode, selector: string): Element => must(root.querySelector(selector), selector);

describe('ProfilesTab — list', () => {
  it('leads each profile with its name, scope badge, size and what runs on it', async () => {
    const root = await open();
    expect(root.querySelector('h3')).toBeNull(); // the tab's own title is the Settings shell's one heading
    expect(root.textContent).toContain('3 profiles');
    expect(text(root, '[data-profile-row="Default"] [data-component-badges]')).toBe('Claude only');
    expect(text(root, '[data-profile-row="Default"]')).toContain('4 items · 4 parts · used by 3 runtimes');
    expect(text(root, '[data-profile-row="Review"]')).toContain('used by 1 runtime');
  });

  it('offers a new profile on an empty machine', async () => {
    const root = await open(scriptedMachine({ catalog: studioCatalog({ profiles: profileCatalog([]) }) }));
    expect(root.textContent).toContain('No profiles yet');
    expect(root.textContent).toContain('A profile is a bag of components');
    await click(root, '[data-profile-new]');
    await openOrder(root);
    expect(root.querySelector('[data-profiles-page="new"]')).not.toBeNull();
  });

  it('shows Reading… first, and why when the read fails', async () => {
    const never: RuntimesClient = { call: () => new Promise(() => undefined) };
    mounted = await mount(<ProfilesTab {...tabProps(scriptedMachine(), { client: never })} />);
    expect(mounted.container.textContent).toContain('Reading studio-mac’s profiles…');
    await mounted.unmount();
    const root = await open(scriptedMachine({ readFails: new Error('down') }));
    expect(root.textContent).toContain('did not answer');
    await click(root, '[data-catalog-retry]');
  });

  it('opens the profile a link names, now and on a hash change', async () => {
    window.history.replaceState(null, '', `${TAB_PATH}#machines/studio-mac/profiles/Review`);
    const root = await open();
    expect(text(root, 'h3')).toBe('Review');
    await followHash('#machines/studio-mac/profiles/Default');
    expect(text(root, 'h3')).toBe('Default');
    await followHash('#machines/studio-mac/profiles/Nope');
    expect(root.querySelector('h3')).toBeNull(); // the tab's own title is the Settings shell's one heading
  });
});

describe('ProfilesTab — the profile page', () => {
  it('shows the contents in order with override chips, the library, its scope and where it is used', async () => {
    const machine = scriptedMachine({ preview: defaultPreview() });
    const root = await open(machine);
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    expect(text(root, 'h3')).toBe('Default');
    expect(rows(root)).toEqual([
      'instructions/Main instructions',
      'mcp/github',
      'settings/Claude settings',
      'modelSets/Claude models',
    ]);
    expect(text(root, '[data-profile-scope]')).toContain('Claude only');
    expect(text(root, '[data-profile-scope]')).toContain('derived from the contents');
    expect(text(root, '[data-profile-box]')).toContain('4 items · later overrides earlier');
    expect(text(root, '[data-profile-item="settings/Claude settings"] [data-override-chip]')).toBe(
      'overrides Main instructions · permissions.defaultMode',
    );
    expect(text(root, '[data-profile-item="settings/Claude settings"] [data-item-scope]')).toBe('Claude only');
    expect(machine.calls.find(call => call.route === PREVIEW)?.body).toEqual({
      layers: ['instructions/Main instructions', 'mcp/github', 'settings/Claude settings', 'modelSets/Claude models'],
      editing: 'Default',
    });
    expect(text(root, '[data-library-add="mcp/github"]')).toBe('In profile');
    expect(q(root, '[data-library-add="mcp/github"]').getAttribute('aria-label')).toBe('github is in Default');
    expect(text(root, '[data-library-add="mcp/notes"]')).toBe('Add');
    expect(root.querySelector('[data-library-item="profile/Default"]')).toBeNull();
    expect(root.querySelector('[data-profile-includer="Agent work"]')?.textContent).toContain('Contains Default');
    const runtimes = [...root.querySelectorAll('[data-catalog-link]')].map(link => link.textContent);
    // Each is said as the Runtimes screen says it: its name, the harness in brackets, and how it reaches this profile.
    expect(runtimes).toEqual([
      'Claude Code login (Claude Code)Through Agent work',
      'Claude Code login 2 (Claude Code)',
      'Claude Code login 3 (Claude Code)Through Review',
    ]);
    expect(text(root, '[data-change-submit]')).toBe('Save changes');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(true);
    await click(root, '[data-profile-includer="Agent work"]');
    expect(text(root, 'h3')).toBe('Agent work');
    await click(root, '[data-catalog-back]');
    expect(root.querySelector('[data-profiles-page="list"]')).not.toBeNull();
  });

  it('names where it is used by the login the machine lists and the tool, never by an id or an email', async () => {
    const logins = LoginListSchema.parse({
      format: 1,
      machine: 'studio-mac',
      logins: [credential({ id: 'personal', store: 'host', label: 'work', email: 'kim@example.com' })],
    });
    const root = await open(scriptedMachine({ preview: defaultPreview(), logins }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    const used = [...root.querySelectorAll('[data-catalog-link]')].map(link => link.textContent);
    expect(used).toEqual([
      'Claude · work (Claude Code)Through Agent work',
      'Claude · work 2 (Claude Code)',
      'Claude · work 3 (Claude Code)Through Review',
    ]);
    expect(used.join('|')).not.toContain('@');
    expect(used.join('|')).not.toContain('claude-default');
  });

  it('leaves a runtime Ferretry made beside the person’s own out of where it is used, as the Runtimes list does', async () => {
    const logins = LoginListSchema.parse({
      format: 1,
      machine: 'studio-mac',
      logins: [credential({ id: 'claude-personal', store: 'host', label: 'work', usedByDerived: ['claude-review'] })],
    });
    const root = await open(scriptedMachine({ preview: defaultPreview(), logins }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    const links = [...root.querySelectorAll('[data-catalog-link]')].map(link => link.getAttribute('href') ?? '');
    expect(links.some(href => href.endsWith('/claude-review'))).toBe(false);
    expect(links.some(href => href.endsWith('/claude-default'))).toBe(true);
  });

  it('links each runtime that uses it to the Runtimes tab by its Settings path, and follows the link in the app', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    const links = [...root.querySelectorAll('[data-catalog-link]')].map(link => link.getAttribute('href'));
    expect(links).toEqual([
      '/d/d1/settings/runtimes/runtimes#machines/studio-mac/runtimes/claude-agent',
      '/d/d1/settings/runtimes/runtimes#machines/studio-mac/runtimes/claude-default',
      '/d/d1/settings/runtimes/runtimes#machines/studio-mac/runtimes/claude-review',
    ]);
    await click(root, '[data-catalog-link$="claude-default"]');
    expect(window.location.pathname).toBe('/d/d1/settings/runtimes/runtimes');
    expect(window.location.hash).toBe('#machines/studio-mac/runtimes/claude-default');
  });

  it('adds with the library’s Add, reorders with ↑ / ↓ keeping focus, removes with ✕, and saves ONE change', async () => {
    const machine = scriptedMachine({ preview: defaultPreview() });
    const root = await open(machine);
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await click(root, '[data-library-add="mcp/notes"]');
    expect(rows(root).at(-1)).toBe('mcp/notes');
    expect(text(root, '[data-profile-said]')).toBe('Added notes at position 5 of 5.');
    expect(text(root, '[data-library-add="mcp/notes"]')).toBe('In profile');
    expect(machine.calls.filter(call => call.route === PREVIEW)).toHaveLength(2);

    await click(root, '[data-profile-item="mcp/notes"] [data-item-move="up"]');
    expect(rows(root).indexOf('mcp/notes')).toBe(3);
    expect(document.activeElement?.closest('[data-profile-item]')?.getAttribute('data-profile-item')).toBe('mcp/notes');
    expect(text(root, '[data-profile-said]')).toBe('Moved notes to position 4 of 5.');
    await click(root, '[data-profile-item="mcp/notes"] [data-item-move="down"]');
    expect(rows(root).at(-1)).toBe('mcp/notes');
    // At the end, focus stays on the button that still works.
    expect(document.activeElement?.getAttribute('data-item-move')).toBe('up');
    await click(root, '[data-profile-item="instructions/Main instructions"] [data-item-move="up"]');
    expect(rows(root)[0]).toBe('instructions/Main instructions');

    await click(root, '[data-profile-item="mcp/github"] [data-item-remove]');
    expect(rows(root)).not.toContain('mcp/github');
    expect(text(root, '[data-profile-said]')).toBe('Removed github.');
    expect(root.textContent).toContain('Unsaved changes');
    expect(root.textContent).toContain('New sessions keep the saved contents');

    await submit(root);
    expect(stagedChanges(machine)).toEqual([
      {
        kind: 'profile.put',
        name: 'Default',
        layers: ['instructions/Main instructions', 'settings/Claude settings', 'modelSets/Claude models', 'mcp/notes'],
        create: false,
      },
    ]);
    expect(text(root, '[data-profiles-saved]')).toBe('Saved. New sessions use the new contents.');
  });

  for (const [what, applied, expected] of [
    ['rolled-back', ROLLED_BACK, [LANDED_FILE, 'rolled back']],
    ['rollback-incomplete', ROLLBACK_INCOMPLETE, [LANDED_FILE, UNRESTORED_PATH, 'needs a look']],
  ] as const) {
    it(`R3-M1: a ${what} save keeps the editor open, names the files, and never says Saved`, async () => {
      const machine = scriptedMachine({ preview: defaultPreview(), applied });
      const root = await open(machine);
      await click(root, '[data-profile-row="Default"]');
      await openOrder(root);
      await click(root, '[data-library-add="mcp/notes"]');
      await submit(root);
      const alert = q(root, '[data-change-refusal]');
      expect(alert.getAttribute('role')).toBe('alert');
      expect(alert.textContent).toStartWith('This change was not applied');
      for (const part of expected) expect(alert.textContent).toContain(part);
      expect(root.querySelector('[data-profiles-saved]')).toBeNull();
      expect(text(root, 'h3')).toBe('Default');
      expect(rows(root).at(-1)).toBe('mcp/notes');
    });
  }

  it('R3-M1: a finished apply still closes the editor as saved, and an outcome this app cannot read does not', async () => {
    const machine = scriptedMachine({ preview: defaultPreview(), applied: COMMITTED });
    const root = await open(machine);
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await click(root, '[data-library-add="mcp/notes"]');
    await submit(root);
    expect(text(root, '[data-profiles-saved]')).toBe('Saved. New sessions use the new contents.');
    expect(root.querySelector('[data-change-refusal]')).toBeNull();

    await mounted?.unmount();
    const unknown = scriptedMachine({
      preview: defaultPreview(),
      applied: { outcome: 'applied', apply: { outcome: 'half-done', failedOperation: 'x', reason: 'y' } },
    });
    const again = await open(unknown);
    await click(again, '[data-profile-row="Default"]');
    await openOrder(again);
    await click(again, '[data-library-add="mcp/notes"]');
    await submit(again);
    expect(again.querySelector('[data-profiles-saved]')).toBeNull();
    expect(q(again, '[data-change-refusal]').textContent).toContain('different versions');
    expect(text(again, 'h3')).toBe('Default');
  });

  it('keeps the last resolved values on screen while a second edit is still being read', async () => {
    const machine = scriptedMachine({ preview: defaultPreview() });
    const base = machineClient(machine);
    let release: (() => void) | undefined;
    let hold: Promise<void> | undefined;
    const client: RuntimesClient = {
      call: async (route, init) => {
        if (hold !== undefined && route === PREVIEW) await hold;
        return await base.call(route, init);
      },
    };
    mounted = await mountSettled(<ProfilesTab {...tabProps(machine, { client })} />);
    const root = mounted.container;
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    hold = new Promise<void>(resolve => {
      release = resolve;
    });
    await click(root, '[data-library-add="mcp/notes"]');
    await click(root, '[data-profile-item="mcp/notes"] [data-item-remove]');
    await click(root, '[data-profile-view="resolved"]');
    expect(root.querySelector('[data-resolved-row="permissions.defaultMode"]')).not.toBeNull();
    release?.();
    await settle();
    expect(root.querySelector('[data-resolved-row="permissions.defaultMode"]')).not.toBeNull();
    expect(machine.calls.filter(call => call.route === PREVIEW)).toHaveLength(3);
  });

  it('discards an edit back to the saved contents', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    expect(root.querySelector('[data-profile-discard]')).toBeNull();
    expect(root.querySelector('[data-unsaved-hint]'), 'nothing edited, no hint').toBeNull();
    await click(root, '[data-profile-item="mcp/github"] [data-item-remove]');
    expect(root.querySelector('[data-unsaved-hint]')?.textContent, 'an edit says so').toBe('Unsaved changes');
    await click(root, '[data-profile-discard]');
    expect(root.querySelector('[data-unsaved-hint]'), 'discarding clears it').toBeNull();
    expect(rows(root)).toContain('mcp/github');
    expect(text(root, '[data-profile-said]')).toBe('Changes discarded.');
  });

  it('drags a library item in where the line is, reorders by drag, and drags a row out to remove it', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    const target = q(root, '[data-profile-item="settings/Claude settings"]');
    await drag(q(root, '[data-library-item="mcp/notes"]'), 'dragstart');
    await drag(target, 'dragover');
    expect(target.className).toContain('shadow-');
    await drag(target, 'drop');
    expect(rows(root)).toEqual([
      'instructions/Main instructions',
      'mcp/github',
      'mcp/notes',
      'settings/Claude settings',
      'modelSets/Claude models',
    ]);
    expect(text(root, '[data-profile-said]')).toBe('Added notes at position 3 of 5.');

    // Reorder: the first row dropped on the list's end goes last.
    await dragTo(q(root, '[data-profile-item="instructions/Main instructions"]'), q(root, '[data-profile-contents]'));
    expect(rows(root).at(-1)).toBe('instructions/Main instructions');
    expect(text(root, '[data-profile-said]')).toBe('Moved Main instructions to position 5 of 5.');
    await dragTo(q(root, '[data-profile-item="modelSets/Claude models"]'), q(root, '[data-profile-item="mcp/github"]'));
    expect(rows(root)[0]).toBe('modelSets/Claude models');

    // Out: a row dragged onto the library is taken out.
    const row = q(root, '[data-profile-item="mcp/notes"]');
    await drag(row, 'dragstart');
    const library = q(root, '[data-profile-library]');
    expect(library.className).toContain('outline-dashed');
    await drag(library, 'dragover');
    await drag(library, 'drop');
    expect(rows(root)).not.toContain('mcp/notes');
    await drag(row, 'dragend');

    // A drag over the list with nothing picked up is ignored, and so is a drop on the library.
    await drag(q(root, '[data-profile-contents]'), 'dragover');
    await drag(library, 'drop');
    await drag(q(root, '[data-profile-contents]'), 'drop');
    expect(rows(root)).toHaveLength(4);
  });

  it('refuses a drop that would mix Claude-only with Codex-only content, naming the culprits', async () => {
    const catalog = studioCatalog({
      profiles: profileCatalog([
        ...profileCatalog().profiles,
        profile('Codex', ['mcp/github'], { scope: { kind: 'scoped', scope: 'codex' } }),
      ]),
    });
    const root = await open(scriptedMachine({ catalog, preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await dragTo(q(root, '[data-library-item="profile/Codex"]'), q(root, '[data-profile-contents]'));
    expect(text(root, '[data-catalog-note="refused"]')).toContain(
      'Refused: Codex is Codex only, but Default is Claude only because of Claude settings. A profile can’t mix Claude-only and Codex-only content.',
    );
    expect(rows(root)).not.toContain('profile/Codex');
    await click(root, '[data-refusal-dismiss]');
    expect(root.querySelector('[data-catalog-note="refused"]')).toBeNull();
    // A profile that contains this one cannot go in it either.
    await click(root, '[data-library-add="profile/Review"]');
    expect(text(root, '[data-catalog-note="refused"]')).toContain('Default would contain itself');
    // A successful add clears it.
    await click(root, '[data-library-add="mcp/notes"]');
    expect(root.querySelector('[data-catalog-note="refused"]')).toBeNull();
  });

  it('filters the library by search and by kind', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    const library = q(root, '[data-profile-library]');
    await type(library, '[data-library-search]', 'not');
    expect(
      [...library.querySelectorAll('[data-library-item]')].map(row => row.getAttribute('data-library-item')),
    ).toEqual(['mcp/notes']);
    await type(library, '[data-library-search]', 'zzz');
    expect(library.textContent).toContain('No components match.');
    await type(library, '[data-library-search]', '');
    await choose(library, '[data-library-kind]', 'Profile');
    expect(library.querySelectorAll('[data-library-item]')).toHaveLength(2);
  });

  it('shows the Resolved view: each final value, where it came from, overridden ones struck through', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await click(root, '[data-profile-view="resolved"]');
    expect(q(root, '[data-profile-view="resolved"]').getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('[data-profile-contents]')).toBeNull();
    const table = q(root, '[data-resolved="claude-code"]');
    expect(table.querySelector('[data-resolved-harness]')).toBeNull();
    const row = q(table, '[data-resolved-row="permissions.defaultMode"]');
    expect(row.textContent).toBe(
      'permissions.defaultModeacceptEditsoverrode planfrom Claude settingsMain instructions',
    );
    expect(row.querySelectorAll('s')).toHaveLength(2);
    expect(text(table, '[data-resolved-row="github"]')).toContain('MCP server · github');
    expect(text(table, '[data-resolved-row="env.API_KEY"]')).toContain('‹hidden›');
    await click(root, '[data-profile-view="list"]');
    expect(root.querySelector('[data-profile-contents]')).not.toBeNull();
  });

  it('switches Resolved between the tools of a Generic profile, and says when the machine is too old', async () => {
    const machine = scriptedMachine({
      preview: defaultPreview({ scope: { kind: 'scoped', scope: 'generic' } }),
      catalog: studioCatalog({ profiles: profileCatalog([profile('Shared', ['mcp/github'])]) }),
    });
    const root = await open(machine);
    await click(root, '[data-profile-row="Shared"]');
    await openOrder(root);
    await click(root, '[data-profile-view="resolved"]');
    expect(root.querySelector('[data-resolved="claude-code"]')).not.toBeNull();
    await click(root, '[data-resolved-harness="codex"]');
    expect(text(root, '[data-resolved="codex"]')).toContain('npx');
    // Every item out: nothing resolves, and nothing is asked.
    await click(root, '[data-profile-view="list"]');
    await click(root, '[data-profile-item="mcp/github"] [data-item-remove]');
    await click(root, '[data-profile-view="resolved"]');
    expect(root.textContent).toContain('Nothing resolves yet');
    await click(root, '[data-profile-view="list"]');
    expect(root.textContent).toContain('Tap Add to put components in.');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(true);
    await click(root, '[data-profile-discard]');
    machine.preview = defaultPreview({ resolved: undefined });
    await click(root, '[data-profile-item="mcp/github"] [data-item-remove]');
    await click(root, '[data-library-add="mcp/github"]');
    await click(root, '[data-profile-view="resolved"]');
    expect(text(root, '[data-resolved="unavailable"]')).toContain('too old to show the resolved values');
  });

  it('says when the overrides cannot be read, retries, and holds Save on the daemon’s refusal', async () => {
    const machine = scriptedMachine();
    const root = await open(machine);
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    expect(text(root, '[data-profile-preview-failed]')).toContain('studio-mac did not answer');
    machine.preview = defaultPreview({ refusal: 'no MCP server ghost exists on this machine' });
    await click(root, '[data-profile-preview-retry]');
    expect(text(root, '[data-catalog-note="draft-refused"]')).toContain('no MCP server ghost exists on this machine');
    await click(root, '[data-profile-item="mcp/github"] [data-item-remove]');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(true);
  });

  it('reads a profile written before scopes as Mixed and will not save it until it is one tool’s', async () => {
    const sentence =
      "Profile Old can't be both Claude only and Codex only: settings claude is Claude only and settings codex is Codex only.";
    const catalog = studioCatalog({
      profiles: profileCatalog([
        profile('Codex', ['mcp/github'], { scope: { kind: 'scoped', scope: 'codex' } }),
        profile('Old', ['settings/Claude settings', 'profile/Codex'], { scope: { kind: 'mixed', sentence } }),
      ]),
      runtimes: runtimeCatalog([]),
    });
    const root = await open(scriptedMachine({ catalog, preview: defaultPreview() }));
    expect(text(root, '[data-profile-row="Old"] [data-component-badges]')).toBe('Mixed');
    await click(root, '[data-profile-row="Old"]');
    await openOrder(root);
    expect(text(root, '[data-catalog-note="mixed"]')).toContain(sentence);
    expect(text(root, '[data-profile-scope]')).toContain('Mixed');
    expect(root.textContent).toContain('Nothing uses this profile yet.');
    await click(root, '[data-profile-item="profile/Codex"] [data-item-move="up"]');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(true);
    await click(root, '[data-profile-item="profile/Codex"] [data-item-remove]');
    expect(text(root, '[data-profile-scope]')).toContain('Claude only');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(false);
  });

  it('draws an item the catalogue does not know as written', async () => {
    const catalog = studioCatalog({ profiles: profileCatalog([profile('Lonely', ['widgets/x', 'mcp/unknown'])]) });
    const root = await open(scriptedMachine({ catalog, preview: defaultPreview() }));
    await click(root, '[data-profile-row="Lonely"]');
    await openOrder(root);
    expect(text(root, '[data-profile-item="widgets/x"]')).toContain('Unknownwidgets/x');
    expect(text(root, '[data-profile-item="mcp/unknown"]')).toContain('MCPunknown');
  });

  it('names the profile’s file, and offers no Edit as YAML when its host supplies no file editor', async () => {
    const machine = scriptedMachine({ preview: defaultPreview() });
    const root = await open(machine);
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    expect(text(root, '[data-profile-file]')).toContain('config/profiles/Default.yaml');
    expect(root.querySelector('[data-profile-yaml]')).toBeNull();
    expect(machine.calls.some(call => call.route.includes('/v1/config/file'))).toBe(false);
  });
});

describe('ProfilesTab — a new profile', () => {
  it('names it, fills it, and saves it as a new profile, then opens it', async () => {
    const machine = scriptedMachine({ preview: defaultPreview({ scope: { kind: 'scoped', scope: 'generic' } }) });
    const root = await open(machine);
    await click(root, '[data-profile-new]');
    await openOrder(root);
    expect(text(root, 'h3')).toBe('New profile');
    expect(text(root, '[data-change-submit]')).toBe('Save profile');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(true);
    expect(root.querySelector('[data-profile-file]')).toBeNull();
    expect(text(root, '[data-profile-box]')).toContain('this profile');
    // A typed name alone is unsaved text already: leaving the page asks about it.
    expect(root.querySelector('[data-unsaved-hint]')).toBeNull();
    await type(root, '[data-profile-name]', 'Default');
    expect(root.querySelector('[data-unsaved-hint]')).not.toBeNull();
    expect(root.textContent).toContain('You already have a profile called Default.');
    await type(root, '[data-profile-name]', 'Docs');
    expect(text(root, '[data-profile-box]')).toContain('Docs');
    await click(root, '[data-library-add="profile/Default"]');
    await click(root, '[data-library-add="mcp/notes"]');
    machine.onApply = current => {
      current.catalog = studioCatalog({
        profiles: profileCatalog([...profileCatalog().profiles, profile('Docs', ['profile/Default', 'mcp/notes'])]),
      });
    };
    await submit(root);
    expect(stagedChanges(machine)).toEqual([
      { kind: 'profile.put', name: 'Docs', layers: ['profile/Default', 'mcp/notes'], create: true },
    ]);
    expect(text(root, 'h3')).toBe('Docs');
    expect(text(root, '[data-profiles-saved]')).toBe('Profile Docs saved.');
  });

  it('cancels back to the list, and Back does too', async () => {
    const root = await open();
    await click(root, '[data-profile-new]');
    await openOrder(root);
    await click(root, '[data-profile-cancel]');
    expect(root.querySelector('[data-profiles-page="list"]')).not.toBeNull();
    await click(root, '[data-profile-new]');
    await openOrder(root);
    await click(root, '[data-catalog-back]');
    expect(root.querySelector('[data-profiles-page="list"]')).not.toBeNull();
  });

  it('on a phone, adds from the picker sheet, saying there why something is refused', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await click(root, '[data-profile-pick]');
    const picker = q(document, '[data-profile-picker]');
    expect(text(picker, 'h2')).toBe('Add to Default');
    await type(picker, '[data-library-search]', 'notes');
    await click(picker, '[data-library-add="mcp/notes"]');
    expect(rows(root).at(-1)).toBe('mcp/notes');
    expect(text(picker, '[data-library-add="mcp/notes"]')).toBe('Added');
    await type(picker, '[data-library-search]', '');
    await click(picker, '[data-library-add="profile/Agent work"]');
    expect(text(picker, '[data-catalog-note="picker-refused"]')).toContain('would contain itself');
    await click(picker, '[data-picker-done]');
    await settle();
  });

  it('holds Save while the machine is offline', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }), { online: false });
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await click(root, '[data-profile-item="mcp/github"] [data-item-remove]');
    expect(q(root, '[data-change-submit]').hasAttribute('disabled')).toBe(true);
  });
});

describe('ProfilesTab — delete (E21)', () => {
  it('is blocked while another profile contains it; Remove from those first, then switch its runtime', async () => {
    const root = await open(scriptedMachine({ preview: defaultPreview() }));
    await click(root, '[data-profile-row="Default"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    const blocked = text(root, '[data-catalog-note="delete"]');
    expect(blocked).toContain('Default is in use, so it can’t be deleted');
    expect(blocked).toContain(
      'It is inside Agent work and Review, and these runtimes use it: Claude Code login 2 (Claude Code).',
    );
    await click(root, '[data-profile-keep]');
    await click(root, '[data-profile-delete]');
    await click(root, '[data-profile-detach]');
    const moving = text(root, '[data-catalog-note="delete"]');
    expect(moving).toContain('Pick another profile for this runtime first');
    expect(moving).toContain('It is taken out of Agent work and Review first.');
    expect(moving).toContain('There is no other profile to move to yet.');
  });

  it('blocks deleting a profile only another profile contains, naming no runtime', async () => {
    const catalog = studioCatalog({
      profiles: profileCatalog([profile('Inner', ['mcp/github'], { baseFor: ['Outer'] })]),
      runtimes: runtimeCatalog([]),
    });
    const root = await open(scriptedMachine({ catalog, preview: defaultPreview() }));
    await click(root, '[data-profile-row="Inner"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    const blocked = text(root, '[data-catalog-note="delete"]');
    expect(blocked).toContain('Inner is in use, so it can’t be deleted');
    expect(blocked).toContain('It is inside Outer.');
    expect(blocked).not.toContain('these runtimes use it');
  });

  it('taken out of other profiles, says what that changes for the runtimes behind them before the press', async () => {
    const catalog = studioCatalog({
      profiles: profileCatalog([
        profile('Inner', ['mcp/github'], { baseFor: ['Outer'] }),
        profile('Outer', ['profile/Inner', 'mcp/github'], { usedBy: ['a'] }),
      ]),
      runtimes: runtimeCatalog([runtime('a', 'Outer')]),
    });
    const said = 'New ferrets on a will start on Opus 5.6. Now they start on Sonnet 5.5.';
    const machine = scriptedMachine({
      catalog,
      preview: defaultPreview(),
      stage: (call: Call) => ({ ...stagedFrom(call), consequences: [said] }),
    });
    const root = await open(machine);
    await click(root, '[data-profile-row="Inner"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    expect(stagedChanges(machine)).toEqual([]);
    await click(root, '[data-profile-detach]');
    const panel = q(root, '[data-catalog-note="delete"]');
    expect(text(panel, '[data-profile-delete-consequences]')).toBe(said);
    expect(panel.textContent).not.toContain('Nothing uses it now');
    await click(panel, '[data-change-submit]');
    expect(stagedChanges(machine)).toEqual([{ kind: 'profile.remove', name: 'Inner', removeFromProfiles: true }]);
    expect(text(root, '[data-profiles-saved]')).toBe('Deleted profile Inner.');
  });

  it('moves the runtimes on it to the profile picked and deletes it', async () => {
    const catalog = studioCatalog({
      profiles: profileCatalog([
        profile('Old', ['mcp/github'], { usedBy: ['a', 'b'] }),
        profile('New', ['mcp/github']),
        profile('Other', ['mcp/github']),
      ]),
      runtimes: runtimeCatalog([runtime('a', 'Old'), runtime('b', 'Old')]),
    });
    const machine = scriptedMachine({ catalog, preview: defaultPreview() });
    const root = await open(machine);
    await click(root, '[data-profile-row="Old"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    expect(text(root, '[data-catalog-note="delete"]')).toContain('a (Claude Code), b (Claude Code) move to:');
    await openBox(q(root, '[data-profile-switch]'));
    expect(optionsOpen().map(labelOf)).toEqual(['New · Generic', 'Other · Generic']);
    await closeBox(q(root, '[data-profile-switch]'));
    await choose(root, '[data-profile-switch]', 'Other');
    const panel = q(root, '[data-catalog-note="delete"]');
    expect(text(panel, '[data-change-submit]')).toBe('Switch 2 runtimes and delete Old');
    machine.onApply = current => {
      current.catalog = studioCatalog({ profiles: profileCatalog([profile('Other', ['mcp/github'])]) });
    };
    await click(panel, '[data-change-submit]');
    // One dry run for each profile picked, and the last one is what was applied: nothing is staged again behind the button.
    expect(stagedChanges(machine)).toEqual([
      { kind: 'profile.remove', name: 'Old', switchRuntimesTo: 'New' },
      { kind: 'profile.remove', name: 'Old', switchRuntimesTo: 'Other' },
    ]);
    expect(text(root, '[data-profiles-saved]')).toBe('Deleted profile Old.');
    expect(root.querySelector('[data-profiles-page="list"]')).not.toBeNull();
  });

  describe('a move is tried on the daemon first', () => {
    const catalog = studioCatalog({
      profiles: profileCatalog([
        profile('A codex one', ['mcp/github'], { scope: { kind: 'scoped', scope: 'codex' } }),
        profile('New', ['mcp/github']),
        profile('Old', ['mcp/github'], { usedBy: ['a'] }),
        profile('Other', ['mcp/github']),
      ]),
      runtimes: runtimeCatalog([runtime('a', 'Old')]),
    });
    const sentence = (target: string): string => `The model changes with ${target}.`;
    const targetOf = (call: Call): string =>
      (call.body as { change: { switchRuntimesTo: string } }).change.switchRuntimesTo;
    const says = (call: Call) => ({ ...stagedFrom(call), consequences: [sentence(targetOf(call))] });
    const asked = async (overrides: Partial<Machine>, props?: Parameters<typeof tabProps>[1]) => {
      const machine = scriptedMachine({ catalog, preview: defaultPreview(), stage: says, ...overrides });
      const root = await open(machine, props);
      await click(root, '[data-profile-row="Old"]');
      await openOrder(root);
      await click(root, '[data-profile-delete]');
      return { machine, root, panel: q(root, '[data-catalog-note="delete"]') };
    };
    const button = (panel: Element) => q(panel, '[data-change-submit]') as HTMLButtonElement;

    it('says what the daemon says before anything is pressed, offers a profile that fits first, and applies just that', async () => {
      const { machine, root, panel } = await asked({});
      // The Codex one comes first in the list, but the runtime runs Claude Code.
      expect(text(panel, '[data-profile-switch]')).toContain('New');
      expect(text(panel, '[data-profile-delete-consequences]')).toBe(sentence('New'));
      expect(button(panel).textContent).toBe('Switch 1 runtime and delete Old');
      await click(panel, '[data-change-submit]');
      expect(stagedChanges(machine)).toHaveLength(1);
      expect(text(root, '[data-profiles-saved]')).toBe('Deleted profile Old.');
    });

    it('takes the button away while another profile is being tried, and never shows the late answer of the first', async () => {
      const late: (() => void)[] = [];
      const { panel, root } = await asked({
        stage: (call: Call) => new Promise(resolve => late.push(() => resolve(says(call)))),
      });
      expect(panel.textContent).toContain('Checking what this changes…');
      expect(button(panel).disabled).toBe(true);
      await choose(root, '[data-profile-switch]', 'Other');
      late[1]?.();
      await settle();
      expect(text(panel, '[data-profile-delete-consequences]')).toBe(sentence('Other'));
      late[0]?.();
      await settle();
      expect(text(panel, '[data-profile-delete-consequences]')).toBe(sentence('Other'));
      expect(button(panel).disabled).toBe(false);
    });

    it('says why the daemon refuses, applies nothing, and asks again on a press', async () => {
      const { machine, panel } = await asked({ stage: new Error('down') });
      expect(panel.querySelector('[data-change-refusal]')).not.toBeNull();
      expect(panel.querySelector('[data-profile-delete-consequences]')).toBeNull();
      expect(button(panel).textContent).toBe('Check again');
      machine.stage = says;
      await click(panel, '[data-change-submit]');
      expect(text(panel, '[data-profile-delete-consequences]')).toBe(sentence('New'));
      expect(panel.querySelector('[data-change-refusal]')).toBeNull();
      expect(machine.calls.some(call => call.route.includes('apply'))).toBe(false);
    });

    it('asks nothing of a machine that is away', async () => {
      const { machine, panel } = await asked({}, { online: false });
      expect(stagedChanges(machine)).toEqual([]);
      expect(button(panel).disabled).toBe(true);
    });

    it('asks again before a second press when the apply did not go through', async () => {
      const { machine, panel } = await asked({ applied: ROLLED_BACK });
      await click(panel, '[data-change-submit]');
      expect(text(panel, '[data-change-refusal]')).toContain('rolled back');
      expect(button(panel).textContent).toBe('Check again');
      await click(panel, '[data-change-submit]');
      expect(stagedChanges(machine)).toHaveLength(2);
      expect(button(panel).textContent).toBe('Switch 1 runtime and delete Old');
    });
  });

  for (const [what, applied, expected] of [
    ['rolled-back', ROLLED_BACK, [LANDED_FILE, 'rolled back']],
    ['rollback-incomplete', ROLLBACK_INCOMPLETE, [LANDED_FILE, UNRESTORED_PATH, 'needs a look']],
  ] as const) {
    it(`R3-M1: a ${what} delete does not say Deleted, names the files, and stays on the profile`, async () => {
      const catalog = studioCatalog({ profiles: profileCatalog([profile('Unused', ['mcp/github'])]) });
      const machine = scriptedMachine({ catalog, preview: defaultPreview(), applied });
      const root = await open(machine);
      await click(root, '[data-profile-row="Unused"]');
      await openOrder(root);
      await click(root, '[data-profile-delete]');
      const panel = q(root, '[data-catalog-note="delete"]');
      await click(panel, '[data-change-submit]');
      const alert = q(panel, '[data-change-refusal]');
      expect(alert.getAttribute('role')).toBe('alert');
      for (const part of expected) expect(alert.textContent).toContain(part);
      expect(root.querySelector('[data-profiles-saved]')).toBeNull();
      expect(root.textContent).not.toContain('Deleted profile Unused.');
      expect(text(root, 'h3')).toBe('Unused');
    });
  }

  it('R3-M1: a finished apply still deletes the profile', async () => {
    const catalog = studioCatalog({ profiles: profileCatalog([profile('Unused', ['mcp/github'])]) });
    const machine = scriptedMachine({ catalog, preview: defaultPreview(), applied: COMMITTED });
    const root = await open(machine);
    await click(root, '[data-profile-row="Unused"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    await click(q(root, '[data-catalog-note="delete"]'), '[data-change-submit]');
    expect(text(root, '[data-profiles-saved]')).toBe('Deleted profile Unused.');
  });

  it('confirms deleting a profile nothing uses, keeping its components, and says when it fails', async () => {
    const catalog = studioCatalog({
      profiles: profileCatalog([
        profile('Spare', ['mcp/github'], { usedBy: ['solo'] }),
        profile('Unused', ['mcp/github']),
      ]),
      runtimes: runtimeCatalog([runtime('solo', 'Spare')]),
    });
    const machine = scriptedMachine({ catalog, stage: new Error('down'), preview: defaultPreview() });
    const root = await open(machine);
    await click(root, '[data-profile-row="Spare"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    expect(text(root, '[data-catalog-note="delete"]')).toContain('solo (Claude Code) moves to:');
    await click(root, '[data-profile-keep]');
    await click(root, '[data-catalog-back]');
    await click(root, '[data-profile-row="Unused"]');
    await openOrder(root);
    await click(root, '[data-profile-delete]');
    const panel = q(root, '[data-catalog-note="delete"]');
    expect(panel.textContent).toContain('Nothing uses it now. Its components stay saved.');
    await click(panel, '[data-change-submit]');
    expect(panel.querySelector('[data-change-refusal]')).not.toBeNull();
    expect(text(root, 'h3')).toBe('Unused');
  });
});

describe('ProfilesTab — Built from', () => {
  it('lists the six kinds with what each is and how many are saved, below the profiles', async () => {
    const root = await open();
    const section = q(root, '[data-catalog-section="built-from"]');
    expect(section.textContent).toContain('Instructions');
    expect(section.textContent).toContain('Instructions description. · 1 item');
    expect(section.textContent).toContain('MCP servers description. · 2 items');
    expect(section.textContent).toContain('Hooks description. · 1 item');
    expect(section.textContent).toContain('Model sets description. · 1 item');
    expect(section.querySelectorAll('li')).toHaveLength(6);
  });

  it('sends MCP servers, skills and model sets to the tab that owns them, and opens the other kinds in place', async () => {
    const root = await open();
    const links = [...root.querySelectorAll('[data-catalog-section="built-from"] [data-catalog-link]')].map(link =>
      link.getAttribute('data-catalog-link'),
    );
    expect(links).toHaveLength(3);
    expect(links.some(href => href?.includes('/settings/mcp/mcp'))).toBe(true);
    expect(links.some(href => href?.includes('/settings/skills/skills'))).toBe(true);
    expect(links.some(href => href?.includes('/settings/runtimes/model-sets'))).toBe(true);
    expect(root.querySelectorAll('[data-built-from]')).toHaveLength(3);
  });

  it('draws the kinds another tab owns as plain rows, not dead links, off a /d/<daemon> route', async () => {
    window.history.replaceState(null, '', '/');
    const root = await open();
    const section = q(root, '[data-catalog-section="built-from"]');
    expect(section.querySelectorAll('[data-catalog-link]')).toHaveLength(0);
    expect(section.querySelectorAll('a')).toHaveLength(0);
    expect(section.textContent).toContain('MCP servers description. · 2 items');
    expect(section.querySelectorAll('[data-built-from]')).toHaveLength(3);
  });

  it('opens a kind with no tab of its own: its list, a component with its text, and back to the profiles', async () => {
    const root = await open();
    await click(root, '[data-built-from="instructions"]');
    expect(root.querySelector('[data-profiles-page="components"]')).not.toBeNull();
    expect(text(root, 'h3')).toBe('Instructions');
    expect(root.querySelector('[data-component-new="instructions"]')).not.toBeNull();
    await click(root, '[data-component-row="instructions/Main instructions"]');
    expect(text(root, '[data-instruction-text]')).toContain('Small PRs.');
    await click(root, '[data-catalog-back]');
    await click(root, '[data-catalog-back]');
    expect(root.querySelector('[data-profiles-page="list"]')).not.toBeNull();
  });

  it('reads settings as key and value rows', async () => {
    const root = await open();
    await click(root, '[data-built-from="settings"]');
    await click(root, '[data-component-row="settings/Claude settings"]');
    expect(root.textContent).toContain('permissions.defaultMode');
    expect(root.textContent).toContain('plan');
  });
});
