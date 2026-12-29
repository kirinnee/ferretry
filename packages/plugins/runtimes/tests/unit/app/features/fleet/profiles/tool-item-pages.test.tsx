/**
 * Settings and Hooks under "Built from" (Profiles): what a person types there is SAVED, in the file of the tool's own plugin.
 * Runtimes may not write that file through a change, so the page writes it through the kernel's config routes; the first
 * case is the fault this suite exists for (Save answered "nothing was changed"). NO REAL CREDENTIAL APPEARS HERE.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { interact, noteClientDaemon } from '@ferretry/app/testing';
import { ConfigFileEditor } from '../../../../../../app/features/fleet/profiles/config-file-editor.tsx';
import { ProfilesTab } from '../../../../../../app/features/fleet/profiles/profiles-tab.tsx';
import type { RuntimesClient } from '../../../../../../app/lib/client.ts';
import { ComponentCatalogSchema } from '../../../../../../contract/index.ts';
import type { Mounted } from '../../../../support/dom.ts';
import { component, componentCatalog, studioCatalog } from '../components/catalog-fixture.ts';
import {
  choose,
  click,
  type Machine,
  machineClient,
  mountSettled,
  scriptedMachine,
  stagedChanges,
  TAB_PATH,
  tabProps,
  text,
  type,
} from '../components/view-support.tsx';

const GET = 'GET /v1/config/file';
const PUT = 'PUT /v1/config/file';
const DELETE = 'DELETE /v1/config/file';
const HOOKS = 'hooks:\n  SessionStart: []\n';

interface Files {
  readonly client: RuntimesClient;
  readonly asked: { route: string; body?: unknown; query?: unknown }[];
}

/** What the kernel answers for a file that is not there: its schema's line, for an editor to begin with. */
const SCHEMA_LINE = '# yaml-language-server: $schema=../.schema/item.json\n';

/** The machine with its config files. `reads` answers one path otherwise: refused, or a removal that waits. */
const withFiles = (
  machine: Machine,
  script: {
    put?: unknown;
    remove?: unknown;
    texts?: Record<string, string>;
    reads?: Record<string, unknown>;
    etag?: string;
  } = {},
): Files => {
  const asked: Files['asked'] = [];
  const base = machineClient(machine);
  return {
    asked,
    client: {
      ...base,
      call: async <Answer,>(
        route: string,
        init?: { readonly query?: Readonly<Record<string, string>>; readonly body?: unknown },
      ) => {
        if (route !== GET && route !== PUT && route !== DELETE) return await base.call<Answer>(route, init);
        asked.push({ route, body: init?.body, query: init?.query });
        const path = String(init?.query?.path ?? (init?.body as { path?: string } | undefined)?.path);
        const held = script.texts?.[path];
        const answer =
          route === GET
            ? (script.reads?.[path] ?? {
                path,
                exists: held !== undefined,
                text: held ?? SCHEMA_LINE,
                etag: held === undefined ? 'absent' : (script.etag ?? 'e1'),
                state: 'ok',
              })
            : route === PUT
              ? (script.put ?? { path, etag: 'e2', outcome: 'applied' })
              : (script.remove ?? { path, etag: 'absent', outcome: 'removed' });
        if (answer instanceof Error) throw answer;
        return answer as Answer;
      },
    },
  };
};

const guard = (overrides = {}) =>
  component({
    reference: 'hooks/guard',
    kind: 'hooks',
    name: 'guard',
    harness: 'claude-code',
    scope: 'claude-code',
    detail: { kind: 'hooks' },
    usedBy: { profiles: [], runtimes: [] },
    ...overrides,
  });

const withHooks = (...items: ReturnType<typeof component>[]) =>
  studioCatalog({
    components: ComponentCatalogSchema.parse({
      format: 'present',
      kinds: componentCatalog().kinds.map(group => (group.kind === 'hooks' ? { ...group, components: items } : group)),
    }),
  });

let mounted: Mounted | undefined;
beforeEach(() => window.history.replaceState(null, '', TAB_PATH));
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.replaceState(null, '', '/');
});

const open = async (machine: Machine, files: Files, editable = true): Promise<HTMLElement> => {
  noteClientDaemon(files.client, 'items-machine');
  mounted = await mountSettled(
    <ProfilesTab
      {...tabProps(machine, {
        client: files.client,
        ...(editable ? { renderFileEditor: editor => <ConfigFileEditor client={files.client} {...editor} /> } : {}),
      })}
    />,
  );
  return mounted.container;
};

const sent = (files: Files, route: string) => files.asked.filter(call => call.route === route);

const writeNew = async (root: HTMLElement, name: string, body?: string) => {
  await click(root, '[data-built-from="hooks"]');
  await click(root, '[data-component-new="hooks"]');
  await type(root, '[data-component-field="name"]', name);
  await click(root, '[data-component-write]');
  if (body !== undefined) await type(document, '[data-config-editor-text]', body);
};

describe('a tool’s own settings and hooks are saved in their own file', () => {
  it('New hooks: the text a person types is written to the tool’s file, never staged as a change that is refused', async () => {
    const machine = scriptedMachine({ catalog: withHooks() });
    const files = withFiles(machine);
    const root = await open(machine, files);
    await writeNew(root, 'my-hooks', HOOKS);
    machine.catalog = withHooks(guard({ reference: 'hooks/my-hooks', name: 'my-hooks' }));
    await click(document, '[data-config-submit]');
    expect(sent(files, PUT).map(call => call.body)).toEqual([
      { path: 'claude-code/hooks/my-hooks.yaml', text: HOOKS, etag: 'absent' },
    ]);
    expect(stagedChanges(machine)).toEqual([]);
    expect(text(document, '[data-config-save="applied"]')).toContain('In effect');
    await click(document, '[data-config-cancel]');
    expect(text(root, '[data-components-saved]')).toBe('Saved. Add it to a profile to use it.');
    expect(text(root, 'h3')).toBe('my-hooks');
  });

  it('New settings for Codex go to Codex’s own folder, and the new file starts with text that is valid as it is', async () => {
    const machine = scriptedMachine();
    const files = withFiles(machine);
    const root = await open(machine, files);
    await click(root, '[data-built-from="settings"]');
    await click(root, '[data-component-new="settings"]');
    await type(root, '[data-component-field="name"]', 'fast');
    await choose(root, '[data-component-field="harness"]', 'Codex');
    await click(root, '[data-component-write]');
    expect((document.querySelector('[data-config-editor-text]') as HTMLTextAreaElement).value).toContain(
      'settings: {}',
    );
    await click(document, '[data-config-submit]');
    expect(sent(files, PUT)[0]?.body).toMatchObject({ path: 'codex/settings/fast.yaml', etag: 'absent' });
  });

  it('a name that cannot be a file, or is taken, is said before anything is written', async () => {
    const machine = scriptedMachine({ catalog: withHooks(guard()) });
    const root = await open(machine, withFiles(machine));
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-new="hooks"]');
    for (const [name, words] of [
      ['my hooks', 'Use letters and numbers, with single dashes between words.'],
      ['guard', 'You already have one called guard.'],
    ] as const) {
      await type(root, '[data-component-field="name"]', name);
      expect(text(root, '[data-component-problem]')).toBe(words);
      expect(root.querySelector('[data-component-write]')?.hasAttribute('disabled')).toBe(true);
    }
  });

  it('a name another device just used, or that still waits for the owner, is not opened as a new one: for either tool', async () => {
    const machine = scriptedMachine({ catalog: withHooks() });
    const files = withFiles(machine, { texts: { 'codex/hooks/my-hooks.yaml': HOOKS } });
    const root = await open(machine, files);
    await writeNew(root, 'my-hooks');
    expect(text(root, '[data-component-problem]')).toBe('You already have one called my-hooks, for Codex.');
    expect(document.querySelector('[data-config-editor-text]')).toBeNull();
    expect(sent(files, PUT)).toEqual([]);
  });

  it.each([
    [
      'whose removal still waits',
      'pending',
      'my-hooks, for Codex, still waits to be deleted. Confirm that first, or choose another name.',
    ],
    ['whose file cannot be read', 'invalid', 'my-hooks, for Codex, is there but cannot be read. Choose another name.'],
  ])('a name %s is not free: it is off the disk and still in effect', async (_what, state, words) => {
    const machine = scriptedMachine({ catalog: withHooks() });
    const path = 'codex/hooks/my-hooks.yaml';
    const files = withFiles(machine, {
      reads: { [path]: { path, exists: false, text: SCHEMA_LINE, etag: 'absent', state } },
    });
    const root = await open(machine, files);
    await writeNew(root, 'my-hooks');
    expect(text(root, '[data-component-problem]')).toBe(words);
    expect(document.querySelector('[data-config-editor-text]')).toBeNull();
  });

  it('a machine that did not answer is not a free name: it is said, nothing opens, and the next press asks again', async () => {
    const machine = scriptedMachine({ catalog: withHooks() });
    const reads: Record<string, unknown> = {
      'codex/hooks/my-hooks.yaml': Object.assign(new Error('The connection was lost.'), {
        status: 503,
        code: 'unavailable',
      }),
    };
    const root = await open(machine, withFiles(machine, { reads }));
    await writeNew(root, 'my-hooks');
    expect(text(root, '[data-component-problem]')).toBe(
      'Could not check whether this name is free. The connection was lost.',
    );
    expect(document.querySelector('[data-config-editor-text]')).toBeNull();
    delete reads['codex/hooks/my-hooks.yaml'];
    await click(root, '[data-component-write]');
    expect(root.querySelector('[data-component-problem]')).toBeNull();
    expect(document.querySelector('[data-config-editor-text]')).not.toBeNull();
  });

  it('a tool that is switched off has no items, so it takes no name', async () => {
    const machine = scriptedMachine({ catalog: withHooks() });
    const files = withFiles(machine, {
      reads: {
        'codex/hooks/my-hooks.yaml': Object.assign(new Error('not a Ferretry configuration file'), {
          status: 400,
          code: 'bad_request',
        }),
      },
    });
    const root = await open(machine, files);
    await writeNew(root, 'my-hooks');
    expect(document.querySelector('[data-config-editor-text]')).not.toBeNull();
  });

  it('a save that is held says so, and closing without a save changes nothing', async () => {
    const machine = scriptedMachine({ catalog: withHooks() });
    const files = withFiles(machine, {
      put: {
        path: 'x',
        etag: 'e2',
        outcome: 'pending',
        pending: { path: 'x', etag: 'e2', changes: ['it adds a hook'] },
      },
    });
    const root = await open(machine, files);
    await writeNew(root, 'my-hooks');
    await click(document, '[data-config-cancel]');
    expect(sent(files, PUT)).toEqual([]);
    expect(text(root, 'h3')).toBe('New hooks');
    await click(root, '[data-component-write]');
    await click(document, '[data-config-submit]');
    await click(document, '[data-config-cancel]');
    expect(text(root, '[data-components-saved]')).toBe('Saved, but not in effect yet.');
    expect(root.querySelector('[data-components-page="list"]')).not.toBeNull();
    // The new item is on no list yet, so the line names its file; Decide opens its Request.
    await interact(() =>
      publishHeldFiles(
        'items-machine',
        new Map([
          ['codex/hooks/my-hooks.yaml', 'A3'],
          ['codex/settings/other.yaml', 'A4'],
        ]),
      ),
    );
    expect(root.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    expect(text(root, '[data-held-decide]')).toBe('Waiting for your OK: codex/hooks/my-hooks.yamlDecide');
    await click(root, '[data-held-decide-button]');
    expect(requestOpens.take('items-machine')).toBe('A3');
    await interact(() => publishHeldFiles('items-machine', undefined));
  });

  it('Edit opens the item’s own file with what it says now, and saves it against that version', async () => {
    const machine = scriptedMachine({ catalog: withHooks(guard()) });
    const files = withFiles(machine, { texts: { 'claude-code/hooks/guard.yaml': HOOKS } });
    const root = await open(machine, files);
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-row="hooks/guard"]');
    await click(root, '[data-component-edit]');
    expect((document.querySelector('[data-config-editor-text]') as HTMLTextAreaElement).value).toBe(HOOKS);
    await click(document, '[data-config-submit]');
    await click(document, '[data-config-cancel]');
    expect(sent(files, PUT)[0]?.body).toEqual({ path: 'claude-code/hooks/guard.yaml', text: HOOKS, etag: 'e1' });
    expect(text(root, '[data-components-saved]')).toBe('Saved. New sessions use the new version.');
  });

  it('Delete removes the file at the version just read; a refusal is said and nothing is gone', async () => {
    const machine = scriptedMachine({ catalog: withHooks(guard()) });
    const script: { remove?: unknown; texts: Record<string, string> } = {
      remove: new Error('It changed since.'),
      texts: { 'claude-code/hooks/guard.yaml': HOOKS },
    };
    const files = withFiles(machine, script);
    const root = await open(machine, files);
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-row="hooks/guard"]');
    await click(root, '[data-component-delete]');
    await click(root, '[data-component-delete-confirm]');
    expect(text(root, '[data-component-delete-refused]')).toBe('Nothing was deleted. It changed since.');
    script.remove = undefined;
    await click(root, '[data-component-delete-confirm]');
    expect(sent(files, DELETE).at(-1)?.query).toEqual({ path: 'claude-code/hooks/guard.yaml', etag: 'e1' });
    expect(text(root, '[data-components-saved]')).toBe('Deleted guard.');
    expect(stagedChanges(machine)).toEqual([]);
  });

  it('Delete asks for the version it had when the question opened, never a newer one nobody saw', async () => {
    const machine = scriptedMachine({ catalog: withHooks(guard()) });
    const script = { texts: { 'claude-code/hooks/guard.yaml': HOOKS }, etag: 'e1' };
    const files = withFiles(machine, script);
    const root = await open(machine, files);
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-row="hooks/guard"]');
    await click(root, '[data-component-delete]');
    script.etag = 'e7';
    await click(root, '[data-component-delete-confirm]');
    expect(sent(files, DELETE).map(call => call.query)).toEqual([{ path: 'claude-code/hooks/guard.yaml', etag: 'e1' }]);
  });

  it('a profile that took the item since the page was read stops the delete', async () => {
    const base = withHooks(guard());
    const [first, ...rest] = base.profiles.profiles;
    if (first === undefined) throw new Error('the fixture has a profile');
    const machine = scriptedMachine({ catalog: base });
    const files = withFiles(machine, { texts: { 'claude-code/hooks/guard.yaml': HOOKS } });
    const root = await open(machine, files);
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-row="hooks/guard"]');
    await click(root, '[data-component-delete]');
    machine.catalog = {
      ...base,
      profiles: { ...base.profiles, profiles: [{ ...first, layers: [...first.layers, 'hooks/guard'] }, ...rest] },
    };
    await click(root, '[data-component-delete-confirm]');
    expect(text(root, '[data-component-delete-refused]')).toBe(
      `Nothing was deleted. ${first.name} has it now. Remove it there first.`,
    );
    expect(sent(files, DELETE)).toEqual([]);
  });

  it('a delete that is held says that the item stays in effect until it is allowed', async () => {
    const path = 'claude-code/hooks/guard.yaml';
    const machine = scriptedMachine({ catalog: withHooks(guard()) });
    const files = withFiles(machine, {
      texts: { [path]: HOOKS },
      remove: { path, etag: 'e3', outcome: 'pending', pending: { path, etag: 'e3', changes: ['it drops a hook'] } },
    });
    const root = await open(machine, files);
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-row="hooks/guard"]');
    await click(root, '[data-component-delete]');
    await click(root, '[data-component-delete-confirm]');
    expect(text(root, '[data-components-saved]')).toBe('Not deleted yet: the item stays in effect until you allow it.');
  });

  it('an item a profile names is not deleted: the page names the profile to open', async () => {
    const base = withHooks(guard({ usedBy: { profiles: ['Default'], runtimes: [] } }));
    const [first, ...rest] = base.profiles.profiles;
    if (first === undefined) throw new Error('the fixture has a profile');
    const machine = scriptedMachine({
      catalog: {
        ...base,
        profiles: { ...base.profiles, profiles: [{ ...first, layers: [...first.layers, 'hooks/guard'] }, ...rest] },
      },
    });
    const files = withFiles(machine);
    const root = await open(machine, files);
    await click(root, '[data-built-from="hooks"]');
    await click(root, '[data-component-row="hooks/guard"]');
    await click(root, '[data-component-delete]');
    expect(text(root, '[data-catalog-note="delete"]')).toContain('is in use, so it can’t be deleted');
    expect(text(root, '[data-catalog-note="delete"]')).toContain(first.name);
    await click(root, '[data-component-keep]');
    expect(sent(files, DELETE)).toEqual([]);
  });

  it('where no file editor is drawn, no form is offered that could not save', async () => {
    const machine = scriptedMachine({ catalog: withHooks(guard()) });
    const root = await open(machine, withFiles(machine), false);
    await click(root, '[data-built-from="hooks"]');
    expect(root.querySelector('[data-component-new]')).toBeNull();
    await click(root, '[data-component-row="hooks/guard"]');
    expect(root.querySelector('[data-component-edit]')).toBeNull();
    expect(root.querySelector('[data-component-delete]')).toBeNull();
  });
});
