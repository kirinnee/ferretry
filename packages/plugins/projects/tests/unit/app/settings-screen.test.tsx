import { afterEach, describe, expect, it } from 'bun:test';
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { heldWords } from '../../../app/features/project-setup/merging-model.ts';
import { interact, must, mount, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { ProjectSettings } from '../../../app/features/project-setup/settings-screen.tsx';
import { ProjectSettingsPage } from '../../../app/views/project-settings-page.tsx';
import { useProjectsSlice } from '../../../app/hooks/use-projects.ts';
import { projectsStoreFor } from '../../../app/views/context.ts';
import { ANSWERED, type Call, clickEvent, emit, PROJECT, refusal, scripted, typeInto } from './support/client.ts';

const FILE = 'GET /v1/config/file';
const PUT = 'PUT /v1/config/file';
const PATCH = 'PATCH /v1/projects/:id';
const DELETE = 'DELETE /v1/projects/:id';
const LIST = 'GET /v1/projects';
const REMOVAL = 'GET /v1/projects/:id/removal';

const runtime = (name: string) => ({
  id: `rt-${name}`,
  name,
  wrapper: name,
  harness: 'claude-code' as const,
  credential: { id: `login-${name}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
});
const catalog = RuntimeCatalogSchema.parse({
  format: 'present',
  runtimes: [runtime('claude-opus'), runtime('codex-default')],
});

/** A daemon with one project, its settings file in memory, and the routes the screen's sections use. */
const daemon = (extra: Record<string, unknown> = {}, calls: Call[] = []) => {
  const state = { project: PROJECT, text: '', exists: false, pending: false };
  const client = scripted(
    {
      [LIST]: () => [state.project],
      [PATCH]: (call: Call) => {
        state.project = { ...state.project, name: (call.body as { name: string }).name };
        return state.project;
      },
      [REMOVAL]: () => ({
        project: { id: PROJECT.id, name: PROJECT.name },
        folder: PROJECT.path,
        worktrees: [],
        unreadable: [],
        truncated: false,
      }),
      [DELETE]: () => ({ project: state.project, removed: [], left: [] }),
      [FILE]: (call: Call) =>
        (call.query?.path ?? '').startsWith('projects/')
          ? {
              path: call.query?.path,
              exists: state.exists,
              text: state.text,
              etag: 'e1',
              ...(state.pending ? { state: 'pending' } : {}),
            }
          : { path: call.query?.path, exists: false, text: '', etag: 'absent' },
      [PUT]: (call: Call) => {
        state.text = (call.body as { text: string }).text;
        state.exists = true;
        return { path: (call.body as { path: string }).path, etag: 'e2', outcome: 'applied' };
      },
      'GET /v1/runtimes': catalog,
      'GET /v1/runtimes/machine': { defaultRuntime: 'claude-opus' },
      'GET /v1/worktrees': { worktrees: [], managedRoot: '/home/k/.ferretry-worktrees' },
      ...extra,
    },
    calls,
  );
  return { client, state, calls };
};

/** The screen over the registry the page reads, so a rename the daemon answered comes back as the project's new name. */
function Live({ client, onNavigate }: { client: ReturnType<typeof scripted>; onNavigate: (to: string) => void }) {
  const slice = useProjectsSlice(projectsStoreFor(client));
  const project = slice.projects?.find(each => each.id === PROJECT.id);
  return project === undefined ? null : (
    <ProjectSettings client={client} daemon="workstation" project={project} onNavigate={onNavigate} />
  );
}

const screen = (client: ReturnType<typeof scripted>, onNavigate: (to: string) => void = () => {}) => (
  <RouterProvider>
    <Live client={client} onNavigate={onNavigate} />
  </RouterProvider>
);

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const byLabel = (container: HTMLElement, label: string): HTMLButtonElement =>
  must(container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`), label);
const sent = (calls: Call[], route: string): Call[] => calls.filter(call => call.route === route);

// A phone is a narrow window; the window exists once a test has mounted, so the width is set and put back by these. The
// width moves through the DOM's own viewport, never by assigning `window.innerWidth`: an assignment leaves a plain property
// on the window that hides every later viewport change, so a later file's "phone" ran as a wide window.
type Viewport = { setViewport(size: { width: number; height: number }): void };
const happyDom = (): Viewport => (window as unknown as { happyDOM: Viewport }).happyDOM;
let restoreWidth: (() => void) | undefined;
const phone = (): void => {
  if (restoreWidth === undefined) {
    const was = { width: window.innerWidth, height: window.innerHeight };
    restoreWidth = () => happyDom().setViewport(was);
  }
  happyDom().setViewport({ width: 390, height: window.innerHeight });
};
afterEach(() => {
  restoreWidth?.();
  restoreWidth = undefined;
});

describe('ProjectSettings (B5-19 S11)', () => {
  it('resets drafts, save state and confirmations when the route changes project or daemon', async () => {
    const { client, calls } = daemon({
      [LIST]: [PROJECT, ANSWERED],
      [PATCH]: (call: Call) => ({ ...ANSWERED, name: (call.body as { name: string }).name }),
    });
    const page = (projectId: string, machine = 'd1') => (
      <RouterProvider>
        <ProjectSettingsPage client={client} daemon={machine} projectId={projectId} />
      </RouterProvider>
    );
    const mounted = await mount(page(PROJECT.id));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-settings-name] input') !== null, 'the first project', interact);
    await interact(() =>
      typeInto(must(c.querySelector<HTMLInputElement>('[data-settings-name] input'), 'name'), 'wrong-project-draft'),
    );
    await press(must(c.querySelector('[data-remove-ask]'), 'the old project’s remove button'));
    await settleUntil(() => c.querySelector('[data-remove-confirm]') !== null, 'the old confirmation', interact);
    await mounted.render(page(ANSWERED.id));
    const field = must(c.querySelector<HTMLInputElement>('[data-settings-name] input'), 'new name');
    expect(field.value).toBe(ANSWERED.name);
    expect(byLabel(c, 'Save name').disabled).toBe(true);
    expect(c.querySelector('[data-saved="name"]')).toBeNull();
    expect(c.querySelector('[data-remove-confirm]')).toBeNull();
    await interact(() => typeInto(field, 'right-project-name'));
    await press(byLabel(c, 'Save name'));
    await settleUntil(() => sent(calls, PATCH).length === 1, 'new project saved', interact);
    expect(sent(calls, PATCH)[0]?.params?.id).toBe(ANSWERED.id);
    expect(sent(calls, PATCH)[0]?.body).toEqual({ name: 'right-project-name' });
    await interact(() =>
      typeInto(must(c.querySelector<HTMLInputElement>('[data-settings-name] input'), 'name'), 'other-machine-draft'),
    );
    await mounted.render(page(ANSWERED.id, 'd2'));
    expect(must(c.querySelector<HTMLInputElement>('[data-settings-name] input'), 'name').value).toBe(ANSWERED.name);
    expect(c.querySelector('[data-saved="name"]')).toBeNull();
    await mounted.unmount();
  });
  it('draws every section on a desktop, and each Save writes only its own section', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    expect(
      [...c.querySelectorAll('[data-settings-section]')].map(node => node.getAttribute('data-settings-section')),
    ).toEqual([
      'name',
      'repos',
      'github',
      'defaults',
      'browser',
      'merging',
      'loops',
      'tools',
      'pulls',
      'board',
      'copy',
      'archive',
      'remove',
    ]);
    await settleUntil(() => c.querySelector('[data-defaults-runtime] button') !== null, 'the defaults read', interact);

    // Nothing to save yet: both Saves wait.
    expect(byLabel(c, 'Save name').disabled).toBe(true);
    expect(byLabel(c, 'Save defaults').disabled).toBe(true);

    // The name: typed, saved once, the project's id in the path and only the name in the body.
    await interact(() => typeInto(must(c.querySelector('[data-settings-name] input'), 'the name field'), 'Ferretry 5'));
    await press(byLabel(c, 'Save name'));
    await settleUntil(() => c.querySelector('[data-saved="name"]') !== null, 'the rename', interact);
    expect(sent(calls, PATCH)).toHaveLength(1);
    expect(sent(calls, PATCH)[0]?.params).toEqual({ id: PROJECT.id });
    expect(sent(calls, PATCH)[0]?.body).toEqual({ name: 'Ferretry 5' });
    // Renaming wrote no settings file and no defaults.
    expect(sent(calls, PUT)).toHaveLength(0);

    // The defaults: one runtime picked, one file write, and no second rename.
    await press(must(c.querySelector('[data-defaults-runtime] button'), 'the runtime dropdown'));
    await press(
      must(
        [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').includes('codex')),
        'the codex row',
      ),
    );
    await press(byLabel(c, 'Save defaults'));
    await settleUntil(() => c.querySelector('[data-saved="defaults"]') !== null, 'the defaults save', interact);
    expect(sent(calls, PUT)).toHaveLength(1);
    expect(JSON.stringify(sent(calls, PUT)[0]?.body)).toContain('codex-default');
    expect(sent(calls, PATCH)).toHaveLength(1);
    await mounted.unmount();
  });

  it('a refused rename shows the daemon’s sentence, keeps what was typed and can be sent again', async () => {
    const calls: Call[] = [];
    const { client } = daemon({ [PATCH]: refusal(403, 'This device may not rename projects.') }, calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    const field = must(c.querySelector<HTMLInputElement>('[data-settings-name] input'), 'the name field');
    await interact(() => typeInto(field, 'Renamed'));
    await press(byLabel(c, 'Save name'));
    await settleUntil(() => c.querySelector('[data-save-error="name"]') !== null, 'the refusal', interact);
    expect(c.querySelector('[data-save-error="name"]')?.textContent).toContain('This device may not rename projects.');
    expect(field.value).toBe('Renamed');
    expect(byLabel(c, 'Save name').disabled).toBe(false);
    expect(byLabel(c, 'Save name').getAttribute('aria-disabled')).toBeNull();
    await mounted.unmount();
  });

  it('a busy Save is aria-disabled and keeps focus, a second press sends nothing, and the label says what is happening', async () => {
    let release: () => void = () => {};
    const calls: Call[] = [];
    const { client } = daemon(
      {
        [PATCH]: () =>
          new Promise(resolve => {
            release = () => resolve({ ...PROJECT, name: 'Slow' });
          }),
      },
      calls,
    );
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    await interact(() => typeInto(must(c.querySelector('[data-settings-name] input'), 'the name field'), 'Slow'));
    const save = byLabel(c, 'Save name');
    await interact(() => save.focus());
    await press(save);
    await settleUntil(() => save.getAttribute('aria-busy') === 'true', 'the busy button', interact);
    expect(save.getAttribute('aria-disabled')).toBe('true');
    expect(save.disabled).toBe(false);
    expect(save.textContent).toContain('Saving…');
    expect(document.activeElement).toBe(save);
    await press(save);
    expect(sent(calls, PATCH)).toHaveLength(1);
    await interact(async () => release());
    await settleUntil(() => c.querySelector('[data-saved="name"]') !== null, 'the answer', interact);
    await mounted.unmount();
  });

  it('a blank name cannot be saved and says why', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    await interact(() => typeInto(must(c.querySelector('[data-settings-name] input'), 'the name field'), '   '));
    expect(c.querySelector('[data-settings-name-problem]')?.textContent).toBe('A project needs a name.');
    expect(byLabel(c, 'Save name').disabled).toBe(true);
    expect(sent(calls, PATCH)).toHaveLength(0);
    await mounted.unmount();
  });

  it('on a phone each section is a one-line summary, and opening one closes the one before', async () => {
    phone();
    const { client } = daemon();
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    const summary = (id: string) => c.querySelector(`[data-settings-summary="${id}"]`)?.textContent;
    expect(summary('name')).toBe('ferretry');
    expect(summary('repos')).toBe('No repos found yet');
    expect(summary('github')).toBe('No account linked');
    expect(c.querySelector('[data-settings-name]')).toBeNull();

    await press(must(c.querySelector('[data-settings-toggle="name"]'), 'the Name toggle'));
    expect(c.querySelector('[data-settings-name]')).not.toBeNull();
    expect(c.querySelector('[data-settings-toggle="name"]')?.getAttribute('aria-expanded')).toBe('true');

    await press(must(c.querySelector('[data-settings-toggle="remove"]'), 'the Remove toggle'));
    expect(c.querySelector('[data-settings-name]')).toBeNull();
    expect(c.querySelector('[data-settings-remove]')).not.toBeNull();
    await mounted.unmount();
  });

  it('what was typed in a section survives folding it on a phone', async () => {
    phone();
    const { client } = daemon();
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    await press(must(c.querySelector('[data-settings-toggle="name"]'), 'the Name toggle'));
    await interact(() => typeInto(must(c.querySelector('[data-settings-name] input'), 'the name field'), 'Draft'));
    await press(must(c.querySelector('[data-settings-toggle="remove"]'), 'the Remove toggle'));
    await press(must(c.querySelector('[data-settings-toggle="name"]'), 'the Name toggle'));
    expect(must(c.querySelector<HTMLInputElement>('[data-settings-name] input'), 'the name field').value).toBe('Draft');
    await mounted.unmount();
  });

  it('Remove asks first, then forgets the project once and goes back to the list', async () => {
    const calls: Call[] = [];
    const { client } = daemon({}, calls);
    const went: string[] = [];
    const mounted = await mount(screen(client, to => went.push(to)));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    expect(sent(calls, DELETE)).toHaveLength(0);
    await press(must(c.querySelector('[data-remove-ask]'), 'the ask'));
    await settleUntil(() => c.querySelector('[data-remove-preview]') !== null, 'the preview', interact);
    expect(sent(calls, DELETE)).toHaveLength(0);
    expect(c.querySelector('[data-remove-headline]')?.textContent).toBe('No worktrees to delete.');
    expect(c.querySelector('[data-settings-remove]')?.textContent).toContain('The folder and everything in it stay');
    await press(must(c.querySelector('[data-remove-confirm]'), 'the confirm'));
    await settleUntil(() => went.length > 0, 'the way back', interact);
    expect(sent(calls, DELETE)).toHaveLength(1);
    expect(sent(calls, DELETE)[0]?.params).toEqual({ id: PROJECT.id });
    expect(sent(calls, DELETE)[0]?.body).toEqual({ worktrees: 'remove', accept: { unpushed: [], dirty: [] } });
    expect(went).toEqual(['/d/workstation/projects']);
    await mounted.unmount();
  });

  it('a refused Remove stays on the screen with the daemon’s sentence', async () => {
    const { client } = daemon({ [DELETE]: refusal(403, 'Removing needs the passkey.') });
    const went: string[] = [];
    const mounted = await mount(screen(client, to => went.push(to)));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    await press(must(c.querySelector('[data-remove-ask]'), 'the ask'));
    await settleUntil(() => c.querySelector('[data-remove-preview]') !== null, 'the preview', interact);
    await press(must(c.querySelector('[data-remove-confirm]'), 'the confirm'));
    await settleUntil(() => c.querySelector('[data-remove-error]') !== null, 'the refusal', interact);
    expect(c.querySelector('[data-remove-error]')?.textContent).toContain('Removing needs the passkey.');
    expect(went).toEqual([]);
    await mounted.unmount();
  });

  const worktree = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    repo: '.',
    branch: id.split('/').pop(),
    tracked: 'managed',
    fate: 'remove',
    unpushed: { state: 'none' },
    remoteBranch: 'yes',
    dirty: [],
    ferrets: [],
    stoppedBy: [],
    ...over,
  });
  const withWorktrees = (...worktrees: Record<string, unknown>[]) => ({
    [REMOVAL]: {
      project: { id: PROJECT.id, name: PROJECT.name },
      folder: PROJECT.path,
      worktrees,
      unreadable: [],
      truncated: false,
    },
  });
  const openRemove = async (container: HTMLElement) => {
    await settleUntil(() => container.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    await press(must(container.querySelector('[data-remove-ask]'), 'the ask'));
    await settleUntil(
      () =>
        container.querySelector('[data-remove-preview]') !== null ||
        container.querySelector('[data-remove-preview-error]') !== null,
      'the preview',
      interact,
    );
  };

  it('Remove shows the worktrees that would go first, and the unpushed work, before it asks', async () => {
    const calls: Call[] = [];
    const { client } = daemon(
      withWorktrees(
        worktree('/w/one', { unpushed: { state: 'some', commits: 2 } }),
        worktree('/w/two'),
        worktree('/w/hand', { tracked: 'none', fate: 'leave', reason: 'You made it by hand.' }),
      ),
      calls,
    );
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await openRemove(c);
    expect(c.querySelector('[data-remove-headline]')?.textContent).toBe('2 worktrees will be deleted.');
    expect(c.querySelector('[data-remove-loss]')?.textContent).toBe('1 has 2 unpushed commits: one');
    expect(c.querySelector('[data-remove-stays]')?.textContent).toContain('/w/hand stays.');
    expect(sent(calls, DELETE)).toHaveLength(0);
    expect(c.querySelector('[data-remove-confirm]')?.textContent).toBe('Remove ferretry and 2 worktrees');
    await mounted.unmount();
  });

  it('the confirm waits for a tick on each worktree that would lose work, and sends only those ticks', async () => {
    const calls: Call[] = [];
    const { client } = daemon(
      withWorktrees(
        worktree('/w/one', { unpushed: { state: 'some', commits: 2 }, dirty: ['untracked'] }),
        worktree('/w/two'),
      ),
      calls,
    );
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await openRemove(c);
    const confirm = () => must(c.querySelector<HTMLButtonElement>('[data-remove-confirm]'), 'the confirm');
    expect(confirm().disabled).toBe(true);
    expect(c.querySelector('[data-remove-missing]')?.textContent).toContain('one');
    await press(must(c.querySelector('[data-accept-unpushed="/w/one"]'), 'the unpushed tick'));
    expect(confirm().disabled).toBe(true);
    await press(must(c.querySelector('[data-accept-dirty="/w/one"]'), 'the dirty tick'));
    expect(confirm().disabled).toBe(false);
    await press(confirm());
    await settleUntil(() => sent(calls, DELETE).length > 0, 'the delete', interact);
    expect(sent(calls, DELETE)[0]?.body).toEqual({
      worktrees: 'remove',
      accept: { unpushed: ['/w/one'], dirty: ['/w/one'] },
    });
    await mounted.unmount();
  });

  it('a ferret working in a worktree is named, and stops the removal until it is stopped', async () => {
    const { client } = daemon(withWorktrees(worktree('/w/one', { ferrets: [{ id: 'f1', name: 'quill' }] })));
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await openRemove(c);
    expect(c.querySelector('[data-remove-blockers]')?.textContent).toContain('Stop quill first');
    expect(must(c.querySelector<HTMLButtonElement>('[data-remove-confirm]'), 'the confirm').disabled).toBe(true);
    await mounted.unmount();
  });

  it('keeping the worktrees needs no tick and sends keep', async () => {
    const calls: Call[] = [];
    const { client } = daemon(withWorktrees(worktree('/w/one', { unpushed: { state: 'some', commits: 1 } })), calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await openRemove(c);
    await press(must(c.querySelector('[data-remove-choice="keep"]'), 'the keep choice'));
    const confirm = must(c.querySelector<HTMLButtonElement>('[data-remove-confirm]'), 'the confirm');
    expect(confirm.disabled).toBe(false);
    expect(confirm.textContent).toBe('Remove ferretry');
    await press(confirm);
    await settleUntil(() => sent(calls, DELETE).length > 0, 'the delete', interact);
    expect(sent(calls, DELETE)[0]?.body).toEqual({ worktrees: 'keep' });
    await mounted.unmount();
  });

  it('a preview that cannot be read leaves one honest choice: forget the project, touch no worktree', async () => {
    const calls: Call[] = [];
    const { client } = daemon({ [REMOVAL]: refusal(503, 'Ferretry cannot read worktrees right now.') }, calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await openRemove(c);
    expect(c.querySelector('[data-remove-preview-error]')?.textContent).toContain('cannot read worktrees right now');
    await press(must(c.querySelector('[data-remove-confirm]'), 'the confirm'));
    await settleUntil(() => sent(calls, DELETE).length > 0, 'the delete', interact);
    expect(sent(calls, DELETE)[0]?.body).toEqual({ worktrees: 'keep' });
    await mounted.unmount();
  });

  /** A scan job answering at once, and the registry that keeps what it found (as the daemon's scan does). */
  const scanning = (found: readonly { path: string; remote: string; provider: string }[], calls: Call[]) => {
    const kept = { current: PROJECT as Record<string, unknown> };
    const job = {
      id: '44444444-4444-4444-8444-444444444444',
      kind: 'scan',
      phase: 'done',
      startedAt: '2026-12-12T10:00:00.000Z',
      endedAt: '2026-12-12T10:00:01.000Z',
      foldersChecked: 7,
      reposFound: found.length,
      repos: { repos: found, truncated: false },
    };
    return daemon(
      {
        [LIST]: () => [kept.current],
        'POST /v1/projects/:id/repos/scan': () => {
          if (found.length > 0) kept.current = { ...PROJECT, repos: found };
          return job;
        },
      },
      calls,
    );
  };

  it('a project whose record holds no repos is scanned when Settings opens, and the registry keeps what was found', async () => {
    const calls: Call[] = [];
    const found = [
      { path: 'argon', remote: 'https://github.com/o/argon', provider: 'github' },
      { path: 'helium', remote: 'https://github.com/o/helium', provider: 'github' },
    ];
    const { client } = scanning(found, calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => (c.textContent ?? '').includes('o/helium'), 'the scanned repos', interact);
    expect(sent(calls, 'POST /v1/projects/:id/repos/scan')).toHaveLength(1);
    expect(c.querySelector('[data-repos-summary]')?.textContent).toBe('2 repos.');
    expect(c.textContent ?? '').not.toContain('No repos found in this folder.');
    // The scan kept them on the record, so the registry is read again (the project page then shows them too).
    await settleUntil(() => sent(calls, LIST).length >= 2, 'the registry read again', interact);
    await mounted.unmount();
  });

  it('a folder that really holds no repos is scanned once, not in a loop, and says so', async () => {
    const calls: Call[] = [];
    const { client } = scanning([], calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(
      () => (c.textContent ?? '').includes('No repos found in this folder.'),
      'the empty answer',
      interact,
    );
    // Long enough for a loop to show itself: turns of the event loop, not a clock.
    await interact(async () => {
      for (let turn = 0; turn < 60; turn += 1) await new Promise(resolve => setImmediate(resolve));
    });
    expect(sent(calls, 'POST /v1/projects/:id/repos/scan')).toHaveLength(1);
    await mounted.unmount();
  });

  it('Scan again walks the folder and Back goes to the project page', async () => {
    const calls: Call[] = [];
    const job = {
      id: '33333333-3333-4333-8333-333333333333',
      kind: 'scan',
      phase: 'done',
      startedAt: '2026-12-12T10:00:00.000Z',
      endedAt: '2026-12-12T10:00:01.000Z',
      repos: { repos: [{ path: 'zinc', remote: 'https://github.com/o/zinc', provider: 'github' }], truncated: false },
    };
    const known = { ...PROJECT, repos: [{ path: 'old', remote: 'https://github.com/o/old', provider: 'github' }] };
    const { client } = daemon({ [LIST]: () => [known], 'POST /v1/projects/:id/repos/scan': job }, calls);
    const went: string[] = [];
    const mounted = await mount(screen(client, to => went.push(to)));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-project-settings]') !== null, 'the screen', interact);
    await settleUntil(() => c.querySelector('[data-repos="ready"]') !== null, 'the saved list', interact);
    expect(sent(calls, 'POST /v1/projects/:id/repos/scan')).toHaveLength(0);
    await press(must(c.querySelector('[data-repos-rescan]'), 'Scan again'));
    await settleUntil(() => (c.textContent ?? '').includes('o/zinc'), 'the scan answer', interact);
    expect(sent(calls, 'POST /v1/projects/:id/repos/scan')).toHaveLength(1);
    await press(
      must(
        [...c.querySelectorAll('button')].find(node => (node.textContent ?? '').includes('Back to ferretry')),
        'Back',
      ),
    );
    expect(went).toEqual([`/d/workstation/projects/${PROJECT.id}`]);
    await mounted.unmount();
  });

  it('the GitHub section is the wizard’s own: a hand pick, and "Use this account" links it once and writes nothing else', async () => {
    const calls: Call[] = [];
    const withRepos = {
      ...PROJECT,
      repos: [
        { path: 'a', remote: 'https://github.com/AcmeHarbor/one', provider: 'github' },
        { path: 'b', remote: 'https://github.com/AcmeHarbor/two', provider: 'github' },
      ],
    };
    const { client } = daemon(
      {
        [LIST]: () => [withRepos],
        'GET /v1/git-accounts': [{ id: 'github-1', login: 'octocat', keys: { ssh: { id: 1 } } }],
        'PUT /v1/projects/:id/accounts': { ...withRepos, accounts: ['github-1'] },
      },
      calls,
    );
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-github-accounts]') !== null, 'the accounts', interact);
    // Nothing is chosen for the person, and nothing was written by looking.
    expect(c.querySelector<HTMLInputElement>('[data-choice="github-1"] input')?.checked).toBe(false);
    expect(sent(calls, 'PUT /v1/projects/:id/accounts')).toHaveLength(0);
    expect(sent(calls, PUT)).toHaveLength(0);
    await interact(async () =>
      must(c.querySelector<HTMLInputElement>('[data-choice="github-1"] input'), 'the row').click(),
    );
    await press(byLabel(c, 'Use this account github'));
    await settleUntil(() => c.querySelector('[data-saved="github"]') !== null, 'the link', interact);
    expect(sent(calls, 'PUT /v1/projects/:id/accounts')).toHaveLength(1);
    expect(sent(calls, 'PUT /v1/projects/:id/accounts')[0]?.body).toEqual({ accounts: ['github-1'] });
    // Nothing else: the project's own settings file and the name were not touched either.
    expect(sent(calls, PUT)).toHaveLength(0);
    expect(sent(calls, PATCH)).toHaveLength(0);
    await mounted.unmount();
  });

  it('a refused link shows the daemon’s sentence beside the button', async () => {
    const withRepos = {
      ...PROJECT,
      repos: [{ path: 'a', remote: 'https://github.com/AcmeHarbor/one', provider: 'github' }],
    };
    const { client } = daemon({
      [LIST]: () => [withRepos],
      'GET /v1/git-accounts': [{ id: 'github-1', login: 'octocat', keys: { ssh: { id: 1 } } }],
      'PUT /v1/projects/:id/accounts': refusal(403, 'Linking needs the passkey.'),
    });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-github-accounts]') !== null, 'the accounts', interact);
    await interact(async () =>
      must(c.querySelector<HTMLInputElement>('[data-choice="github-1"] input'), 'the row').click(),
    );
    await press(byLabel(c, 'Use this account github'));
    await settleUntil(() => c.querySelector('[data-save-error="github"]') !== null, 'the refusal', interact);
    expect(c.querySelector('[data-save-error="github"]')?.textContent).toContain('Linking needs the passkey.');
    await mounted.unmount();
  });
});

describe('ProjectSettings: archive (P3)', () => {
  const ARCHIVE = 'POST /v1/projects/:id/archive';
  const UNARCHIVE = 'POST /v1/projects/:id/unarchive';
  const TIDY_LIST = 'GET /v1/tidy/worktrees/:project';
  const TIDY_CLEAN = 'POST /v1/tidy/worktrees/:project/clean-merged';
  const IDENTITY = { recordId: 'rec-1', branchRef: 'refs/heads/merged', checkout: '1:2', head: 'a'.repeat(40) };
  const STAMP = '2026-12-17T10:00:00.000Z';

  /** A daemon whose archive routes keep the project's `archivedAt`, as the real registry does. */
  const archiving = (extra: Record<string, unknown> = {}, calls: Call[] = []) => {
    const holder: { current: typeof PROJECT } = { current: PROJECT };
    const set = (archivedAt: string | undefined) => {
      const { archivedAt: _before, ...rest } = holder.current;
      holder.current = (archivedAt === undefined ? rest : { ...rest, archivedAt }) as typeof PROJECT;
      return holder.current;
    };
    const made = daemon(
      {
        [LIST]: () => [holder.current],
        [ARCHIVE]: () => set(STAMP),
        [UNARCHIVE]: () => set(undefined),
        ...extra,
      },
      calls,
    );
    return { ...made, holder };
  };

  it('Archive asks first, says nothing is deleted, then archives once and shows the way back', async () => {
    const calls: Call[] = [];
    const { client } = archiving({}, calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-settings-archive="active"]') !== null, 'the section', interact);
    expect(c.querySelector('[data-settings-archive]')?.textContent).toContain('Nothing is deleted');
    expect(sent(calls, ARCHIVE)).toHaveLength(0);
    await press(must(c.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(
      () => c.querySelector('[data-archive-confirm]:not([disabled])') !== null,
      'the confirm',
      interact,
    );
    expect(c.querySelector('[data-archive-cleanup]')).toBeNull();
    await press(must(c.querySelector('[data-archive-confirm]'), 'the confirm'));
    await settleUntil(() => c.querySelector('[data-settings-archive="archived"]') !== null, 'archived', interact);
    expect(sent(calls, ARCHIVE)).toHaveLength(1);
    expect(sent(calls, ARCHIVE)[0]?.params).toEqual({ id: PROJECT.id });
    expect(sent(calls, TIDY_CLEAN)).toHaveLength(0);
    await press(must(c.querySelector('[data-unarchive]'), 'unarchive'));
    await settleUntil(() => c.querySelector('[data-settings-archive="active"]') !== null, 'back', interact);
    expect(sent(calls, UNARCHIVE)).toHaveLength(1);
    await mounted.unmount();
  });

  it('offers to clean worktrees whose pull requests merged, and sends exactly those rows to Tidy first', async () => {
    const calls: Call[] = [];
    const { client } = archiving(
      {
        [TIDY_LIST]: {
          rows: [
            { worktree: { path: '/w/merged' }, verdict: { removable: true, reviewedIdentity: IDENTITY } },
            { worktree: { path: '/w/open' }, verdict: { removable: false } },
            { worktree: { path: '/w/odd' }, verdict: { removable: true } },
          ],
        },
        [TIDY_CLEAN]: { removed: [{}], skipped: [] },
      },
      calls,
    );
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-archive-ask]') !== null, 'the section', interact);
    await press(must(c.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(() => c.querySelector('[data-archive-cleanup]') !== null, 'the offer', interact);
    expect(c.querySelector('[data-archive-cleanup]')?.textContent).toContain('1 worktree has a merged pull request');
    await press(must(c.querySelector('[data-archive-confirm]'), 'the confirm'));
    await settleUntil(() => c.querySelector('[data-settings-archive="archived"]') !== null, 'archived', interact);
    expect(sent(calls, TIDY_CLEAN)[0]?.body).toEqual({ worktrees: [{ path: '/w/merged', identity: IDENTITY }] });
    expect(calls.findIndex(call => call.route === TIDY_CLEAN)).toBeLessThan(
      calls.findIndex(call => call.route === ARCHIVE),
    );
    await mounted.unmount();
  });

  it('leaves the worktrees alone when the box is unticked, and "Not now" closes the ask', async () => {
    const calls: Call[] = [];
    const { client } = archiving(
      {
        [TIDY_LIST]: {
          rows: [{ worktree: { path: '/w/merged' }, verdict: { removable: true, reviewedIdentity: IDENTITY } }],
        },
      },
      calls,
    );
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-archive-ask]') !== null, 'the section', interact);
    await press(must(c.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(() => c.querySelector('[data-archive-clean]') !== null, 'the offer', interact);
    await press(must(c.querySelector('[data-archive-cancel]'), 'not now'));
    expect(c.querySelector('[data-archive-panel]')).toBeNull();
    await press(must(c.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(() => c.querySelector('[data-archive-clean]') !== null, 'the offer', interact);
    await press(must(c.querySelector('[data-archive-clean]'), 'the box'));
    await press(must(c.querySelector('[data-archive-confirm]'), 'the confirm'));
    await settleUntil(() => c.querySelector('[data-settings-archive="archived"]') !== null, 'archived', interact);
    expect(sent(calls, TIDY_CLEAN)).toHaveLength(0);
    await mounted.unmount();
  });

  it('says how many ferrets are still running in the project, counting only the active ones in its folder', async () => {
    const ferret = (id: string, folder: string, state: string) => ({
      id,
      name: id,
      harness: 'claude-code',
      folder,
      state,
      stateAt: '2026-12-17T10:00:00.000Z',
    });
    const { client } = archiving({
      'GET /v1/ferrets': [
        ferret('a', PROJECT.path, 'working'),
        ferret('b', PROJECT.path, 'idle'),
        ferret('c', PROJECT.path, 'stopped'),
        ferret('d', '/elsewhere', 'working'),
      ],
    });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-archive-ask]') !== null, 'the section', interact);
    await press(must(c.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(() => c.querySelector('[data-archive-running]') !== null, 'the warning', interact);
    expect(c.querySelector('[data-archive-running]')?.textContent).toContain('2 ferrets are still running');
    await mounted.unmount();
  });

  it('says nothing about ferrets when none run here, or when the daemon cannot list them', async () => {
    const none = archiving({ 'GET /v1/ferrets': [] });
    const first = await mount(screen(none.client));
    await settleUntil(() => first.container.querySelector('[data-archive-ask]') !== null, 'the section', interact);
    await press(must(first.container.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(
      () => first.container.querySelector('[data-archive-confirm]:not([disabled])') !== null,
      'the confirm',
      interact,
    );
    expect(first.container.querySelector('[data-archive-running]')).toBeNull();
    await first.unmount();

    const refused = archiving({ 'GET /v1/ferrets': refusal(503, 'Ferrets is off.') });
    const second = await mount(screen(refused.client));
    await settleUntil(() => second.container.querySelector('[data-archive-ask]') !== null, 'the section', interact);
    await press(must(second.container.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(
      () => second.container.querySelector('[data-archive-confirm]:not([disabled])') !== null,
      'the confirm',
      interact,
    );
    expect(second.container.querySelector('[data-archive-running]')).toBeNull();
    await second.unmount();
  });

  it('a refused archive stays on the screen with the daemon’s sentence, and so does a refused unarchive', async () => {
    const { client } = archiving({ [ARCHIVE]: refusal(403, 'Archiving needs the passkey.') });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-archive-ask]') !== null, 'the section', interact);
    await press(must(c.querySelector('[data-archive-ask]'), 'the ask'));
    await settleUntil(
      () => c.querySelector('[data-archive-confirm]:not([disabled])') !== null,
      'the confirm',
      interact,
    );
    await press(must(c.querySelector('[data-archive-confirm]'), 'the confirm'));
    await settleUntil(() => c.querySelector('[data-archive-error]') !== null, 'the refusal', interact);
    expect(c.querySelector('[data-archive-error]')?.textContent).toContain('Archiving needs the passkey.');
    await mounted.unmount();

    const archived = { ...PROJECT, archivedAt: STAMP };
    const second = archiving({ [LIST]: () => [archived], [UNARCHIVE]: refusal(403, 'Unarchiving needs the passkey.') });
    const again = await mount(screen(second.client));
    const d = again.container;
    await settleUntil(() => d.querySelector('[data-settings-archive="archived"]') !== null, 'archived', interact);
    await press(must(d.querySelector('[data-unarchive]'), 'unarchive'));
    await settleUntil(() => d.querySelector('[data-archive-error]') !== null, 'the refusal', interact);
    expect(d.querySelector('[data-archive-error]')?.textContent).toContain('Unarchiving needs the passkey.');
    await again.unmount();
  });
});

const IDENTITIES = 'GET /v1/browser/identities';
const profiles = { identities: [{ identity: 'agent', builtIn: true }, { identity: 'work' }], maxRunning: 4 };

describe('ProjectSettings: the home profile', () => {
  it('lists the machine’s browser profiles, saves the pick under browser, and says the one sentence', async () => {
    const calls: Call[] = [];
    const { client, state } = daemon({ [IDENTITIES]: profiles }, calls);
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-home-profile] button') !== null, 'the profile picker', interact);
    expect(c.querySelector('[data-home-profile-sentence]')?.textContent).toBe(
      'Ferrets in this project sign in from this profile.',
    );
    expect(byLabel(c, 'Save browser').disabled).toBe(true);
    await press(must(c.querySelector('[data-home-profile] button'), 'the profile dropdown'));
    await press(
      must(
        [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').trim() === 'work'),
        'the work row',
      ),
    );
    await press(byLabel(c, 'Save browser'));
    await settleUntil(() => c.querySelector('[data-saved="browser"]') !== null, 'the save', interact);
    expect(state.text).toBe('browser:\n  homeProfile: "work"\n');
    expect(sent(calls, PATCH)).toHaveLength(0);
    await mounted.unmount();
  });

  it('shows the file’s own profile once read', async () => {
    const { client, state } = daemon({ [IDENTITIES]: profiles });
    state.exists = true;
    state.text = 'browser:\n  homeProfile: "work"\n';
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(
      () => (c.querySelector('[data-home-profile] button')?.textContent ?? '').includes('work'),
      'the saved profile',
      interact,
    );
    expect(byLabel(c, 'Save browser').disabled).toBe(true);
    await mounted.unmount();
  });

  it('when the profiles cannot be listed it says why and takes a typed name, with the default shown', async () => {
    const { client, state } = daemon({ [IDENTITIES]: refusal(403, 'This device may not use the browser.') });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-home-profile-error]') !== null, 'the sentence', interact);
    expect(c.querySelector('[data-home-profile-error]')?.textContent).toContain('This device may not use the browser.');
    const field = must(c.querySelector<HTMLInputElement>('[data-home-profile-typed] input'), 'the name field');
    expect(field.placeholder).toBe('agent');
    await interact(() => typeInto(field, 'x'.repeat(129)));
    expect(c.querySelector('[data-home-profile-problem]')).not.toBeNull();
    expect(byLabel(c, 'Save browser').disabled).toBe(true);
    await interact(() => typeInto(field, 'client-a'));
    expect(c.querySelector('[data-home-profile-problem]')).toBeNull();
    await press(byLabel(c, 'Save browser'));
    await settleUntil(() => c.querySelector('[data-saved="browser"]') !== null, 'the save', interact);
    expect(state.text).toContain('homeProfile: "client-a"');
    await mounted.unmount();
  });

  it('a refused save keeps the pick and shows the daemon’s sentence', async () => {
    const { client } = daemon({ [IDENTITIES]: profiles, [PUT]: refusal(403, 'This device may not change settings.') });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-home-profile] button') !== null, 'the picker', interact);
    await press(must(c.querySelector('[data-home-profile] button'), 'the dropdown'));
    await press(
      must(
        [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').trim() === 'work'),
        'the work row',
      ),
    );
    await press(byLabel(c, 'Save browser'));
    await settleUntil(() => c.querySelector('[data-save-error="browser"]') !== null, 'the refusal', interact);
    expect(c.querySelector('[data-save-error="browser"]')?.textContent).toContain('may not change settings');
    expect(byLabel(c, 'Save browser').disabled).toBe(false);
    await mounted.unmount();
  });

  it('a save the daemon HOLDS is said to wait, never ticked as Saved: browser, defaults, merging', async () => {
    const held = (call: Call) => ({ path: (call.body as { path: string }).path, etag: 'e2', outcome: 'pending' });
    const { client } = daemon({ [IDENTITIES]: profiles, [PUT]: held });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(() => c.querySelector('[data-home-profile] button') !== null, 'the picker', interact);
    await press(must(c.querySelector('[data-home-profile] button'), 'the dropdown'));
    await press(
      must(
        [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').trim() === 'work'),
        'the work row',
      ),
    );
    await press(byLabel(c, 'Save browser'));
    await settleUntil(() => c.querySelector('[data-save-held="browser"]') !== null, 'the held words', interact);
    expect(c.querySelector('[data-saved="browser"]')).toBeNull();
    expect(c.querySelector('[data-save-held="browser"]')?.textContent).toBe(HELD_SAVE_WORDS);
    await settleUntil(() => c.querySelector('[data-defaults-runtime] button') !== null, 'the defaults read', interact);
    await press(must(c.querySelector('[data-defaults-runtime] button'), 'the runtime dropdown'));
    await press(
      must(
        [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').includes('codex')),
        'the codex row',
      ),
    );
    await press(byLabel(c, 'Save defaults'));
    await settleUntil(() => c.querySelector('[data-save-held="defaults"]') !== null, 'the held words', interact);
    expect(c.querySelector('[data-saved="defaults"]')).toBeNull();
    await mounted.unmount();
  });

  it('a held merging choice says it waits: standing consent keeps its "lets no ferret merge by itself" sentence, never gets a tick', async () => {
    const held = (call: Call) => ({ path: (call.body as { path: string }).path, etag: 'e2', outcome: 'pending' });
    const { client } = daemon({ [PUT]: held });
    const mounted = await mount(screen(client));
    const c = mounted.container;
    const radio = (index: number) =>
      c.querySelectorAll<HTMLInputElement>('[data-merging] input[type="radio"]')[index] ?? null;
    await settleUntil(() => radio(2) !== null, 'the choices', interact);
    // Always (standing consent) keeps its "lets no ferret merge by itself" sentence; Never has only the shared words.
    for (const [index, choice] of [
      [1, 'always'],
      [2, 'never'],
    ] as const) {
      await press(must(radio(index), `the ${choice} choice`));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(
        () => c.querySelector('[data-save-held="merging"]')?.textContent === heldWords(choice),
        `the held words for ${choice}`,
        interact,
      );
      expect(c.querySelector('[data-saved="merging"]')).toBeNull();
    }
    expect(heldWords('always')).toContain('lets no ferret merge by itself');
    expect(heldWords('never')).toBe(HELD_SAVE_WORDS);
    await mounted.unmount();
  });

  describe('Merging: one click is one choice, also right after a save the daemon held', () => {
    const CONSENT = 'GET /v1/git-accounts/merge-consent/:project';
    /**
     * A daemon that HOLDS `always` (a loosening) and applies anything else; every write it was sent is kept. As the real one
     * does, a held edit is what the FILE then holds (the text a read returns), while what is in effect stays `ask`.
     */
    const holdingAlways = () => {
      const puts: string[] = [];
      // What is IN FORCE: what the last applied write said (a held Always never gets here).
      let inForce: 'ask' | 'never' = 'ask';
      const made = daemon({
        [CONSENT]: () => ({ setting: inForce, repos: [] }),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          made.state.text = text;
          made.state.exists = true;
          made.state.pending = text.includes('always');
          if (made.state.pending) return { path, etag: 'e2', outcome: 'pending' };
          inForce = text.includes('never') ? 'never' : 'ask';
          return { path, etag: 'e3', outcome: 'applied' };
        },
      });
      return { ...made, puts, setInForce: (setting: 'ask' | 'never') => (inForce = setting) };
    };
    const radio = (c: HTMLElement, index: number) =>
      c.querySelectorAll<HTMLInputElement>('[data-merging] input[type="radio"]')[index] ?? null;
    const INDEX = { ask: 0, always: 1, never: 2 } as const;
    const heldAlways = async (c: HTMLElement) => {
      await settleUntil(() => radio(c, 2) !== null, 'the choices', interact);
      await press(must(radio(c, INDEX.always), 'the always choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-save-held="merging"]') !== null, 'the held words', interact);
    };

    for (const choice of ['never', 'ask'] as const) {
      it(`after a held Always, ONE click on ${choice} chooses it, turns Save on, and Save sends exactly one write with ${choice}`, async () => {
        const { client, puts } = holdingAlways();
        const mounted = await mount(screen(client));
        const c = mounted.container;
        await heldAlways(c);
        expect(puts).toHaveLength(1);
        if (choice === 'ask') {
          // Ask is what is in force: "Keep Ask me" saves it by itself (ONE write) and takes the waiting Always out.
          await press(must(c.querySelector('[data-merging-keep="ask"]'), 'the Keep button'));
        } else {
          await press(must(radio(c, INDEX[choice]), `the ${choice} choice`));
          // Still chosen after the screen has settled: the file's value must not take the click back.
          await interact(async () => {});
          expect(radio(c, INDEX[choice])?.checked).toBe(true);
          expect(radio(c, INDEX.always)?.checked).toBe(false);
          expect(byLabel(c, 'Save merging').disabled).toBe(false);
          await press(byLabel(c, 'Save merging'));
        }
        await settleUntil(() => puts.length === 2, 'the second write', interact);
        expect(puts[1]).toContain(choice);
        expect(puts[1]).not.toContain('always');
        await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
        expect(puts).toHaveLength(2);
        await mounted.unmount();
      });
    }

    it('Always chosen again while that very Always waits: the radio follows the click, the waiting word stays, and Save stays off (no second save)', async () => {
      const { client, puts } = holdingAlways();
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await heldAlways(c);
      await press(must(radio(c, INDEX.never), 'the never choice'));
      expect(radio(c, INDEX.never)?.checked).toBe(true);
      await press(must(radio(c, INDEX.always), 'the always choice'));
      await interact(async () => {});
      expect(radio(c, INDEX.always)?.checked).toBe(true);
      expect(c.querySelector('[data-merging-waiting="always"]')?.textContent).toBe(
        'Waiting for you: Ferrets may merge',
      );
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      expect(puts).toHaveLength(1);
      await mounted.unmount();
    });

    it('after a held Always the radios go back to what is in force and the waiting Always stands beside them', async () => {
      const { client } = holdingAlways();
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await heldAlways(c);
      await settleUntil(
        () => c.querySelector('[data-merging-waiting="always"]') !== null,
        'the waiting words',
        interact,
      );
      expect(radio(c, INDEX.ask)?.checked).toBe(true);
      expect(radio(c, INDEX.always)?.checked).toBe(false);
      await mounted.unmount();
    });

    it('the folded line (a phone) says what is IN EFFECT (read from the daemon), not the choice that waits', async () => {
      phone();
      const { client } = holdingAlways();
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(
        () => c.querySelector('[data-settings-toggle="merging"]') !== null,
        'the folded section',
        interact,
      );
      await press(must(c.querySelector('[data-settings-toggle="merging"]'), 'the Merging toggle'));
      await heldAlways(c);
      await press(must(c.querySelector('[data-settings-toggle="merging"]'), 'the Merging toggle'));
      await settleUntil(
        () => c.querySelector('[data-settings-summary="merging"]')?.textContent === 'Ask me',
        'the folded line',
        interact,
      );
      await mounted.unmount();
    });
  });

  describe('Merging: what is in force is read by the screen itself, and read again when it may have moved', () => {
    const CONSENT = 'GET /v1/git-accounts/merge-consent/:project';
    const ALWAYS_FILE = 'consent:\n  merge: always\n';
    const radio = (c: HTMLElement, index: number) =>
      c.querySelectorAll<HTMLInputElement>('[data-merging] input[type="radio"]')[index] ?? null;
    const summary = (c: HTMLElement) => c.querySelector('[data-settings-summary="merging"]')?.textContent;
    /** A promise a test settles by hand: the way to hold an answer back (a slow relay) and let it through. */
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>(resolve => (open = resolve));
      return { opened, open };
    };
    const frame = { plugin: 'projects', path: `projects/${PROJECT.id}.yaml`, state: 'valid', etag: 'e9' };

    it('a folded line (a phone) says "Who may merge" until the consent has been read, and never the waiting Always the file holds', async () => {
      phone();
      const hold = gate();
      const { client, state } = daemon({
        [CONSENT]: async () => {
          await hold.opened;
          return { setting: 'never', repos: [] };
        },
      });
      state.text = ALWAYS_FILE;
      state.exists = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => summary(c) !== undefined, 'the folded line', interact);
      await interact(async () => {});
      expect(summary(c)).toBe('Who may merge');
      hold.open();
      await settleUntil(() => summary(c) === 'Never', 'what is in force', interact);
      await mounted.unmount();
    });

    it('a consent that cannot be read leaves the folded line saying "Who may merge", never the file’s Always', async () => {
      phone();
      const { client, state } = daemon({ [CONSENT]: refusal(503, 'Git accounts is off') });
      state.text = ALWAYS_FILE;
      state.exists = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => summary(c) !== undefined, 'the folded line', interact);
      await interact(async () => {});
      await interact(async () => {});
      expect(summary(c)).toBe('Who may merge');
      await mounted.unmount();
    });

    it('a page opened while Always waits starts on what is in force and says what waits, beside the choices', async () => {
      const { client, state } = daemon({ [CONSENT]: () => ({ setting: 'ask', repos: [] }) });
      state.text = ALWAYS_FILE;
      state.exists = true;
      state.pending = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(
        () => c.querySelector('[data-merging-waiting]')?.textContent === 'Waiting for you: Ferrets may merge',
        'the waiting words',
        interact,
      );
      expect(radio(c, 0)?.checked).toBe(true);
      expect(radio(c, 1)?.checked).toBe(false);
      await mounted.unmount();
    });

    it('a click made while the file read after a save is still out is never set back by that read', async () => {
      const hold = gate();
      let reads = 0;
      let saved = false;
      const { client, state } = daemon({
        [CONSENT]: () => ({ setting: 'ask', repos: [] }),
        [FILE]: async (call: Call) => {
          const path = call.query?.path ?? '';
          if (!path.startsWith('projects/')) return { path, exists: false, text: '', etag: 'absent' };
          reads += 1;
          // Reads before the save answer at once; the one after it is held back.
          if (saved) await hold.opened;
          return { path, exists: state.exists, text: state.text, etag: 'e1' };
        },
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          state.text = text;
          state.exists = true;
          saved = true;
          return { path, etag: 'e2', outcome: 'pending' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => radio(c, 2) !== null && reads >= 1, 'the choices', interact);
      await press(must(radio(c, 1), 'the always choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-save-held="merging"]') !== null, 'the held words', interact);
      await press(must(radio(c, 2), 'the never choice'));
      expect(radio(c, 2)?.checked).toBe(true);
      hold.open();
      await interact(async () => {});
      await interact(async () => {});
      expect(radio(c, 2)?.checked).toBe(true);
      expect(radio(c, 1)?.checked).toBe(false);
      expect(byLabel(c, 'Save merging').disabled).toBe(false);
      await mounted.unmount();
    });

    it('after a save, what is in force is read again (one more read of the consent)', async () => {
      const { client, calls } = (() => {
        let inForce: 'ask' | 'never' = 'ask';
        const made = daemon({
          [CONSENT]: () => ({ setting: inForce, repos: [] }),
          [PUT]: (call: Call) => {
            inForce = 'never';
            made.state.text = (call.body as { text: string }).text;
            made.state.exists = true;
            return { path: (call.body as { path: string }).path, etag: 'e2', outcome: 'applied' };
          },
        });
        return { client: made.client, calls: made.calls };
      })();
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => radio(c, 2) !== null, 'the choices', interact);
      const before = sent(calls, CONSENT).length;
      await press(must(radio(c, 2), 'the never choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      await settleUntil(() => sent(calls, CONSENT).length > before, 'the consent read again', interact);
      await mounted.unmount();
    });

    it('a confirm made elsewhere (the file moved: a kernel.config-changed frame) is read again: the waiting words go and Always is in force', async () => {
      let inForce: 'ask' | 'always' = 'ask';
      const { client, state } = daemon({ [CONSENT]: () => ({ setting: inForce, repos: [] }) });
      state.text = ALWAYS_FILE;
      state.exists = true;
      state.pending = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-merging-waiting]') !== null, 'the waiting words', interact);
      inForce = 'always';
      state.pending = false;
      await interact(async () => emit(client, frame));
      await settleUntil(() => c.querySelector('[data-merging-waiting]') === null, 'the waiting words gone', interact);
      expect(radio(c, 1)?.checked).toBe(true);
      await mounted.unmount();
    });
  });

  describe('Merging: two reads of different speed are one round', () => {
    const CONSENT = 'GET /v1/git-accounts/merge-consent/:project';
    const ALWAYS_FILE = 'consent:\n  merge: always\n';
    const radio = (c: HTMLElement, index: number) =>
      c.querySelectorAll<HTMLInputElement>('[data-merging] input[type="radio"]')[index] ?? null;
    const checked = (c: HTMLElement) => [0, 1, 2].filter(index => radio(c, index)?.checked === true);
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>(resolve => (open = resolve));
      return { opened, open };
    };
    const frame = { plugin: 'projects', path: `projects/${PROJECT.id}.yaml`, state: 'valid', etag: 'e9' };

    it('Always in force, Ask chosen and saved: the slow consent read says "Checking…", never the old Always, offers no Keep, and Save is off (no second write)', async () => {
      let inForce: 'always' | 'ask' = 'always';
      const hold = gate();
      let hold_ = false;
      const puts: string[] = [];
      const { client, state } = daemon({
        [CONSENT]: async () => {
          if (hold_) await hold.opened;
          return { setting: inForce, repos: [] };
        },
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          state.text = text;
          state.exists = true;
          inForce = 'ask';
          hold_ = true;
          return { path, etag: 'e2', outcome: 'applied' };
        },
      });
      state.text = ALWAYS_FILE;
      state.exists = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => radio(c, 1)?.checked === true, 'Always in force', interact);
      await press(must(radio(c, 0), 'the ask choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => puts.length === 1, 'the write', interact);
      await settleUntil(() => c.querySelector('[data-merging-checking]') !== null, 'Checking…', interact);
      expect(c.querySelector('[data-merging-waiting]')).toBeNull();
      expect(c.querySelector('[data-merging-keep]')).toBeNull();
      expect(c.querySelector('[data-merging-line]')).toBeNull();
      expect(checked(c)).toEqual([0]);
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      hold.open();
      await settleUntil(() => c.querySelector('[data-merging-checking]') === null, 'the read', interact);
      expect(puts).toHaveLength(1);
      expect(c.querySelector('[data-merging-waiting]')).toBeNull();
      expect(checked(c)).toEqual([0]);
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      await mounted.unmount();
    });

    it('while what is in force is unknown (slow, or the read failed) no radio is chosen: never the file’s waiting Always', async () => {
      const hold = gate();
      const slow = daemon({
        [CONSENT]: async () => {
          await hold.opened;
          return { setting: 'ask', repos: [] };
        },
      });
      slow.state.text = ALWAYS_FILE;
      slow.state.exists = true;
      slow.state.pending = true;
      const first = await mount(screen(slow.client));
      await settleUntil(() => radio(first.container, 2) !== null, 'the choices', interact);
      await interact(async () => {});
      expect(checked(first.container)).toEqual([]);
      hold.open();
      await settleUntil(() => checked(first.container).length === 1, 'the read', interact);
      expect(checked(first.container)).toEqual([0]);
      await first.unmount();
      const failing = daemon({ [CONSENT]: refusal(503, 'Git accounts is off') });
      failing.state.text = ALWAYS_FILE;
      failing.state.exists = true;
      failing.state.pending = true;
      const second = await mount(screen(failing.client));
      const c = second.container;
      await settleUntil(() => c.querySelector('[data-merging-error]') !== null, 'the failure', interact);
      expect(c.querySelector('[data-merging-error]')?.textContent).toContain('Could not read what is in force');
      expect(checked(c)).toEqual([]);
      expect(c.querySelector('[data-merging-waiting]')).toBeNull();
      await second.unmount();
    });

    it('a stricter choice can be saved while what is in force is still being read: Never during "Checking…" is ONE write and says Saved', async () => {
      const hold = gate();
      const puts: string[] = [];
      const { client, state } = daemon({
        [CONSENT]: async () => {
          await hold.opened;
          return { setting: 'ask', repos: [] };
        },
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          state.text = text;
          state.exists = true;
          return { path, etag: 'e2', outcome: 'applied' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(
        () => radio(c, 2) !== null && c.querySelector('[data-merging-checking]') !== null,
        'Checking…',
        interact,
      );
      await press(must(radio(c, 2), 'the never choice'));
      expect(radio(c, 2)?.checked).toBe(true);
      expect(byLabel(c, 'Save merging').disabled).toBe(false);
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      expect(puts).toHaveLength(1);
      expect(puts[0]).toContain('never');
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      hold.open();
      await mounted.unmount();
    });

    it('while the consent read FAILS, an applied save is one write and "Saved", and a second press sends nothing', async () => {
      const puts: string[] = [];
      const { client, state } = daemon({
        [CONSENT]: refusal(503, 'Git accounts is off'),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          state.text = text;
          state.exists = true;
          return { path, etag: 'e2', outcome: 'applied' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-merging-error]') !== null, 'the failure', interact);
      await press(must(radio(c, 2), 'the never choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      await settleUntil(() => c.querySelector('[data-merging-error]') !== null, 'the failure again', interact);
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      await press(byLabel(c, 'Save merging'));
      expect(puts).toHaveLength(1);
      await mounted.unmount();
    });

    it('a held Always clicked again before the round has been read again makes no second save', async () => {
      const hold = gate();
      let held = false;
      const puts: string[] = [];
      const { client, state } = daemon({
        [CONSENT]: async () => {
          if (held) await hold.opened;
          return { setting: 'ask', repos: [] };
        },
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          state.text = text;
          state.exists = true;
          state.pending = true;
          held = true;
          return { path, etag: 'e2', outcome: 'pending' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => radio(c, 0)?.checked === true, 'ask in force', interact);
      await press(must(radio(c, 1), 'the always choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-save-held="merging"]') !== null, 'the held words', interact);
      await press(must(radio(c, 1), 'the always choice again'));
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      expect(puts).toHaveLength(1);
      hold.open();
      await mounted.unmount();
    });

    it('a held Always dropped elsewhere, the round read again: Always clicked again turns Save on and sends ONE write', async () => {
      const puts: string[] = [];
      const { client, state } = daemon({
        [CONSENT]: () => ({ setting: 'ask', repos: [] }),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          state.text = text;
          state.exists = true;
          state.pending = text.includes('always') && puts.length === 1;
          return { path, etag: 'e2', outcome: state.pending ? 'pending' : 'applied' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => radio(c, 0)?.checked === true, 'ask in force', interact);
      await press(must(radio(c, 1), 'the always choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-save-held="merging"]') !== null, 'the held words', interact);
      await settleUntil(
        () => c.querySelector('[data-merging-waiting="always"]') !== null,
        'the waiting words',
        interact,
      );
      // Somebody drops the waiting Always elsewhere: the file goes back to Ask and nothing waits; the kernel says so.
      state.text = '';
      state.pending = false;
      await interact(async () => emit(client, frame));
      await settleUntil(() => c.querySelector('[data-merging-waiting]') === null, 'the waiting words gone', interact);
      await press(must(radio(c, 1), 'the always choice again'));
      expect(byLabel(c, 'Save merging').disabled).toBe(false);
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => puts.length === 2, 'the second write', interact);
      expect(puts[1]).toContain('always');
      await mounted.unmount();
    });

    it('"Keep Ask me" is the same outlined button as "Keep it off" (not a plain-text ghost one) and stands under the waiting words', async () => {
      const { client, state } = daemon({ [CONSENT]: () => ({ setting: 'ask', repos: [] }) });
      state.text = ALWAYS_FILE;
      state.exists = true;
      state.pending = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-merging-keep="ask"]') !== null, 'the Keep button', interact);
      const keep = must(c.querySelector('[data-merging-keep="ask"]'), 'Keep');
      expect(keep.getAttribute('data-variant')).not.toBe('ghost');
      expect(keep.getAttribute('data-size')).not.toBe('sm');
      expect(keep.parentElement?.className).toContain('justify-items-start');
      await mounted.unmount();
    });

    it('Never saved while the consent read FAILS, then Always is confirmed elsewhere and the read still fails: the false "Saved" goes and Save is on, so Never can be sent again', async () => {
      const { client, state } = daemon({
        [CONSENT]: refusal(503, 'Git accounts is off'),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          state.text = text;
          state.exists = true;
          return { path, etag: 'e2', outcome: 'applied' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-merging-error]') !== null, 'the read problem', interact);
      await press(must(radio(c, 2), 'the never choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      // Elsewhere Always was confirmed: the file now says it, nothing waits, and the consent read still fails.
      state.text = ALWAYS_FILE;
      state.pending = false;
      await interact(async () => emit(client, frame));
      await settleUntil(() => !byLabel(c, 'Save merging').disabled, 'Save on again', interact);
      expect(c.querySelector('[data-saved="merging"]')).toBeNull();
      await mounted.unmount();
    });

    it('F2) Never saved and in effect while the consent read FAILS, then a ferret’s Always only WAITS: what the file says is not in force, so "Saved" stays and Save stays off', async () => {
      const { client, state } = daemon({
        [CONSENT]: refusal(503, 'Git accounts is off'),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          state.text = text;
          state.exists = true;
          return { path, etag: 'e2', outcome: 'applied' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-merging-error]') !== null, 'the read problem', interact);
      await press(must(radio(c, 2), 'the never choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      // A ferret writes Always: it WAITS for the owner, Never is still what is in force, and the consent read still fails.
      state.text = ALWAYS_FILE;
      state.pending = true;
      await interact(async () => emit(client, frame));
      for (let turn = 0; turn < 12; turn += 1) await interact(async () => await Promise.resolve());
      expect(byLabel(c, 'Save merging').disabled).toBe(true);
      expect(c.querySelector('[data-saved="merging"]')).not.toBeNull();
      await mounted.unmount();
    });

    it('"Keep Ask me" saves by itself, ONE write', async () => {
      const puts: string[] = [];
      const { client, state } = daemon({
        [CONSENT]: () => ({ setting: 'ask', repos: [] }),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          state.text = text;
          state.pending = false;
          return { path, etag: 'e2', outcome: 'applied' };
        },
      });
      state.text = ALWAYS_FILE;
      state.exists = true;
      state.pending = true;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-merging-keep="ask"]') !== null, 'the Keep button', interact);
      await press(must(c.querySelector('[data-merging-keep="ask"]'), 'Keep'));
      await settleUntil(() => c.querySelector('[data-saved="merging"]') !== null, 'the tick', interact);
      expect(puts).toHaveLength(1);
      expect(puts[0]).not.toContain('always');
      expect(c.querySelector('[data-merging-waiting]')).toBeNull();
      await mounted.unmount();
    });

    it('the page’s own file frame does not wipe "Saved" or the held words of its own save', async () => {
      const { client, state } = daemon({
        [CONSENT]: () => ({ setting: 'ask', repos: [] }),
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          state.text = text;
          state.exists = true;
          state.pending = true;
          return { path, etag: 'e2', outcome: 'pending' };
        },
      });
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => radio(c, 2) !== null && radio(c, 0)?.checked === true, 'the choices', interact);
      await press(must(radio(c, 1), 'the always choice'));
      await press(byLabel(c, 'Save merging'));
      await settleUntil(() => c.querySelector('[data-save-held="merging"]') !== null, 'the held words', interact);
      const words = c.querySelector('[data-save-held="merging"]')?.textContent;
      await interact(async () => emit(client, frame));
      await interact(async () => {});
      await interact(async () => {});
      expect(c.querySelector('[data-save-held="merging"]')?.textContent).toBe(words);
      await mounted.unmount();
    });

    it('copied settings applied on this screen: what is in force is read again (the old answer forgotten, then the new one)', async () => {
      const HELD = 'GET /v1/projects/:id/settings-proposal';
      let reads = 0;
      const { client, calls } = (() => {
        const made = daemon({
          [CONSENT]: () => {
            reads += 1;
            return { setting: 'ask', repos: [] };
          },
          [HELD]: {
            proposal: {
              from: 'laptop',
              receivedAt: '2026-12-18T10:00:00.000Z',
              revision: '11111111-1111-4111-8111-111111111111',
              files: [{ collection: 'projects', text: 'consent:\n  merge: never\n' }],
            },
          },
          'DELETE /v1/projects/:id/settings-proposal': { proposal: null },
        });
        return { client: made.client, calls: made.calls };
      })();
      void calls;
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-settings-proposal-apply]') !== null, 'the proposal', interact);
      const before = reads;
      await press(must(c.querySelector('[data-settings-proposal-apply]'), 'Apply'));
      await settleUntil(() => reads > before, 'the consent read again', interact);
      await mounted.unmount();
    });
  });

  describe('the same one-click rule for the browser profile and the default runtime, right after a held save', () => {
    const option = (text: string) =>
      must(
        [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').includes(text)),
        `the ${text} row`,
      );
    /** A daemon that holds every write (as the file then holds it) and keeps what it was sent. */
    const holdingAll = () => {
      const puts: string[] = [];
      const made = daemon({
        [IDENTITIES]: profiles,
        [PUT]: (call: Call) => {
          const { path, text } = call.body as { path: string; text: string };
          puts.push(text);
          made.state.text = text;
          made.state.exists = true;
          return { path, etag: 'e2', outcome: 'pending' };
        },
      });
      return { ...made, puts };
    };

    it('browser profile: after a held save, ONE pick of another profile is chosen, Save is on, and it sends one write', async () => {
      const { client, puts } = holdingAll();
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-home-profile] button') !== null, 'the picker', interact);
      await press(must(c.querySelector('[data-home-profile] button'), 'the dropdown'));
      await press(option('work'));
      await press(byLabel(c, 'Save browser'));
      await settleUntil(() => c.querySelector('[data-save-held="browser"]') !== null, 'the held words', interact);
      await press(must(c.querySelector('[data-home-profile] button'), 'the dropdown'));
      await press(option('agent'));
      await interact(async () => {});
      expect(must(c.querySelector('[data-home-profile] button'), 'the dropdown').textContent).toContain('agent');
      expect(byLabel(c, 'Save browser').disabled).toBe(false);
      await press(byLabel(c, 'Save browser'));
      await settleUntil(() => puts.length === 2, 'the second write', interact);
      await mounted.unmount();
    });

    it('default runtime: after a held save, ONE pick of another runtime is chosen, Save is on, and it sends one write', async () => {
      const { client, puts } = holdingAll();
      const mounted = await mount(screen(client));
      const c = mounted.container;
      await settleUntil(() => c.querySelector('[data-defaults-runtime] button') !== null, 'the picker', interact);
      await press(must(c.querySelector('[data-defaults-runtime] button'), 'the dropdown'));
      await press(option('codex'));
      await press(byLabel(c, 'Save defaults'));
      await settleUntil(() => c.querySelector('[data-save-held="defaults"]') !== null, 'the held words', interact);
      await press(must(c.querySelector('[data-defaults-runtime] button'), 'the dropdown'));
      await press(option('Machine default'));
      await interact(async () => {});
      expect(must(c.querySelector('[data-defaults-runtime] button'), 'the dropdown').textContent).toContain(
        'Machine default',
      );
      expect(byLabel(c, 'Save defaults').disabled).toBe(false);
      await press(byLabel(c, 'Save defaults'));
      await settleUntil(() => puts.length === 2, 'the second write', interact);
      await mounted.unmount();
    });
  });

  it('on a phone the folded line says the profile', async () => {
    phone();
    const { client, state } = daemon({ [IDENTITIES]: profiles });
    state.exists = true;
    state.text = 'browser:\n  homeProfile: "work"\n';
    const mounted = await mount(screen(client));
    const c = mounted.container;
    await settleUntil(
      () => c.querySelector('[data-settings-summary="browser"]')?.textContent === 'Profile: work',
      'the summary',
      interact,
    );
    await mounted.unmount();
  });
});
