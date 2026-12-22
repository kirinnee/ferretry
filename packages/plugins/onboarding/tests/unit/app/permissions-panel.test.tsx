/**
 * THE PERMISSIONS PANEL OVER A FAKE DAEMON CLIENT (the lost proof of the deleted browser test): what goes on the wire. The PUT carries
 * ONLY `permissionMode` against the etag the page just read; a reply of `pending` is a held save; a file whose state is `invalid` or
 * `pending` is never read as in effect; a refusal (403) is a no, not a retry; a list that cannot be read is NOT "no tools".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { STEP_UP_REFUSAL_CODE } from '@ferretry/app/ui';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createPermissionsPanel, readStandingWithin } from '../../../app/features/permissions/permissions-panel.tsx';
import { DecideLaterContext, HoldClock } from '../../../app/features/setup-flow/decide-later.tsx';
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
  /** The harnesses carry no install fact yet (the daemon keeps the facts in memory only). */
  noInstall?: boolean;
  /** The machine lists no harness at all (a known, empty list). */
  noTools?: boolean;
  /** Config reads wait for this before they answer (a slow or silent daemon). */
  gate?: Promise<void>;
  /** The code of the refusal a put throws (default forbidden). */
  putCode?: string;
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
          harnesses: w.noTools
            ? []
            : [
                {
                  key: 'claude-code',
                  label: 'Claude Code',
                  ...(w.noInstall ? {} : { install: { found: true, version: '1.0.0' } }),
                },
                {
                  key: 'codex',
                  label: 'Codex',
                  ...(w.noInstall ? {} : { install: { found: true, version: '1.0.0' } }),
                },
              ],
          complete: false,
          setUp: false,
        };
      }
      if (route === 'GET /v1/config/file') {
        if (w.gate !== undefined) await w.gate;
        const path = request?.query?.path ?? '';
        const file = w.files[path] ?? { text: '', etag: 'e-none' };
        return { ...file, absolutePath: `/fy/config/${path}` };
      }
      if (route === 'PUT /v1/config/file') {
        const body = request?.body as { path: string; text: string; etag: string };
        w.puts.push(body);
        if (typeof w.put === 'object')
          throw Object.assign(new Error(w.put.message), { status: w.put.status, code: w.putCode ?? 'forbidden' });
        if (w.put === 'applied') w.files[body.path] = { text: body.text, etag: `${body.etag}+` };
        else
          w.files[body.path] = {
            ...(w.files[body.path] ?? { text: '', etag: '' }),
            etag: `${body.etag}+`,
            state: 'pending',
          };
        return { outcome: w.put, etag: `${body.etag}+` };
      }
      throw new Error(`no route ${route}`);
    },
    subscribe: () => () => undefined,
  }) as unknown as PluginClient;

const held: { save: (() => Promise<void>) | null } = { save: null };
const calls: string[] = [];
/** What the page told the footer, in order: `null` is the ordinary Next, an object is a page's own (maybe off) button. */
const acts: ({ label: string; disabled?: boolean } | null)[] = [];
const nextIsOff = (): boolean => acts.at(-1)?.disabled === true;
const stepOf = (picked: string | null = 'claude-code,codex'): StepHost =>
  ({
    segment: picked === null ? {} : { agentsOn: picked },
    remember: () => undefined,
    ready: () => calls.push('ready'),
    notNeeded: () => calls.push('notNeeded'),
    skip: (why: string) => calls.push(`skip:${why}`),
    commit: (save: (() => Promise<void>) | null) => {
      held.save = save;
    },
    act: (spec: { label: string; disabled?: boolean } | null) => {
      acts.push(spec);
    },
  }) as unknown as StepHost;

const open = async (w: World, picked?: string | null, recheckMs?: number): Promise<void> => {
  held.save = null;
  calls.length = 0;
  acts.length = 0;
  const Panel = createPermissionsPanel(clientOf(w), recheckMs === undefined ? {} : { recheckMs });
  view = await mount(
    <DecideLaterContext.Provider
      value={{ later: () => calls.push('later'), passOver: () => calls.push('passOver'), hold: new HoldClock() }}
    >
      <Panel step={stepOf(picked)} {...({} as object)} />
    </DecideLaterContext.Provider>,
  );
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
    expect((out as Error).message).toContain(
      'The change for Claude Code and Codex waits for your OK. Until then both keep acting without asking.',
    );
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
    expect((await readStandingWithin(clientOf(w), 1000)).words).toContain(
      'Could not read what applies for Claude Code.',
    );
    expect(w.puts).toEqual([]);
  });

  it('a 403 is a refusal: said once, and the next Next goes on later (nobody is stuck)', async () => {
    const w = world({ put: { status: 403, message: 'The daemon answered 403.' } });
    await open(w, 'claude-code');
    await interact(async () => radio('auto').click());
    const out = await press();
    expect(out).toBeInstanceOf(HeldSave);
    expect((out as Error).message).toContain(
      'Claude Code was not changed: this device may not change how your AI tools are set up.',
    );
    expect(await press()).toBeInstanceOf(GoOnLater);
  });

  it("a 404 is a refusal in plain words: the machine refused it, with the number, not the shell's bare sentence", async () => {
    const w = world({ put: { status: 404, message: 'The daemon answered 404.' } });
    await open(w, 'claude-code');
    await interact(async () => radio('auto').click());
    const out = await press();
    expect(out).toBeInstanceOf(HeldSave);
    expect((out as Error).message).toContain('Claude Code was not changed: The machine refused it (404).');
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

  it('the closing row reads every tool now: limits, waits (and what applies meanwhile), could not read; a tick only when all are in effect', async () => {
    const w = world({
      files: {
        'harness-claude-code.yaml': { text: 'permissionMode: auto\n', etag: 'a' },
        'harness-codex.yaml': { text: '', etag: 'b', state: 'pending' },
      },
    });
    expect(await readStandingWithin(clientOf(w), 1000)).toEqual({
      words:
        'Claude Code stays within limits. The change for Codex waits for your OK. Until then the old setting applies.',
      inEffect: false,
    });
    const fine = world({
      files: {
        'harness-claude-code.yaml': { text: '', etag: 'a' },
        'harness-codex.yaml': { text: 'permissionMode: auto\n', etag: 'b' },
      },
    });
    expect(await readStandingWithin(clientOf(fine), 1000)).toEqual({
      words: 'Claude Code acts without asking. Codex stays within limits.',
      inEffect: true,
    });
    expect(await readStandingWithin(clientOf(world({ listFails: true })), 1000)).toEqual({
      words: 'Could not read what applies.',
      inEffect: false,
    });
  });

  it('a daemon that never answers is said after the wait, not waited for for ever', async () => {
    const w = world({ gate: new Promise<void>(() => undefined) });
    expect(await readStandingWithin(clientOf(w), 30)).toEqual({
      words: 'Could not read what applies.',
      inEffect: false,
    });
  });

  it('RULE 1: a covered tool with no install fact and nothing picked is NOT "no tools": Next stays off, nothing is asked or passed over, and the list is read again until the facts are there', async () => {
    const w = world({ noInstall: true });
    await open(w, null, 20);
    expect(calls).not.toContain('notNeeded');
    expect(view?.container.querySelector('[data-permissions-defaults]')).toBeNull();
    expect(nextIsOff()).toBe(true);
    // Several asks go by with no facts (the timer is armed again after each read), and only then do the facts arrive.
    await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
    await interact(() => new Promise(resolve => setTimeout(resolve, 40)));
    expect(view?.container.querySelector('[data-permissions-defaults]')).toBeNull();
    w.noInstall = false;
    await interact(() => new Promise(resolve => setTimeout(resolve, 45)));
    expect(view?.container.querySelector('[data-permissions-defaults]')).not.toBeNull();
    expect(calls).not.toContain('notNeeded');
  });

  it('RULE 1: while Try again reads the list, Next stays OFF (it did turn on with no question on screen)', async () => {
    const w = world({ listFails: true });
    await open(w, undefined);
    expect(nextIsOff()).toBe(true);
    let release: () => void = () => undefined;
    w.gate = new Promise<void>(resolve => (release = resolve));
    w.listFails = false;
    await interact(async () =>
      must(view?.container.querySelector<HTMLButtonElement>('[data-permissions-retry="list"]'), 'Try again').click(),
    );
    expect(nextIsOff()).toBe(true);
    release();
    await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
    expect(view?.container.querySelector('[data-permissions-defaults]')).not.toBeNull();
  });

  it('a cancelled passkey says so (not "this device may not"), and pressing Next again asks again instead of going on', async () => {
    const w = world({ put: { status: 403, message: 'The daemon answered 403.' }, putCode: STEP_UP_REFUSAL_CODE });
    await open(w, 'claude-code');
    await interact(async () => radio('auto').click());
    const first = await press();
    expect((first as Error).message).toContain('Claude Code was not changed: you did not confirm with your passkey.');
    expect((first as Error).message).not.toContain('may not');
    w.put = 'applied';
    expect(await press()).toBe('went');
  });

  it('a known list with no tool that has a mode, after a failed read, says so and skips nothing itself (the frame offers Go on)', async () => {
    const w = world({ listFails: true });
    await open(w, null);
    expect(view?.container.querySelector('[data-permissions-list-failed]')).not.toBeNull();
    w.listFails = false;
    w.noTools = true;
    await interact(async () =>
      must(view?.container.querySelector<HTMLButtonElement>('[data-permissions-retry="list"]'), 'Try again').click(),
    );
    await interact(() => new Promise(resolve => setTimeout(resolve, 30)));
    expect(calls).not.toContain('skip:not-needed');
    expect(calls).not.toContain('notNeeded');
    expect(view?.container.querySelector('[data-permissions-nothing]')).not.toBeNull();
    expect(view?.container.querySelector('[data-permissions-list-failed]')).toBeNull();
    // The person passes it over (the frame's own pass over, never a skip of the page's).
    await interact(async () =>
      must(view?.container.querySelector<HTMLButtonElement>('[data-permissions-pass-over]'), 'Go on').click(),
    );
    expect(calls).toContain('passOver');
  });

  it('a known empty list on a first visit passes the page over with notNeeded (the cover is not up yet)', async () => {
    const w = world({ noTools: true });
    await open(w, null);
    expect(calls).toContain('notNeeded');
    expect(calls).not.toContain('skip:not-needed');
  });
});
