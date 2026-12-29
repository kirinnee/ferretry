import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { publishHeldFiles, requestOpens, UnsavedChangesGuard, useAskBeforeLeaving } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { AgentsTab } from '../../../../../../app/features/fleet/machine/agents-tab.tsx';
import type { MachineView } from '../../../../../../contract/index.ts';
import { interact, type Mounted, mount as mountView, must } from '../../../../support/dom.ts';
import {
  type Call,
  CHANGE_ID,
  machine,
  machineWith,
  READS,
  type Route,
  scripted,
  stagedFrom,
} from '../account-support.ts';

const PROPOSE = 'POST /v1/runtimes/proposals';
const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;
const COMMITTED = {
  outcome: 'applied',
  apply: {
    outcome: 'committed',
    result: { accountCount: 4, operationCount: 3, manifestPath: '/m.json', prunedWrappers: [], sharedHistory: [] },
  },
};
const FILE = 'GET /v1/config/file';
const WRITE = 'PUT /v1/config/file';
const LIMITS = 'limits.yaml';
const SAVE = 'PATCH /v1/ferrets/agent-control';
/** The daemon's answer to one switch saved: what is in effect afterwards, and what still waits. */
const saved = (over: Record<string, unknown> = {}, control: Record<string, boolean> = {}) => ({
  outcome: 'applied',
  etag: 'e-limits.yaml',
  agentControl: {
    terminals: true,
    browsers: true,
    files: true,
    ferretrySettings: false,
    pageScripts: false,
    ...control,
  },
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});
const AGENDA = 'agenda.yaml';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const click = async (container: ParentNode, selector: string): Promise<void> => {
  const element = must(container.querySelector<HTMLElement>(selector), selector);
  await interact(() => element.click());
  await settle();
};

interface Options {
  readonly machine?: MachineView | null;
  readonly routes?: Record<string, Route>;
  readonly calls?: Call[];
  readonly refreshes?: string[];
  /** Draw it inside the shell's unsaved-changes guard, with a Back button that leaves through it. */
  readonly guarded?: { readonly left: string[] };
  /**
   * A tab that follows the machine as the shell does: a "limits.yaml changed" frame can be sent, and Refresh re-reads
   * `machine` from `now()`.
   */
  readonly live?: {
    readonly frames: ((frame: { plugin: string; path: string; state: string }) => void)[];
    readonly now: () => MachineView;
  };
}

/** The shell's Back: it leaves through the guard. */
function Back({ onLeave }: { readonly onLeave: () => void }) {
  const leave = useAskBeforeLeaving();
  return (
    <button type="button" data-test-back="" onClick={() => leave(onLeave)}>
      Back
    </button>
  );
}

const open = async (options: Options = {}) => {
  const shown = options.machine === undefined ? machine() : options.machine;
  const client = scripted(
    {
      ...READS(),
      ...(shown === null ? {} : { 'GET /v1/runtimes/machine': shown }),
      // limits.yaml answers with the etag the daemon's save answers carry (the page keeps its notes while the file reads so).
      [FILE]: (call: Call) =>
        call.query?.path === LIMITS
          ? { path: LIMITS, exists: false, text: '', etag: 'e-limits.yaml' }
          : { path: 'conversation.yaml', exists: false, text: '', etag: 'etag-1' },
      [WRITE]: { path: 'conversation.yaml', etag: 'etag-2', outcome: 'applied' },
      [SAVE]: saved(),
      [PROPOSE]: stagedFrom,
      [APPLY]: COMMITTED,
      ...options.routes,
    },
    options.calls,
  );
  const { live } = options;
  const liveClient =
    live === undefined
      ? client
      : {
          ...client,
          subscribe: (_event: unknown, handler: (frame: { plugin: string; path: string; state: string }) => void) => {
            live.frames.push(handler);
            return () => undefined;
          },
        };
  noteClientDaemon(liveClient, 'agents-machine');
  function Shell() {
    const [now, setNow] = useState(shown);
    return (
      <AgentsTab
        client={liveClient as typeof client}
        machineName="studio-mac"
        machine={now}
        online
        checking={false}
        onRetry={() => options.refreshes?.push('retry')}
        onRefresh={() => {
          options.refreshes?.push('refresh');
          if (live !== undefined) setNow(live.now());
        }}
      />
    );
  }
  const tab = <Shell />;
  const { guarded } = options;
  const view = await mountView(
    guarded === undefined ? (
      tab
    ) : (
      <UnsavedChangesGuard>
        {tab}
        <Back onLeave={() => guarded.left.push('left')} />
      </UnsavedChangesGuard>
    ),
  );
  mounted.push(view);
  await settle();
  return view;
};

const UNCHANGED = {
  kind: 'machine.settings',
  defaultRuntime: 'claude-default',
  browserPorts: 'random',
  browserFirewallFailure: 'warn',
  autoResume: true,
};

/** `GET /v1/config/file` answered per file: the text it is given, else an empty file. */
const harnessFiles =
  (texts: Record<string, string>) =>
  (call: Call): unknown => {
    const path = call.query?.path ?? '';
    return { path, exists: path in texts, text: texts[path] ?? '', etag: `e-${path}` };
  };

const fileWrites = (calls: readonly Call[]): unknown[] =>
  calls
    .filter(call => call.route === WRITE && String((call.body as { path: string }).path).startsWith('harness-'))
    .map(call => call.body);

const agendaWrites = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === WRITE && (call.body as { path: string }).path === AGENDA).map(call => call.body);

const limitsWrites = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === WRITE && (call.body as { path: string }).path === LIMITS).map(call => call.body);

const saves = (calls: readonly Call[]): unknown[] => calls.filter(call => call.route === SAVE).map(call => call.body);

const changes = (calls: readonly Call[]): unknown[] =>
  calls.filter(call => call.route === PROPOSE).map(call => (call.body as { change: unknown }).change);

const section = (container: ParentNode, name: string): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[data-setup-section="${name}"]`), name);

const flip = async (container: ParentNode, row: string): Promise<void> =>
  click(container, `[data-setting-row="${row}"] [role="switch"]`);

describe('the Agents tab', () => {
  it('draws the agent settings in v4’s order, in v4’s words', async () => {
    const view = await open();

    const order = [...view.container.querySelectorAll('[data-setup-section]')].map(el =>
      el.getAttribute('data-setup-section'),
    );
    expect(order).toEqual([
      'agent-permissions',
      'ferretry-permissions',
      'agent-control',
      'auto-resume',
      'agenda-mode',
      'conversations',
    ]);
    expect(
      [...section(view.container, 'agent-permissions').querySelectorAll('[role="radiogroup"] label')].map(
        el => el.textContent,
      ),
    ).toEqual([
      'Ask me before risky actionsFerrets stop and ask first',
      'Let ferrets act without askingNo prompts; can change any file and run any command',
    ]);
    expect(
      [...section(view.container, 'agent-control').querySelectorAll('[data-setting-row]')].map(el =>
        el.getAttribute('data-setting-row'),
      ),
    ).toEqual(['Terminals', 'Browsers', 'Files', 'Ferretry settings', 'Page scripts']);
    expect(section(view.container, 'auto-resume').textContent).toContain('Resume ferrets after a restart');
    expect(section(view.container, 'agenda-mode').textContent).toContain('Agenda mode for new ferrets');
    expect(section(view.container, 'conversations').textContent).toContain('Keep in sync');
  });

  it('says it is waiting while the machine has not answered', async () => {
    const view = await open({ machine: null });
    expect(must(view.container.querySelector('[data-agents-waiting]'), 'waiting').textContent).toBe(
      'studio-mac’s agent settings show once it answers.',
    );
    expect(view.container.querySelector('[data-setup-section]')).toBeNull();
  });

  it('shows what the harness files say, and Skip when they say nothing', async () => {
    const skip = await open();
    expect(
      must(skip.container.querySelector<HTMLInputElement>('[role="radiogroup"] input[value="skip"]'), 'skip').checked,
    ).toBe(true);
    const ask = await open({ routes: { [FILE]: harnessFiles({ 'harness-codex.yaml': 'permissionMode: auto\n' }) } });
    const radios = ask.container.querySelectorAll<HTMLInputElement>('[role="radiogroup"] input[value="auto"]');
    expect(radios[radios.length - 1]?.checked).toBe(true);
  });

  it('choosing "Ask me" writes ONLY permissionMode in both harness files, never the machine settings', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      machine: machine({ runningSessions: 2 }),
      routes: {
        [FILE]: harnessFiles({ 'harness-claude-code.yaml': '# mine\nbinary: claude\n', 'harness-codex.yaml': '' }),
      },
    });
    await click(view.container, '[role="radiogroup"] input[value="auto"]');
    expect(fileWrites(calls)).toEqual([
      {
        path: 'harness-claude-code.yaml',
        text: '# mine\nbinary: claude\npermissionMode: auto\n',
        etag: 'e-harness-claude-code.yaml',
      },
      { path: 'harness-codex.yaml', text: 'permissionMode: auto\n', etag: 'e-harness-codex.yaml' },
    ]);
    expect(changes(calls)).toEqual([]);
    expect(must(view.container.querySelector('[data-agent-permissions-running]'), 'running').textContent).toContain(
      '2 running sessions keep the old mode (Act without asking) until restarted.',
    );
  });

  it('choosing "Let ferrets act" writes Skip over an explicit Auto and leaves a file that already says Skip alone', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      routes: {
        [FILE]: harnessFiles({
          'harness-claude-code.yaml': 'permissionMode: auto\n',
          'harness-codex.yaml': 'permissionMode: skip\n',
        }),
      },
    });
    await click(view.container, '[role="radiogroup"] input[value="skip"]');
    expect(fileWrites(calls)).toEqual([
      { path: 'harness-claude-code.yaml', text: 'permissionMode: skip\n', etag: 'e-harness-claude-code.yaml' },
    ]);
  });

  it('offers no choice while neither harness file can be read', async () => {
    const view = await open({
      routes: {
        [FILE]: harnessFiles({
          'harness-claude-code.yaml': 'permissionMode: yolo\n',
          'harness-codex.yaml': 'permissionMode: yolo\n',
        }),
      },
    });
    const radios = section(view.container, 'agent-permissions').querySelectorAll<HTMLInputElement>(
      '[role="radiogroup"] input',
    );
    expect(radios.length).toBeGreaterThan(0);
    expect([...radios].some(radio => radio.checked)).toBe(false);
    expect([...radios].every(radio => radio.disabled)).toBe(true);
  });

  it('a change the daemon holds is no failure and gets no words of its own, and nothing is written to a file it cannot edit', async () => {
    const held = await open({
      routes: { [WRITE]: { path: 'harness-claude-code.yaml', etag: 'e', outcome: 'pending' } },
    });
    await click(held.container, '[role="radiogroup"] input[value="auto"]');
    expect(held.container.querySelector('[data-agent-permissions-note]')).toBeNull();
    const calls: Call[] = [];
    const broken = await open({
      calls,
      routes: { [FILE]: harnessFiles({ 'harness-claude-code.yaml': 'permissionMode: yolo\n' }) },
    });
    await click(broken.container, '[role="radiogroup"] input[value="auto"]');
    expect(fileWrites(calls)).toEqual([]);
  });

  it('turning a control on sends ONLY that switch to the route, never a text or a machine.settings change; the i button opens the full explanation', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      routes: {
        [FILE]: harnessFiles({ [LIMITS]: '# mine\nenabled: true\n' }),
        [SAVE]: saved({}, { pageScripts: true }),
      },
    });

    await click(view.container, '[data-setting-row="Page scripts"] [data-setting-info]');
    expect(must(view.container.querySelector('[data-setting-explanation]'), 'explanation').textContent).toContain(
      'your sign-ins to every site',
    );
    await flip(view.container, 'Page scripts');
    expect(must(view.container.querySelector('[data-change-submit]'), 'save').textContent).toBe(
      'Save what agents may control',
    );
    await click(view.container, '[data-change-submit]');

    // ONE switch, no text: the page never writes limits.yaml itself.
    expect(saves(calls)).toEqual([{ pageScripts: true }]);
    expect(limitsWrites(calls)).toEqual([]);
    expect(changes(calls)).toEqual([]);
    expect(view.container.querySelector('[data-change-submit]')).toBeNull();
    expect(view.container.querySelector('[data-change-refusal]')).toBeNull();
  });

  it('starts from the switches IN EFFECT (the machine’s answer), never from the text on disk', async () => {
    const view = await open({
      machine: machine({
        agentControl: { terminals: false, browsers: true, files: true, ferretrySettings: false, pageScripts: true },
      }),
      // The disk says the opposite of every switch: it is a waiting edit, not what is in effect.
      routes: { [FILE]: harnessFiles({ [LIMITS]: 'agentControl:\n  terminals: true\n  pageScripts: false\n' }) },
    });
    const on = (row: string): string | null =>
      must(view.container.querySelector<HTMLElement>(`[data-setting-row="${row}"] [role="switch"]`), row).getAttribute(
        'aria-checked',
      );
    expect(['Terminals', 'Browsers', 'Files', 'Ferretry settings', 'Page scripts'].map(on)).toEqual([
      'false',
      'true',
      'true',
      'false',
      'true',
    ]);
  });

  it('a tightening applies at once: one switch sent, nothing written by the page', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      machine: machine({
        agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: true },
      }),
    });
    await flip(view.container, 'Page scripts');
    await click(view.container, '[data-change-submit]');
    expect(saves(calls)).toEqual([{ pageScripts: false }]);
    expect(limitsWrites(calls)).toEqual([]);
    expect(view.container.querySelector('[data-agent-control-note]')).toBeNull();
  });

  it('THE ATTACK: a ferret’s waiting switch is shown as waiting, and turning ANOTHER switch off sends only that switch', async () => {
    const calls: Call[] = [];
    const waitingSentence = 'agents may now control Ferretry settings';
    const view = await open({
      calls,
      // In effect: Ferretry settings off. On disk (pending): on, written by a ferret.
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: 'pending',
        }),
        [SAVE]: saved({ waiting: [waitingSentence] }, { browsers: false }),
      },
    });
    // The waiting value stands BESIDE the switch in effect, on its own row.
    expect(must(view.container.querySelector('[data-setting-row="Ferretry settings"]'), 'row').textContent).toContain(
      'Waiting for you: on',
    );
    expect(must(view.container.querySelector('[data-setting-row="Browsers"]'), 'row').textContent).not.toContain(
      'Waiting for you',
    );
    const row = (name: string) =>
      must(view.container.querySelector<HTMLElement>(`[data-setting-row="${name}"] [role="switch"]`), name);
    expect(row('Ferretry settings').getAttribute('aria-checked')).toBe('false');
    await flip(view.container, 'Browsers');
    await click(view.container, '[data-change-submit]');
    // Only the browsers switch: the waiting Ferretry settings is neither sent nor put into effect.
    expect(saves(calls)).toEqual([{ browsers: false }]);
    expect(limitsWrites(calls)).toEqual([]);
    const note = must(view.container.querySelector('[data-agent-control-note]'), 'note').textContent ?? '';
    expect(note).toContain('Saved, and in effect.');
    expect(note).toContain(waitingSentence);
    expect(note).not.toContain('Settings › Files');
    expect(row('Browsers').getAttribute('aria-checked')).toBe('false');
    expect(row('Ferretry settings').getAttribute('aria-checked')).toBe('false');
  });

  it('B) a switch with a waiting value keeps its OWN hint and shows the waiting value beside it, never instead of it', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: 'pending',
        }),
      },
    });
    const row = must(view.container.querySelector('[data-setting-row="Ferretry settings"]'), 'row').textContent ?? '';
    expect(row).toContain('Lets agents use config tools');
    expect(row).toContain('Waiting for you: on');
  });

  it('4) a file with a PROBLEM elsewhere (files: true still readable on disk) says nothing waits: no mark, no Keep it off', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\nnope: 1\n' })(call) as object),
          state: 'invalid',
        }),
      },
    });
    const row = must(view.container.querySelector('[data-setting-row="Ferretry settings"]'), 'row').textContent ?? '';
    expect(row).not.toContain('Waiting for you');
    expect(view.container.querySelector('[data-agent-control-keep-off]')).toBeNull();
    expect(view.container.querySelector('[data-agent-control-waiting-value]')).toBeNull();
  });

  it('3) the waiting mark is its own line in the warning ink, apart from the row’s hint', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: 'pending',
        }),
      },
    });
    const mark = must(view.container.querySelector<HTMLElement>('[data-agent-control-waiting-value]'), 'mark');
    expect(mark.textContent).toBe('Waiting for you: on');
    expect(mark.className).toContain('block');
    expect(mark.className).toContain('text-warn');
  });

  it('1) after "Keep it off" the daemon holds nothing for the switch: the row has no waiting mark and no button any more', async () => {
    let kept = false;
    const view = await open({
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: kept ? '' : 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: kept ? 'ok' : 'pending',
        }),
        [SAVE]: () => {
          kept = true;
          return saved({ replaced: ['agents may now control Ferretry settings'] });
        },
      },
    });
    await click(view.container, '[data-agent-control-keep-off="ferretrySettings"]');
    expect(view.container.querySelector('[data-agent-control-keep-off]')).toBeNull();
    expect(view.container.querySelector('[data-agent-control-waiting-value]')).toBeNull();
    expect(must(view.container.querySelector('[data-agent-control-replaced]'), 'replaced').textContent).toContain(
      'never took effect',
    );
  });

  describe('B1) an open tab follows the file when it moves elsewhere', () => {
    const PENDING = (text: string) => (call: Call) => ({
      ...(harnessFiles({ [LIMITS]: text })(call) as object),
      state: 'pending',
    });
    const frame = { plugin: 'ferrets', path: LIMITS, state: 'valid' };
    const send = async (frames: ((f: typeof frame) => void)[]) => {
      await interact(() => {
        for (const handler of frames) handler(frame);
      });
      await settle();
    };
    const switchOf = (container: ParentNode, name: string) =>
      must(container.querySelector<HTMLElement>(`[data-setting-row="${name}"] [role="switch"]`), name).getAttribute(
        'aria-checked',
      );

    it('a) a ferret’s ON that waited is confirmed elsewhere: the switch is ON, no mark, no Keep it off', async () => {
      let confirmed = false;
      const frames: ((f: typeof frame) => void)[] = [];
      const view = await open({
        live: {
          frames,
          now: () =>
            machine({
              agentControl: {
                terminals: true,
                browsers: true,
                files: true,
                ferretrySettings: true,
                pageScripts: false,
              },
            }),
        },
        routes: {
          [FILE]: (call: Call) =>
            confirmed
              ? {
                  ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
                  state: 'ok',
                }
              : PENDING('agentControl:\n  ferretrySettings: true\n')(call),
        },
      });
      expect(switchOf(view.container, 'Ferretry settings')).toBe('false');
      expect(view.container.querySelector('[data-agent-control-keep-off]')).not.toBeNull();
      confirmed = true;
      await send(frames);
      expect(switchOf(view.container, 'Ferretry settings')).toBe('true');
      expect(view.container.querySelector('[data-agent-control-waiting-value]')).toBeNull();
      expect(view.container.querySelector('[data-agent-control-keep-off]')).toBeNull();
    });

    it('b) browsers turned OFF elsewhere: the page says OFF, and no "Waiting for you: off"', async () => {
      let off = false;
      const frames: ((f: typeof frame) => void)[] = [];
      const view = await open({
        live: {
          frames,
          now: () =>
            machine({
              agentControl: {
                terminals: true,
                browsers: false,
                files: true,
                ferretrySettings: false,
                pageScripts: false,
              },
            }),
        },
        routes: {
          [FILE]: (call: Call) => ({
            ...(harnessFiles({ [LIMITS]: off ? 'agentControl:\n  browsers: false\n' : '' })(call) as object),
            state: 'ok',
          }),
        },
      });
      expect(switchOf(view.container, 'Browsers')).toBe('true');
      off = true;
      await send(frames);
      expect(switchOf(view.container, 'Browsers')).toBe('false');
      expect(view.container.querySelector('[data-agent-control-waiting-value]')).toBeNull();
    });

    it('c) the person’s own raise was HELD, then confirmed elsewhere: it is ON and the "A change is waiting" note is gone', async () => {
      let confirmed = false;
      const frames: ((f: typeof frame) => void)[] = [];
      const view = await open({
        live: {
          frames,
          now: () =>
            machine({
              agentControl: {
                terminals: true,
                browsers: true,
                files: true,
                ferretrySettings: false,
                pageScripts: true,
              },
            }),
        },
        routes: {
          [SAVE]: saved({ outcome: 'pending', waiting: ['agents may now run page scripts'] }),
          [FILE]: (call: Call) =>
            confirmed
              ? { ...(harnessFiles({ [LIMITS]: 'agentControl:\n  pageScripts: true\n' })(call) as object), state: 'ok' }
              : PENDING('agentControl:\n  pageScripts: true\n')(call),
        },
      });
      await flip(view.container, 'Page scripts');
      await click(view.container, '[data-change-submit]');
      expect(view.container.querySelector('[data-agent-control-note]')).not.toBeNull();
      confirmed = true;
      await send(frames);
      expect(view.container.querySelector('[data-agent-control-note]')).toBeNull();
      expect(switchOf(view.container, 'Page scripts')).toBe('true');
    });

    it('d) the file has a PROBLEM on first load: no waiting mark, and the problem line is shown', async () => {
      const view = await open({
        routes: {
          [FILE]: (call: Call) => ({
            ...(harnessFiles({ [LIMITS]: 'fleet:\n  tasksMax: lots\nagentControl:\n  ferretrySettings: true\n' })(
              call,
            ) as object),
            state: 'invalid',
          }),
        },
      });
      expect(view.container.querySelector('[data-agent-control-waiting-value]')).toBeNull();
      expect(must(view.container.querySelector('[data-agent-control-problem]'), 'problem').textContent).toContain(
        'has a problem',
      );
    });

    it('an edit in progress stays the person’s when the file moves', async () => {
      const frames: ((f: typeof frame) => void)[] = [];
      const view = await open({
        live: {
          frames,
          now: () =>
            machine({
              agentControl: {
                terminals: true,
                browsers: true,
                files: true,
                ferretrySettings: true,
                pageScripts: false,
              },
            }),
        },
        routes: { [FILE]: (call: Call) => ({ ...(harnessFiles({ [LIMITS]: '' })(call) as object), state: 'ok' }) },
      });
      await flip(view.container, 'Terminals');
      await send(frames);
      expect(switchOf(view.container, 'Terminals')).toBe('false');
      expect(switchOf(view.container, 'Ferretry settings')).toBe('true');
    });
  });

  it('B2) a FAILED "Keep it off" is seen: its switch is off in the draft and in effect, and the line still stays until a save starts or that switch is flipped', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: 'pending',
        }),
        [SAVE]: new Error('This machine did not answer.'),
      },
    });
    await click(view.container, '[data-agent-control-keep-off="ferretrySettings"]');
    expect(must(view.container.querySelector('[data-agent-control-not-saved]'), 'not saved').textContent).toBe(
      'Ferretry settings was not saved: This machine did not answer.',
    );
    // The waiting ON is still there, and the button to try again.
    expect(view.container.querySelector('[data-agent-control-waiting-value]')).not.toBeNull();
    expect(view.container.querySelector('[data-agent-control-keep-off="ferretrySettings"]')).not.toBeNull();
    // Flipping that switch is the person's next word: the line goes.
    await flip(view.container, 'Ferretry settings');
    expect(view.container.querySelector('[data-agent-control-not-saved]')).toBeNull();
  });

  it('"Keep it off" keeps the other switches the person flipped but has not saved yet', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: 'pending',
        }),
        [SAVE]: saved({ replaced: ['agents may now control Ferretry settings'] }),
      },
    });
    await flip(view.container, 'Browsers');
    await click(view.container, '[data-agent-control-keep-off="ferretrySettings"]');
    expect(
      must(
        view.container.querySelector<HTMLElement>('[data-setting-row="Browsers"] [role="switch"]'),
        'browsers',
      ).getAttribute('aria-checked'),
    ).toBe('false');
    expect(view.container.querySelector('[data-change-submit]')).not.toBeNull();
  });

  it('C) the SECOND call fails: the page shows what really is in effect, says which switch was not saved, and keeps that one to save again', async () => {
    let turn = 0;
    const view = await open({
      routes: {
        [SAVE]: () => {
          turn += 1;
          if (turn === 2) throw new Error('limits.yaml changed since it was read; read it again and redo the change');
          return saved({}, { terminals: false });
        },
      },
    });
    await flip(view.container, 'Terminals');
    await flip(view.container, 'Page scripts');
    await click(view.container, '[data-change-submit]');
    const row = (name: string) =>
      must(view.container.querySelector<HTMLElement>(`[data-setting-row="${name}"] [role="switch"]`), name);
    expect(row('Terminals').getAttribute('aria-checked')).toBe('false');
    expect(row('Page scripts').getAttribute('aria-checked')).toBe('true');
    expect(must(view.container.querySelector('[data-agent-control-not-saved]'), 'not saved').textContent).toBe(
      'Page scripts was not saved: limits.yaml changed since it was read; read it again and redo the change',
    );
    // What is in effect now is Terminals off (from the first answer); Page scripts is still the person's unsaved word.
    expect(view.container.querySelector('[data-change-submit]')).not.toBeNull();
  });

  it('9) "X was not saved" goes on Undo, and once every switch it names is back to what is in effect', async () => {
    const view = await open({ routes: { [SAVE]: new Error('This machine did not answer.') } });
    await flip(view.container, 'Terminals');
    await click(view.container, '[data-change-submit]');
    expect(view.container.querySelector('[data-agent-control-not-saved]')).not.toBeNull();
    await click(view.container, '[data-agent-control-undo]');
    expect(view.container.querySelector('[data-agent-control-not-saved]')).toBeNull();
    // The same, by flipping the one switch back: nothing of it is left to save.
    await flip(view.container, 'Terminals');
    await click(view.container, '[data-change-submit]');
    expect(view.container.querySelector('[data-agent-control-not-saved]')).not.toBeNull();
    await flip(view.container, 'Terminals');
    expect(view.container.querySelector('[data-agent-control-not-saved]')).toBeNull();
  });

  it('C) a network error on the only call: nothing was saved, the switch keeps the person’s word, and the page says so', async () => {
    const view = await open({ routes: { [SAVE]: new Error('This machine did not answer.') } });
    await flip(view.container, 'Terminals');
    await click(view.container, '[data-change-submit]');
    expect(must(view.container.querySelector('[data-agent-control-not-saved]'), 'not saved').textContent).toBe(
      'Terminals was not saved: This machine did not answer.',
    );
  });

  it('D) "Keep it off" beside a waiting ON sends that one switch as OFF and says what it replaced; a switch that is on has no such button', async () => {
    const calls: Call[] = [];
    let kept = false;
    const view = await open({
      calls,
      routes: {
        // The daemon's file follows the save: nothing waits afterwards (the note says what was taken out).
        [FILE]: (call: Call) => ({
          ...(harnessFiles({ [LIMITS]: kept ? '' : 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
          state: kept ? 'ok' : 'pending',
        }),
        [SAVE]: () => {
          kept = true;
          return saved({ replaced: ['agents may now control Ferretry settings'] });
        },
      },
    });
    expect(view.container.querySelectorAll('[data-agent-control-keep-off]')).toHaveLength(1);
    await click(view.container, '[data-agent-control-keep-off="ferretrySettings"]');
    expect(saves(calls)).toEqual([{ ferretrySettings: false }]);
    expect(must(view.container.querySelector('[data-agent-control-replaced]'), 'replaced').textContent).toContain(
      'Taken out of what was waiting, it never took effect: “agents may now control Ferretry settings”.',
    );
  });

  it('two switches changed are two calls, the one turned OFF first, and a replaced waiting change is said', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      routes: {
        [SAVE]: saved(
          { replaced: ['agents may now control Ferretry settings'] },
          { terminals: false, pageScripts: true },
        ),
      },
    });
    await flip(view.container, 'Page scripts');
    await flip(view.container, 'Terminals');
    await click(view.container, '[data-change-submit]');
    expect(saves(calls)).toEqual([{ terminals: false }, { pageScripts: true }]);
    expect(must(view.container.querySelector('[data-agent-control-replaced]'), 'replaced').textContent).toContain(
      'Taken out of what was waiting, it never took effect: “agents may now control Ferretry settings”.',
    );
  });

  it('each file of the page that waits is one line with one Decide in its own section, and nothing sends to a settings page', async () => {
    const view = await open();
    const files = [
      ['harness-claude-code.yaml', 'A1', 'agent-permissions'],
      ['harness-codex.yaml', 'A2', 'agent-permissions'],
      [LIMITS, 'A3', 'agent-control'],
      [AGENDA, 'A4', 'agenda-mode'],
      ['conversation.yaml', 'A5', 'conversations'],
      ['harness-ferretry.yaml', 'A6', 'ferretry-permissions'],
    ] as const;
    expect(view.container.querySelector('[data-held-decide]')).toBeNull();
    for (const [file, ask, group] of files) {
      await interact(() => publishHeldFiles('agents-machine', new Map([[file, ask]])));
      expect(view.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
      expect(view.container.textContent).not.toMatch(/confirm|in Settings › Files/iu);
      await click(section(view.container, group), '[data-held-decide-button]');
      expect(requestOpens.take('agents-machine')).toBe(ask);
    }
    await interact(() => publishHeldFiles('agents-machine', undefined));
  });

  it('reads its file again once what waited is answered, also when no word of a changed file came', async () => {
    const calls: Call[] = [];
    await open({ calls });
    const readsOf = (file: string): number =>
      calls.filter(call => call.route === FILE && JSON.stringify(call).includes(file)).length;
    for (const file of ['harness-claude-code.yaml', LIMITS, AGENDA, 'conversation.yaml', 'harness-ferretry.yaml']) {
      await interact(() => publishHeldFiles('agents-machine', new Map([[file, 'A1']])));
      const before = readsOf(file);
      await interact(() => publishHeldFiles('agents-machine', new Map()));
      await settle();
      expect(readsOf(file)).toBeGreaterThan(before);
    }
    await interact(() => publishHeldFiles('agents-machine', undefined));
  });

  it('says so when the daemon holds the widening for the owner, and shows a refusal as it is', async () => {
    // A held save leaves the file WAITING, with the etag the answer carried.
    const waitingFile = (call: Call) => ({
      ...(harnessFiles({ [LIMITS]: 'agentControl:\n  ferretrySettings: true\n' })(call) as object),
      etag: 'e-limits.yaml',
      state: 'pending',
    });
    const held = await open({ routes: { [FILE]: waitingFile, [SAVE]: saved({ outcome: 'pending' }) } });
    await flip(held.container, 'Ferretry settings');
    await click(held.container, '[data-change-submit]');
    expect(held.container.querySelector('[data-agent-control-note]')).toBeNull();
    expect(held.container.querySelector('[data-agent-control-not-saved]')).toBeNull();
    // The daemon says WHAT waits: so does the page, and the switch stays off in effect.
    const named = await open({
      routes: {
        [FILE]: waitingFile,
        [SAVE]: saved({ outcome: 'pending', waiting: ['agents may now control page scripts'] }),
      },
    });
    await flip(named.container, 'Page scripts');
    await click(named.container, '[data-change-submit]');
    expect(must(named.container.querySelector('[data-agent-control-note]'), 'note').textContent).toContain(
      'A change is waiting for your OK: “agents may now control page scripts”.',
    );

    const refused = await open({ routes: { [SAVE]: new Error('Not allowed.') } });
    await flip(refused.container, 'Page scripts');
    await click(refused.container, '[data-change-submit]');
    expect(must(refused.container.querySelector('[data-agent-control-not-saved]'), 'not saved').textContent).toBe(
      'Page scripts was not saved: Not allowed.',
    );
  });

  it('shows what is in effect even while limits.yaml on disk cannot be read, and writes nothing itself', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      routes: { [FILE]: harnessFiles({ [LIMITS]: 'agentControl:\n  terminals: maybe\n' }) },
    });
    const switches = view.container.querySelectorAll<HTMLElement>('[data-setting-row="Terminals"] [role="switch"]');
    expect(switches[switches.length - 1]?.getAttribute('aria-checked')).toBe('true');
    expect(limitsWrites(calls)).toEqual([]);
    expect(saves(calls)).toEqual([]);
  });

  it('auto-resume saves, and shows the last pass with what it could not resume', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      machine: machine({
        lastAutoResume: {
          at: '2026-10-13T07:00:00.000Z',
          resumed: 3,
          skipped: [{ sessionId: 'sess-9', reason: 'its folder is gone' }],
        },
      } as unknown as Partial<MachineView>),
    });

    expect(must(view.container.querySelector('[data-auto-resume-summary]'), 'summary').textContent).toContain(
      'Resumed 3 ferrets after restart',
    );
    expect(must(view.container.querySelector('[data-auto-resume-skipped]'), 'skipped').textContent).toBe(
      'Couldn’t auto-resume sess-9: its folder is gone',
    );
    await flip(view.container, 'Resume ferrets after a restart');
    await click(view.container, '[data-change-submit]');
    expect(changes(calls)).toEqual([{ ...UNCHANGED, autoResume: false }]);
    // limits.yaml owns agentControl: a save of another setting must never carry it (the daemon refused the whole change).
    expect(changes(calls)[0]).not.toHaveProperty('agentControl');
  });

  it('E65b names a ferret auto-resume could not resume by its callsign, else by a short id, never the whole session id', async () => {
    const view = await open({
      machine: machine({
        lastAutoResume: {
          at: '2026-10-13T07:00:00.000Z',
          resumed: 1,
          skipped: [
            { sessionId: 'mwgba16i-32ad7af6', reason: 'its folder is gone' },
            { sessionId: 'mwzzzzzz-11112222', reason: 'its login is signed out' },
          ],
        },
      } as unknown as Partial<MachineView>),
      routes: {
        'GET /v1/ferrets': [{ id: 'mwgba16i-32ad7af6', name: 'ms-98', harness: 'claude-code', state: 'idle' }],
      },
    });
    const lines = [...view.container.querySelectorAll('[data-auto-resume-skipped]')].map(line => line.textContent);
    expect(lines).toEqual([
      'Couldn’t auto-resume Ms-98: its folder is gone',
      'Couldn’t auto-resume mwzzzzzz: its login is signed out',
    ]);
  });

  it('agenda mode reads agenda.yaml: on when the file says nothing, off when it says so', async () => {
    const agendaSwitch = (view: Mounted): string | null =>
      must(
        view.container.querySelector<HTMLElement>('[data-setting-row="Agenda mode for new ferrets"] [role="switch"]'),
        'agenda mode',
      ).getAttribute('aria-checked');
    expect(agendaSwitch(await open())).toBe('true');
    const off = await open({ routes: { [FILE]: harnessFiles({ [AGENDA]: 'agendaMode: false\n' }) } });
    expect(agendaSwitch(off)).toBe('false');
  });

  it('agenda mode saves ONLY agendaMode in agenda.yaml, never a machine.settings change', async () => {
    const calls: Call[] = [];
    const view = await open({ calls, routes: { [FILE]: harnessFiles({ [AGENDA]: '# mine\nagendaNudge: false\n' }) } });
    await flip(view.container, 'Agenda mode for new ferrets');
    expect(must(view.container.querySelector('[data-change-submit]'), 'save').textContent).toBe('Save agenda mode');
    await click(view.container, '[data-change-submit]');
    expect(agendaWrites(calls)).toEqual([
      { path: AGENDA, text: '# mine\nagendaNudge: false\nagendaMode: false\n', etag: `e-${AGENDA}` },
    ]);
    expect(changes(calls)).toEqual([]);
    expect(view.container.querySelector('[data-change-submit]')).toBeNull();
    expect(view.container.querySelector('[data-change-refusal]')).toBeNull();
  });

  it('agenda mode back on says so in the file, and a broken agenda.yaml offers no save', async () => {
    const calls: Call[] = [];
    const view = await open({ calls, routes: { [FILE]: harnessFiles({ [AGENDA]: '# mine\nagendaMode: false\n' }) } });
    await flip(view.container, 'Agenda mode for new ferrets');
    await click(view.container, '[data-change-submit]');
    expect(agendaWrites(calls)).toEqual([{ path: AGENDA, text: '# mine\nagendaMode: true\n', etag: `e-${AGENDA}` }]);

    const broken: Call[] = [];
    const bad = await open({ calls: broken, routes: { [FILE]: harnessFiles({ [AGENDA]: 'agendaMode: maybe\n' }) } });
    const switches = bad.container.querySelectorAll<HTMLElement>(
      '[data-setting-row="Agenda mode for new ferrets"] [role="switch"]',
    );
    expect(switches[switches.length - 1]?.hasAttribute('disabled')).toBe(true);
    expect(agendaWrites(broken)).toEqual([]);
  });

  it('a caller who may not change settings is told so and cannot save (loosening stays the owner’s)', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      machine: machineWith({ mayApply: false, applyRefusal: 'not-granted' }),
    });
    await flip(view.container, 'Agenda mode for new ferrets');
    expect(view.container.querySelector('[data-change-grant-refused]')).not.toBeNull();
    expect(must(view.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'save').disabled).toBe(true);
    expect(agendaWrites(calls)).toEqual([]);
  });

  it('a caller the daemon refuses is told so as it is, and nothing else is changed', async () => {
    const refused = await open({ routes: { [WRITE]: new Error('Not allowed.') } });
    await flip(refused.container, 'Agenda mode for new ferrets');
    await click(refused.container, '[data-change-submit]');
    const alerts = refused.container.querySelectorAll('[data-change-refusal]');
    expect(alerts[alerts.length - 1]?.textContent).toContain('Not allowed.');
  });

  it('a refusal from the daemon shows where the change is made, and nothing refreshes', async () => {
    const refreshes: string[] = [];
    const view = await open({ refreshes, routes: { [PROPOSE]: new Error('The machine said no.') } });
    await flip(view.container, 'Resume ferrets after a restart');
    await click(view.container, '[data-change-submit]');
    expect(must(view.container.querySelector('[data-change-refusal]'), 'alert').textContent).toContain('said no');
    expect(refreshes).toEqual([]);
  });
});

describe('Conversations › Keep in sync', () => {
  const writes = (calls: readonly Call[]) => calls.filter(call => call.route === WRITE).map(call => call.body);

  it('reads conversation.yaml: on when the file says nothing', async () => {
    const view = await open();
    const toggle = must(
      view.container.querySelector<HTMLElement>('[data-setting-row="Keep in sync"] [role="switch"]'),
      'toggle',
    );
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('shows off when the file says keepInSync: false, and turning it on rewrites only that key', async () => {
    const calls: Call[] = [];
    const view = await open({
      calls,
      routes: { [FILE]: { path: 'conversation.yaml', exists: true, text: '# mine\nkeepInSync: false\n', etag: 'e-7' } },
    });
    const toggle = (): HTMLElement =>
      must(view.container.querySelector<HTMLElement>('[data-setting-row="Keep in sync"] [role="switch"]'), 'toggle');
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    await interact(() => toggle().click());
    await settle();

    expect(writes(calls)).toEqual([{ path: 'conversation.yaml', text: '# mine\nkeepInSync: true\n', etag: 'e-7' }]);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });

  it('turning it off writes keepInSync: false against the etag it read', async () => {
    const calls: Call[] = [];
    const view = await open({ calls });
    await flip(view.container, 'Keep in sync');
    const [body] = writes(calls) as { path: string; text: string; etag: string }[];
    expect(body?.path).toBe('conversation.yaml');
    expect(body?.etag).toBe('etag-1');
    expect(body?.text).toContain('keepInSync: false');
  });

  it('an edit the daemon holds is no failure; one it refuses says why', async () => {
    const held = await open({ routes: { [WRITE]: { path: 'conversation.yaml', etag: 'e', outcome: 'pending' } } });
    await flip(held.container, 'Keep in sync');
    expect(held.container.querySelector('[data-keep-in-sync-note]')).toBeNull();
    const refused = await open({ routes: { [WRITE]: new Error('Not allowed.') } });
    await flip(refused.container, 'Keep in sync');
    const note = refused.container.querySelectorAll('[data-keep-in-sync-note]');
    expect(note[note.length - 1]?.textContent).toContain('Not allowed.');
  });
});

/** What a reload does: the browser asks only when the event is cancelled. */
const reloadAsks = (): boolean => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const dialogButton = (name: string): HTMLElement =>
  must(
    [...document.body.querySelectorAll<HTMLElement>('button')].find(button => button.textContent === name),
    name,
  );

describe('Agents › unsaved switches are never lost silently', () => {
  // The three switches that wait for a Save: what agents may control, auto-resume, agenda mode.
  const WAITING = [
    { row: 'Page scripts', save: 'Save what agents may control', undo: '[data-agent-control-undo]' },
    { row: 'Resume ferrets after a restart', save: 'Save auto-resume', undo: '[data-auto-resume-undo]' },
    { row: 'Agenda mode for new ferrets', save: 'Save agenda mode', undo: '[data-agenda-mode-undo]' },
  ] as const;

  for (const { row, save, undo } of WAITING) {
    it(`${row}: an edit shows "Unsaved changes", leaving asks, a reload asks; Save or Undo clears all three`, async () => {
      const left: string[] = [];
      const view = await open({ guarded: { left } });
      expect(view.container.querySelector('[data-unsaved-hint]'), 'nothing edited, no hint').toBeNull();
      expect(reloadAsks(), 'nothing edited, no reload prompt').toBe(false);

      await flip(view.container, row);
      const hint = must(view.container.querySelector('[data-unsaved-hint]'), 'the hint');
      expect(hint.textContent).toBe('Unsaved changes');
      expect(must(view.container.querySelector('[data-change-submit]'), 'save').textContent).toBe(save);
      expect(reloadAsks(), 'an edit asks before a reload').toBe(true);

      await click(view.container, '[data-test-back]');
      expect(document.body.textContent).toContain('Leave without saving?');
      await interact(() => dialogButton('Stay').click());
      expect(left, 'Stay keeps the edit and the page').toEqual([]);
      expect(view.container.querySelector('[data-unsaved-hint]')).not.toBeNull();
      await click(view.container, '[data-test-back]');
      await interact(() => dialogButton('Leave').click());
      expect(left, 'Leave goes').toEqual(['left']);

      // Reverting the edit clears it.
      await click(view.container, undo);
      expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
      expect(reloadAsks()).toBe(false);
      await click(view.container, '[data-test-back]');
      expect(left, 'a clean page leaves with no question').toEqual(['left', 'left']);
    });

    it(`${row}: after Save there is no hint and no prompt`, async () => {
      const left: string[] = [];
      const refreshes: string[] = [];
      const view = await open({ guarded: { left }, refreshes });
      await flip(view.container, row);
      expect(view.container.querySelector('[data-unsaved-hint]')).not.toBeNull();
      await click(view.container, '[data-change-submit]');
      // Auto-resume is a machine setting: the page re-reads the machine after a save, and this scripted machine does not change.
      if (row === 'Resume ferrets after a restart') {
        expect(refreshes, 'the save asked the page to re-read the machine').toEqual(['refresh']);
        return;
      }
      expect(view.container.querySelector('[data-unsaved-hint]')).toBeNull();
      expect(reloadAsks()).toBe(false);
      await click(view.container, '[data-test-back]');
      expect(left).toEqual(['left']);
    });
  }
});

describe('how the questions of Ferretry Free and Ferretry Strict are met', () => {
  const YAML = 'harness-ferretry.yaml';
  const chosen = (container: ParentNode): (string | undefined)[] =>
    ['Free', 'Strict'].map(
      name =>
        must(container.querySelector(`[data-setting-row="Ferretry ${name}"]`), name).querySelector<HTMLInputElement>(
          'input:checked',
        )?.value,
    );
  const pick = async (container: ParentNode, name: string, way: string): Promise<void> =>
    await click(container, `[data-setting-row="Ferretry ${name}"] input[value="${way}"]`);
  const note = (container: ParentNode): string =>
    must(container.querySelector('[data-ferretry-ask-note]'), 'note').textContent ?? '';

  it('starts with Never ask for Free and Auto for Strict, and says when a choice counts', async () => {
    const view = await open();
    expect(chosen(view.container)).toEqual(['allow-once', 'auto']);
    expect(
      [...section(view.container, 'ferretry-permissions').querySelectorAll('[role="radiogroup"] label')].map(
        el => el.textContent,
      ),
    ).toEqual(['Ask every time', 'Auto', 'Never ask', 'Ask every time', 'Auto', 'Never ask']);
    expect(note(view.container)).toBe('Applies at the next question.');
  });

  it('writes the word for the one that was picked and leaves the other as it was', async () => {
    const calls: Call[] = [];
    const view = await open({ calls, routes: { [FILE]: harnessFiles({ [YAML]: '# mine\npermissions: ask\n' }) } });
    expect(chosen(view.container)).toEqual(['ask', 'ask']);
    await pick(view.container, 'Strict', 'auto');
    expect(fileWrites(calls)).toEqual([
      { path: YAML, text: '# mine\npermissions:\n  free: ask\n  strict: auto\n', etag: `e-${YAML}` },
    ]);
    expect(chosen(view.container)).toEqual(['ask', 'auto']);
  });

  it('a change the daemon holds gets no words of its own (the one line with Decide says it), and a file with a problem is said', async () => {
    const held = await open({ routes: { [WRITE]: { path: YAML, etag: 'e', outcome: 'pending' } } });
    await pick(held.container, 'Strict', 'allow-once');
    expect(note(held.container)).toBe('Applies at the next question.');
    const calls: Call[] = [];
    const broken = await open({ calls, routes: { [FILE]: harnessFiles({ [YAML]: 'permissions: yolo\n' }) } });
    expect(note(broken.container)).toBe('harness-ferretry.yaml has a problem; fix it in the Files panel first.');
    expect(broken.container.querySelector('[data-setting-row="Ferretry Free"]')).toBeNull();
    expect(fileWrites(calls)).toEqual([]);
  });

  it('says why a save failed and keeps what was chosen', async () => {
    const view = await open({
      routes: {
        [WRITE]: () => {
          throw new Error('That file moved since.');
        },
      },
    });
    await pick(view.container, 'Free', 'auto');
    expect(note(view.container)).toBe('That file moved since.');
    expect(chosen(view.container)).toEqual(['allow-once', 'auto']);
  });

  it('is not there either while the file could not be read', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => {
          if (call.query?.path !== YAML) return harnessFiles({})(call);
          throw Object.assign(new Error('The computer is not reachable.'), { status: 503, code: 'unavailable' });
        },
      },
    });
    expect(view.container.querySelector('[data-setup-section="ferretry-permissions"]')).toBeNull();
    expect(view.container.querySelector('[data-setup-section="agent-permissions"]')).not.toBeNull();
  });

  it('is not there where the Ferretry agents are switched off', async () => {
    const view = await open({
      routes: {
        [FILE]: (call: Call) => {
          if (call.query?.path !== YAML) return harnessFiles({})(call);
          throw Object.assign(new Error('no such file'), { status: 400, code: 'bad_request' });
        },
      },
    });
    expect(view.container.querySelector('[data-setup-section="ferretry-permissions"]')).toBeNull();
    expect(view.container.querySelector('[data-setup-section="agent-permissions"]')).not.toBeNull();
  });
});
