import { describe, expect, it } from 'bun:test';
import { interact, must, mount, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { useState } from 'react';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { CREATE_STEPS, createProgress } from '../../../app/features/create-project/create-project-model.ts';
import { DefaultsStep } from '../../../app/features/create-project/defaults-step.tsx';
import { DoneStep } from '../../../app/features/create-project/done-step.tsx';
import type { GitAccountsState } from '../../../app/features/create-project/use-git-accounts.ts';
import { ANSWERED, type Call, clickEvent, emit, refusal, scripted } from './support/client.ts';
import { ADOPT, LIST, listAnswer, row } from './support/worktree-fixtures.ts';

const PROJECT = { ...ANSWERED, git: { commonDirectory: '/home/k/scratch/.git' } } as typeof ANSWERED;
const FILE = 'GET /v1/config/file';
const PUT = 'PUT /v1/config/file';
const RUNTIMES = 'GET /v1/runtimes';
const MACHINE = 'GET /v1/runtimes/machine';
const WORKTREES = 'GET /v1/worktrees';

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

/** The settings file in memory behind `GET`/`PUT /v1/config/file`; a harness file answers its own text. */
const files = (settings: { text: string; exists: boolean }, calls: Call[]) => {
  const state = { ...settings };
  return {
    state,
    routes: {
      [FILE]: (call: Call) =>
        (call.query?.path ?? '').startsWith('projects/')
          ? { path: call.query?.path, exists: state.exists, text: state.text, etag: 'e1' }
          : { path: call.query?.path, exists: false, text: '', etag: 'absent' },
      [PUT]: (call: Call) => {
        state.text = (call.body as { text: string }).text;
        state.exists = true;
        return { path: (call.body as { path: string }).path, etag: 'e2', outcome: 'applied' };
      },
      [RUNTIMES]: catalog,
      [MACHINE]: { defaultRuntime: 'claude-opus' },
      [WORKTREES]: { worktrees: [], managedRoot: '/home/k/.ferretry-worktrees' },
      [LIST]: listAnswer('/home/k/scratch/.git', [row('/home/k/scratch', 'main', { main: true, tracked: 'none' })]),
    },
    calls,
  };
};

const progress = createProgress('defaults', CREATE_STEPS);
const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const button = (container: HTMLElement, text: string): Element =>
  must(
    [...container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === text),
    text,
  );

/** The step with the page's own state around it (runtime, the one saved, how many adopted). */
function Harness({
  client,
  start,
  next,
  adopted,
  names,
}: {
  client: ReturnType<typeof scripted>;
  start: string;
  next: () => void;
  adopted?: (count: number) => void;
  /** Each name the picked choice was shown by. */
  names?: string[];
}) {
  const [runtime, setRuntime] = useState(start);
  const [saved, setSaved] = useState('');
  return (
    <RouterProvider>
      <DefaultsStep
        client={client}
        project={PROJECT}
        daemon="workstation"
        progress={progress}
        runtime={runtime}
        onRuntimeChange={setRuntime}
        onRuntimeName={name => names?.push(name)}
        saved={saved}
        onLoaded={setSaved}
        onAdopted={adopted ?? (() => {})}
        onNext={next}
      />
    </RouterProvider>
  );
}

/** Opens the runtime dropdown and presses the row with these words. */
const pickRuntime = async (container: HTMLElement, words: string): Promise<void> => {
  await press(must(container.querySelector('[data-defaults-runtime] button'), 'the runtime dropdown'));
  await press(
    must(
      [...document.querySelectorAll('[role="option"]')].find(node => (node.textContent ?? '').includes(words)),
      `the "${words}" row`,
    ),
  );
};

const ready = (container: HTMLElement) =>
  settleUntil(
    () =>
      container.querySelector('[data-defaults-runtime] button') !== null &&
      container.querySelector('[data-defaults-root]') !== null,
    'the defaults read',
    interact,
  );

describe('Defaults step', () => {
  it('tells the page the name the picked choice is shown by', async () => {
    const calls: Call[] = [];
    const client = scripted(files({ text: '', exists: false }, calls).routes, calls);
    const names: string[] = [];
    const mounted = await mount(<Harness client={client} start="" next={() => {}} names={names} />);
    await ready(mounted.container);
    await pickRuntime(mounted.container, 'codex-default');
    const shown = mounted.container.querySelector('[data-defaults-runtime] button')?.textContent ?? '';
    expect(names.at(-1), 'a name was told').not.toBe('');
    expect(shown).toContain(names.at(-1) ?? '');
    await mounted.unmount();
  });

  it('reads the runtimes, the machine’s permission line and where worktrees go', async () => {
    const calls: Call[] = [];
    const client = scripted(files({ text: '', exists: false }, calls).routes, calls);
    const mounted = await mount(<Harness client={client} start="" next={() => {}} />);
    await ready(mounted.container);
    expect(mounted.container.querySelector('[data-defaults-root]')?.textContent).toContain(
      '/home/k/.ferretry-worktrees/22222222-2222-4222-8222-222222222222/',
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-defaults-permission]') !== null,
      'the permission line',
      interact,
    );
    expect(mounted.container.querySelector('[data-defaults-permission]')?.textContent).toContain(
      'Ferrets act without asking (this machine’s choice).',
    );
    expect(mounted.container.querySelector('[data-defaults-permission] a')?.getAttribute('href')).toBe(
      '/d/workstation/settings/runtimes/agents',
    );
    await mounted.unmount();
  });

  it('writes nothing on Next when the runtime is the one the project already has', async () => {
    const calls: Call[] = [];
    let moved = 0;
    const client = scripted(files({ text: '', exists: false }, calls).routes, calls);
    const mounted = await mount(
      <Harness
        client={client}
        start=""
        next={() => {
          moved += 1;
        }}
      />,
    );
    await ready(mounted.container);
    await press(button(mounted.container, 'Next'));
    expect(moved).toBe(1);
    expect(calls.filter(call => call.route === PUT)).toHaveLength(0);
    await mounted.unmount();
  });

  it('saves a changed runtime once, then moves on', async () => {
    const calls: Call[] = [];
    const file = files({ text: '', exists: false }, calls);
    let moved = 0;
    const client = scripted(file.routes, calls);
    const mounted = await mount(
      <Harness
        client={client}
        start=""
        next={() => {
          moved += 1;
        }}
      />,
    );
    await ready(mounted.container);
    await pickRuntime(mounted.container, 'codex-default');
    await press(button(mounted.container, 'Next'));
    await settleUntil(() => moved === 1, 'the step moving on', interact);
    expect(calls.filter(call => call.route === PUT)).toHaveLength(1);
    expect(file.state.text).toBe('defaults:\n  runtime: "codex-default"\n');
    await mounted.unmount();
  });

  it('keeps the page and says why when the save is refused', async () => {
    const calls: Call[] = [];
    const file = files({ text: '', exists: false }, calls);
    const client = scripted({ ...file.routes, [PUT]: refusal(403, 'This device may not change settings.') }, calls);
    let moved = 0;
    const mounted = await mount(
      <Harness
        client={client}
        start=""
        next={() => {
          moved += 1;
        }}
      />,
    );
    await ready(mounted.container);
    await pickRuntime(mounted.container, 'codex-default');
    await press(button(mounted.container, 'Next'));
    await settleUntil(
      () => mounted.container.querySelector('[data-defaults-save-error]') !== null,
      'the refusal',
      interact,
    );
    expect(mounted.container.querySelector('[data-defaults-save-error]')?.textContent).toBe(
      'This device may not change settings.',
    );
    expect(moved).toBe(0);
    await mounted.unmount();
  });

  it('still lets the person on when the runtimes cannot be read', async () => {
    const calls: Call[] = [];
    const file = files({ text: '', exists: false }, calls);
    const client = scripted({ ...file.routes, [RUNTIMES]: refusal(500, 'The runtimes list is unavailable.') }, calls);
    let moved = 0;
    const mounted = await mount(
      <Harness
        client={client}
        start=""
        next={() => {
          moved += 1;
        }}
      />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-defaults-runtime-error]') !== null,
      'the runtimes failure',
      interact,
    );
    expect(mounted.container.querySelector('[data-defaults-runtime-error]')?.textContent).toContain(
      'The runtimes list is unavailable.',
    );
    await press(button(mounted.container, 'Next'));
    expect(moved).toBe(1);
    await mounted.unmount();
  });

  it('adopts the checkouts Ferretry does not track, each row with its own state and reason', async () => {
    const calls: Call[] = [];
    const file = files({ text: '', exists: false }, calls);
    const client = scripted(
      {
        ...file.routes,
        [LIST]: listAnswer('/home/k/scratch/.git', [
          row('/home/k/scratch', 'main', { main: true, tracked: 'none' }),
          row('/home/old/a', 'fix/a', { tracked: 'none' }),
          row('/home/old/b', 'fix/b', { tracked: 'none', live: { detached: true } }),
        ]),
        [ADOPT]: (call: Call) => {
          if ((call.body as { path: string }).path === '/home/old/a') return {};
          throw refusal(409, 'refused');
        },
      },
      calls,
    );
    const counted: number[] = [];
    const mounted = await mount(
      <Harness client={client} start="" next={() => {}} adopted={count => counted.push(count)} />,
    );
    await settleUntil(
      () => mounted.container.querySelector('[data-defaults-adopt]') !== null,
      'the adopt offer',
      interact,
    );
    expect(mounted.container.querySelector('[data-defaults-adopt]')?.textContent).toBe('Adopt 1 worktree');
    expect(mounted.container.querySelectorAll('[data-stray]').length).toBe(2);
    expect(mounted.container.textContent).toContain('detached HEAD');
    await press(must(mounted.container.querySelector('[data-defaults-adopt]'), 'adopt'));
    await settleUntil(
      () => mounted.container.querySelector('[data-stray="done"]') !== null,
      'the adopted row',
      interact,
    );
    expect(calls.filter(call => call.route === ADOPT).map(call => call.body)).toEqual([{ path: '/home/old/a' }]);
    expect(counted).toEqual([1]);
    expect(mounted.container.querySelector('[data-defaults-adopt]')).toBeNull();
    await mounted.unmount();
  });
});

describe('Defaults step: an event during the first read of the runtimes', () => {
  const newer = RuntimeCatalogSchema.parse({
    format: 'present',
    runtimes: [runtime('claude-opus'), runtime('codex-default'), runtime('claude-work')],
  });
  /** The runtimes route: the FIRST read is held; every later one answers `later` (a catalog, or an Error). */
  const held = (later: () => unknown) => {
    let release: () => void = () => undefined;
    const open = new Promise<void>(resolve => (release = resolve));
    let asked = 0;
    return {
      route: async () => {
        asked += 1;
        if (asked === 1) {
          await open;
          return catalog;
        }
        return later();
      },
      asked: () => asked,
      release: () =>
        interact(async () => {
          release();
          await new Promise(resolve => setTimeout(resolve, 10));
        }),
    };
  };
  const dropdown = (container: HTMLElement): Element | null =>
    container.querySelector('[data-defaults-runtime] button');
  const offers = async (container: HTMLElement): Promise<string> => {
    await press(must(dropdown(container), 'the runtime dropdown'));
    const words = [...document.querySelectorAll('[role="option"]')].map(node => node.textContent ?? '').join('|');
    await press(must(dropdown(container), 'the runtime dropdown'));
    return words;
  };

  it('the event answers FIRST: the loading line ends with its list, and the older first answer never lands over it (red before: loading forever)', async () => {
    const calls: Call[] = [];
    const base = files({ text: '', exists: false }, calls);
    const run = held(() => newer);
    const client = scripted({ ...base.routes, [RUNTIMES]: run.route }, calls);
    const mounted = await mount(<Harness client={client} start="" next={() => {}} />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    await interact(async () => emit(client, { runtimes: ['claude-work'], profiles: [], modelSets: [] }));
    await settleUntil(() => dropdown(mounted.container) !== null, 'the list from the event read', interact);
    // The newer list has three choices (the machine default, then the three runtimes' own names).
    expect((await offers(mounted.container)).split('|')).toHaveLength(4);
    await run.release();
    expect(
      (await offers(mounted.container)).split('|'),
      'the older first answer did not land over the newer list',
    ).toHaveLength(4);
    await mounted.unmount();
  });

  it('the event read FAILS while the first is on its way: the first answer is drawn when it lands (red before: loading forever)', async () => {
    const calls: Call[] = [];
    const base = files({ text: '', exists: false }, calls);
    const run = held(() => refusal(502, 'relay dropped'));
    const client = scripted({ ...base.routes, [RUNTIMES]: run.route }, calls);
    const mounted = await mount(<Harness client={client} start="" next={() => {}} />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    await interact(async () => emit(client, { runtimes: ['claude-work'], profiles: [], modelSets: [] }));
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    expect(dropdown(mounted.container), 'still reading: the failed event read says nothing').toBeNull();
    expect(mounted.container.querySelector('[data-defaults-runtime-error]')).toBeNull();
    await run.release();
    await settleUntil(() => dropdown(mounted.container) !== null, 'the first answer', interact);
    expect(await offers(mounted.container)).toContain('codex-default');
    await mounted.unmount();
  });
});

describe('Done step', () => {
  const accounts = { accounts: [], error: null, stepUp: false, confirm: () => {} } as unknown as GitAccountsState;
  const props = { project: PROJECT, accounts, progress: createProgress('done', CREATE_STEPS), onClose: () => {} };

  it('starts a ferret here with the folder and the runtime filled, and counts what was adopted', async () => {
    const went: string[] = [];
    const mounted = await mount(
      <DoneStep
        {...props}
        daemon="workstation"
        runtime="claude-opus"
        adopted={3}
        projectHref={id => `/d/workstation/projects/${id}`}
        onNavigate={to => void went.push(to)}
      />,
    );
    expect(mounted.container.querySelector('[data-done-runtime]')?.textContent).toContain('claude-opus');
    expect(mounted.container.querySelector('[data-done-worktrees]')?.textContent).toContain('3 adopted');
    await press(button(mounted.container, 'Start a ferret here'));
    expect(went).toEqual(['/d/workstation/new?folder=%2Fhome%2Fk%2Fscratch&agent=claude-opus']);
    await press(button(mounted.container, 'Open the project'));
    expect(went[1]).toBe(`/d/workstation/projects/${PROJECT.id}`);
    await mounted.unmount();
  });

  it('says the picked choice by the name the Defaults step showed, and still sends the stored one', async () => {
    const went: string[] = [];
    const mounted = await mount(
      <DoneStep
        {...props}
        daemon="workstation"
        runtime="claude-zai-glm"
        runtimeName="GLM / Z.ai"
        onNavigate={to => void went.push(to)}
      />,
    );
    expect(mounted.container.querySelector('[data-done-runtime]')?.textContent).toContain('GLM / Z.ai');
    expect(mounted.container.querySelector('[data-done-runtime]')?.textContent).not.toContain('claude-zai-glm');
    await press(button(mounted.container, 'Start a ferret here'));
    expect(went).toEqual(['/d/workstation/new?folder=%2Fhome%2Fk%2Fscratch&agent=claude-zai-glm']);
    await mounted.unmount();
  });

  it('names the machine default and sends no runtime when none was chosen', async () => {
    const went: string[] = [];
    const mounted = await mount(<DoneStep {...props} daemon="workstation" onNavigate={to => void went.push(to)} />);
    expect(mounted.container.querySelector('[data-done-runtime]')?.textContent).toContain('Machine default');
    await press(button(mounted.container, 'Start a ferret here'));
    expect(went).toEqual(['/d/workstation/new?folder=%2Fhome%2Fk%2Fscratch']);
    await mounted.unmount();
  });
});
