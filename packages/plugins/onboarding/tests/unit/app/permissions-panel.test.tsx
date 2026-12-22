/**
 * THE PERMISSIONS PANEL OVER A FAKE DAEMON CLIENT (the lost proof of the deleted browser test): what goes on the wire. The PUT carries
 * ONLY `permissionMode` against the etag the page just read; a reply of `pending` is a held save; a file whose state is `invalid` or
 * `pending` is never read as in effect; a refusal (403) is a no, not a retry; a list that cannot be read is NOT "no tools".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createPermissionsPanel, readStandingNow } from '../../../app/features/permissions/permissions-panel.tsx';
import { GoOnLater, HeldSave } from '../../../app/features/setup-flow/held-save.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

interface World {
  readonly puts: { path: string; text: string; etag: string }[];
  readonly files: Record<string, { text: string; etag: string; state?: string }>;
  /** What `PUT /v1/config/file` answers: `applied`, `pending` (held), or a thrown refusal / failure. */
  put: 'applied' | 'pending' | { status: number; message: string };
  listFails: boolean;
}

const world = (over: Partial<World> = {}): World => ({
  puts: [],
  files: {
    'harness-claude-code.yaml': { text: 'binary: claude\n', etag: 'e-claude' },
    'harness-codex.yaml': { text: '', etag: 'e-codex' },
  },
  put: 'applied',
  listFails: false,
  ...over,
});

const clientOf = (w: World): PluginClient =>
  ({
    async call(
      route: string,
      request?: { query?: { path: string }; body?: { path: string; text: string; etag: string } },
    ) {
      if (route === 'GET /v1/onboarding') {
        if (w.listFails) throw new Error('This machine did not answer.');
        return {
          steps: [],
          harnesses: [
            { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '1.0.0' } },
            { key: 'codex', label: 'Codex', install: { found: true, version: '1.0.0' } },
          ],
          complete: false,
          setUp: false,
        };
      }
      if (route === 'GET /v1/config/file') {
        const path = request?.query?.path ?? '';
        const file = w.files[path] ?? { text: '', etag: 'e-none' };
        return { ...file, absolutePath: `/fy/config/${path}` };
      }
      if (route === 'PUT /v1/config/file') {
        const body = request?.body as { path: string; text: string; etag: string };
        w.puts.push(body);
        if (typeof w.put === 'object')
          throw Object.assign(new Error(w.put.message), { status: w.put.status, code: 'forbidden' });
        if (w.put === 'applied') w.files[body.path] = { text: body.text, etag: `${body.etag}+` };
        else w.files[body.path] = { ...(w.files[body.path] ?? { text: '', etag: '' }), state: 'pending' };
        return { outcome: w.put };
      }
      throw new Error(`no route ${route}`);
    },
    subscribe: () => () => undefined,
  }) as unknown as PluginClient;

const held: { save: (() => Promise<void>) | null } = { save: null };
const calls: string[] = [];
const stepOf = (picked = 'claude-code,codex'): StepHost =>
  ({
    segment: { agentsOn: picked },
    remember: () => undefined,
    ready: () => calls.push('ready'),
    notNeeded: () => calls.push('notNeeded'),
    commit: (save: (() => Promise<void>) | null) => {
      held.save = save;
    },
    act: () => undefined,
  }) as unknown as StepHost;

const open = async (w: World, picked?: string): Promise<void> => {
  held.save = null;
  calls.length = 0;
  const Panel = createPermissionsPanel(clientOf(w));
  view = await mount(<Panel step={stepOf(picked)} {...({} as object)} />);
  await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
};
const radio = (mode: string): HTMLInputElement =>
  must(view?.container.querySelector<HTMLInputElement>(`input[value="${mode}"]`), mode);
const press = async (): Promise<unknown> => {
  let out: unknown = 'went';
  await interact(async () => {
    try {
      await held.save?.();
    } catch (cause) {
      out = cause;
    }
  });
  return out;
};

describe('what the panel puts on the wire', () => {
  it('PUTs the whole text with ONLY permissionMode changed, against the etag it read, for each tool', async () => {
    const w = world();
    await open(w);
    await interact(async () => radio('auto').click());
    expect(await press()).toBe('went');
    expect(w.puts).toEqual([
      { path: 'harness-claude-code.yaml', text: 'binary: claude\npermissionMode: auto\n', etag: 'e-claude' },
      { path: 'harness-codex.yaml', text: 'permissionMode: auto\n', etag: 'e-codex' },
    ]);
  });

  it('a reply of pending is a HELD save: the waiting file is read as waiting, never as in effect', async () => {
    const w = world({ put: 'pending' });
    await open(w);
    await interact(async () => radio('auto').click());
    const out = await press();
    expect(out).toBeInstanceOf(HeldSave);
    expect((out as Error).message).toContain('Claude Code waits for your OK. Codex waits for your OK.');
    // The same pick that already waits is not sent again; Next goes on later.
    expect(await press()).toBeInstanceOf(GoOnLater);
    expect(w.puts.length).toBe(2);
  });

  it('a file whose state is invalid is never read as in effect (the closing page agrees)', async () => {
    const w = world({
      files: {
        'harness-claude-code.yaml': { text: 'permissionMode: auto\nbogus: 1\n', etag: 'e1', state: 'invalid' },
        'harness-codex.yaml': { text: '', etag: 'e2' },
      },
    });
    await open(w, 'claude-code');
    expect(view?.container.querySelector('[data-permissions-tool="claude-code"]')?.textContent).toBe(
      'Could not read what applies for Claude Code.',
    );
    expect(await readStandingNow(clientOf(w))).toContain('Could not read what applies for Claude Code.');
    expect(w.puts).toEqual([]);
  });

  it('a 403 is a refusal: said once, and the next Next goes on later (nobody is stuck)', async () => {
    const w = world({ put: { status: 403, message: 'this device may not change harness-claude-code.yaml' } });
    await open(w, 'claude-code');
    await interact(async () => radio('auto').click());
    const out = await press();
    expect(out).toBeInstanceOf(HeldSave);
    expect((out as Error).message).toContain(
      'Claude Code was not changed: this device may not change harness-claude-code.yaml.',
    );
    expect(await press()).toBeInstanceOf(GoOnLater);
  });

  it('a list that cannot be read is NOT "no tools": the page says so and offers Try again, and is not passed over', async () => {
    const w = world({ listFails: true });
    await open(w, undefined);
    expect(calls).not.toContain('notNeeded');
    expect(view?.container.querySelector('[data-permissions-list-failed]')).not.toBeNull();
    w.listFails = false;
    await interact(async () =>
      must(view?.container.querySelector<HTMLButtonElement>('[data-permissions-retry="list"]'), 'Try again').click(),
    );
    await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
    expect(view?.container.querySelector('[data-permissions-list-failed]')).toBeNull();
  });

  it('the closing row reads every tool now: without asking, limits, waits, could not read', async () => {
    const w = world({
      files: {
        'harness-claude-code.yaml': { text: 'permissionMode: auto\n', etag: 'a' },
        'harness-codex.yaml': { text: '', etag: 'b', state: 'pending' },
      },
    });
    expect(await readStandingNow(clientOf(w))).toBe('Claude Code stays within limits. Codex waits for your OK.');
    expect(await readStandingNow(clientOf(world({ listFails: true })))).toBe(
      'Could not read what applies on this machine.',
    );
  });
});
