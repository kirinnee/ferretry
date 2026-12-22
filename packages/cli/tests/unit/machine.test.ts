import { describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePlugin, route } from '@ferretry/kernel/manifest';
import {
  type AccountChange,
  type AccountChangeOutcome,
  type AccountChangeView,
  type CloneBundle,
  CloneBundleSchema,
  type CloneReview,
  type MachineView,
  MachineViewSchema,
  type SetupScan,
} from '@ferretry/plugin-runtimes/contract';
import should from 'should';
import { parseArgs } from '../../src/lib/argv.ts';
import { optionList, resolveTools } from '../../src/lib/machine/flags.ts';
import {
  agentControlEdit,
  renderMachine,
  setAgendaMode,
  setAgentControl,
  installTools,
  machineSettingsEdit,
  parseCloneBundle,
} from '../../src/lib/commands/machine.ts';
import { HttpTransport } from '../../src/adapters/daemon/http-transport.ts';
import { ClientMachineGateway, INSTALL_TIMEOUT_MS, MACHINE_ROUTES } from '../../src/lib/machine/gateway.ts';
import type { AgentControlSaved, WaitingChange } from '../../src/lib/machine/ports.ts';
import { runClone } from '../../src/lib/machine/clone-command.ts';
import { runChange } from '../../src/lib/machine/change.ts';
import type { IMachineGateway, MachineDeps } from '../../src/lib/machine/ports.ts';
import { registry as generated } from '../../src/generated/commands.ts';
import { runFy } from '../../src/lib/run.ts';
import { buildVerbTable, resolveVerb } from '../../src/lib/verbs.ts';
import { renderVerbHelp } from '../../src/lib/help.ts';
import { CapturedOutput } from './update/support.ts';
import { fakeWorld, inventoryOf, registryOf, skeletonEntry } from './fakes.ts';

const machineView = (over: Partial<MachineView> = {}): MachineView =>
  MachineViewSchema.parse({
    name: 'laptop',
    format: 'present',
    setUp: true,
    defaultRuntime: 'claude-default',
    agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false },
    browserPorts: 'random',
    browserFirewallFailure: 'warn',
    autoResume: true,
    lastAutoResume: { at: '2026-11-06T10:00:00.000Z', resumed: 2, skipped: [{ sessionId: 'ada', reason: 'no pane' }] },
    tools: [
      { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/bin/claude' },
      { harness: 'codex', label: 'Codex', installed: false },
    ],
    runtimeCount: 2,
    runningSessions: 1,
    authority: { mayApply: true, applyRefusal: 'granted' },
    ...over,
  });

const bundle = (): CloneBundle =>
  CloneBundleSchema.parse({
    format: 'ferretry-clone',
    version: 1,
    machine: 'desktop',
    daemon: 'daemon-1',
    exportedAt: '2026-11-06T10:00:00.000Z',
    credentials: [],
    components: { mcp: { notes: { command: 'notes-server' } } },
    profiles: {},
    runtimes: {},
    files: [],
    notCopied: [],
    keys: {},
  });

const changeView = (summary = 'Set auto-resume after restart off'): AccountChangeView =>
  ({
    id: 'fy_fprop_aaaaaaaaaaaaaaaaaaaaaa',
    summary,
    consequences: [],
    preview: { kind: 'executor', executor: 'clone', description: 'copies the setup' },
  }) as unknown as AccountChangeView;

interface Calls {
  readonly staged: AccountChange[];
  readonly applied: string[];
  readonly installs: string[][];
  readonly shown: { harness: string; command: string }[][];
  readonly reviews: unknown[];
  readonly forgotten: string[];
}

function fakeGateway(
  options: {
    view?: MachineView;
    scan?: Partial<SetupScan>;
    review?: CloneReview;
    outcome?: AccountChangeOutcome;
    installOutcomes?: unknown[];
    waiting?: WaitingChange;
  } = {},
) {
  const calls: Calls = { staged: [], applied: [], installs: [], shown: [], reviews: [], forgotten: [] };
  const gateway: IMachineGateway = {
    machine: async () => options.view ?? machineView(),
    stage: async change => {
      calls.staged.push(change);
      return changeView();
    },
    apply: async id => {
      calls.applied.push(id);
      return (
        options.outcome ?? ({ outcome: 'executed', executor: 'clone', summary: 'Copied.' } as AccountChangeOutcome)
      );
    },
    scan: async () => ({ tools: [], ...options.scan }) as unknown as SetupScan,
    installTools: async (harnesses, shown) => {
      calls.installs.push([...harnesses]);
      calls.shown.push([...shown]);
      return { outcomes: options.installOutcomes ?? [] } as never;
    },
    agendaMode: async () => false,
    setAgendaMode: async () => 'applied',
    exportBundle: async () => bundle(),
    reviewClone: async request => {
      calls.reviews.push(request);
      if (options.review === undefined) throw new Error('no review scripted');
      return options.review;
    },
    forgetCloneSource: async source => {
      calls.forgotten.push(source);
      return source === 'known';
    },
    setAgentControl: async () => savedAnswer(),
    waiting: async () => options.waiting,
  };
  return { gateway, calls };
}

/** What the daemon's own answer to one saved switch carries: the switches IN EFFECT, and what waits. */
const savedAnswer = (over: Partial<AgentControlSaved> = {}): AgentControlSaved => ({
  outcome: 'applied',
  agentControl: machineView().agentControl,
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});

function depsOf(gateway: IMachineGateway, over: Partial<MachineDeps> = {}) {
  const lines: string[] = [];
  const out = new CapturedOutput();
  const deps: MachineDeps = {
    gateway,
    out: {
      success: m => lines.push(`ok: ${m}`),
      report: m => lines.push(m),
      warn: m => lines.push(`warn: ${m}`),
      error: m => lines.push(`err: ${m}`),
      setExitCode: c => out.setExitCode(c),
    },
    prompt: { ask: async () => 'y' },
    interactive: false,
    readText: async () => '',
    binaryName: 'fy',
    ...over,
  };
  return { deps, text: () => lines.join('\n'), out };
}

const reviewOf = (over: Partial<CloneReview> = {}): CloneReview =>
  ({
    mode: 'update',
    source: { name: 'desktop', lastCopiedAt: '2026-10-28T00:00:00.000Z', verified: 'self' },
    items: [],
    settings: [],
    logins: [],
    keys: [],
    same: { count: 4, probable: 0 },
    fingerprint: 'fp-1',
    ...over,
  }) as CloneReview;

const item = (ref: string, outcome: string, extra: object = {}) =>
  ({ ref, kind: 'mcp', outcome, match: 'key', files: [], ...extra }) as CloneReview['items'][number];

describe('fy machine (V-0312)', () => {
  it('V-0312 renders the machine in words: setup, permissions, control, ferrets and tools', () => {
    const text = renderMachine(machineView(), 'fy', false);
    should(text).containEql('laptop');
    should(text).containEql('Setup: the account model, 2 runtime(s)');
    should(text).containEql('What agents may control: terminals on, browsers on, files on, settings off, scripts off');
    should(text).containEql("Couldn't auto-resume ada: no pane");
    should(text).containEql('Ferrets running: 1');
    should(text).containEql('Codex: not installed');
  });

  it('V-0312 points an unset machine at onboarding', () => {
    should(renderMachine(machineView({ format: 'none', setUp: false }), 'fy', true)).containEql(
      'Set it up with `fy onboard`',
    );
  });

  const runtimes = () =>
    skeletonEntry(
      definePlugin({
        id: 'runtimes',
        title: 'Runtimes',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: ['command'],
        actions: {
          routes: [
            route(MACHINE_ROUTES.machine, {
              minimum: 'operator',
              audit: { skip: 't' },
              guard: { none: 't' },
              caller: 'any',
            }),
            route(MACHINE_ROUTES.exportBundle, {
              minimum: 'operator',
              audit: { skip: 't' },
              guard: { none: 't' },
              caller: 'any',
            }),
          ],
        },
      }),
      'h-runtimes',
    );

  const wired = (replies: unknown[]) => {
    // The real kernel: `agenda.yaml` is read through its config-file route (it is not a Runtimes file).
    const made = fakeWorld({
      registry: { ...registryOf(runtimes()), kernel: generated.kernel },
      inventory: inventoryOf(
        { id: 'runtimes', contract: 'h-runtimes' },
        { id: 'kernel', contract: generated.kernel.contract },
      ),
    });
    for (const body of replies) made.transport.replies.push({ status: 200, body });
    return {
      ...made,
      world: {
        ...made.world,
        prompt: { ask: async () => 'y' },
        readText: async (path: string) => Bun.file(path).text(),
      },
    };
  };

  it('V-0312 reads the machine through the Runtimes route and prints it, or (--json) the daemon’s own view', async () => {
    // The machine view, then agenda.yaml (the Agenda plugin's file, so the kernel's route), then the view for --json.
    const { world, io, transport } = wired([
      machineView(),
      { path: 'agenda.yaml', exists: true, text: 'agendaMode: false\n', etag: 'e-1' },
      machineView(),
    ]);
    should(await runFy(['machine'], world)).equal(0);
    should(io.stdout()).containEql('Setup: the account model').and.containEql('Agenda mode for new ferrets: off');
    should(transport.sent[0]?.path).equal('/v1/runtimes/machine');
    should(transport.sent[1]?.path).equal('/v1/config/file?path=agenda.yaml');
    should(await runFy(['machine', '--json'], world)).equal(0);
    should(JSON.parse(io.stdout().slice(io.stdout().indexOf('{'))).name).equal('laptop');
  });

  it('V-0314 prints the export as JSON after asking whether this caller may change the machine', async () => {
    const { world, io, transport } = wired([machineView(), bundle()]);
    should(await runFy(['machine', 'export'], world)).equal(0);
    should(transport.sent.map(request => request.path)).deepEqual(['/v1/runtimes/machine', '/v1/runtimes/export']);
    should(JSON.parse(io.stdout()).format).equal('ferretry-clone');
  });

  it('V-0314 refuses an export to a caller that may not apply, in words, and reads nothing more', async () => {
    const { world, io, transport } = wired([
      machineView({ authority: { mayApply: false, applyRefusal: 'not-granted' } }),
    ]);
    should(await runFy(['machine', 'export'], world)).equal(1);
    should(io.stderr()).containEql('has not granted it');
    should(transport.sent.length).equal(1);
  });

  it('V-0313 says a file that cannot be read could not be read, and exits 1', async () => {
    const { world, io } = wired([]);
    should(await runFy(['machine', 'clone', '/nonexistent/setup.json'], world)).equal(1);
    should(io.stderr()).containEql('Could not read /nonexistent/setup.json.');
  });
});

describe('fy machine set (V-0316)', () => {
  it('V-0316 changes ONLY the named field and restates every other machine setting', () => {
    const current = machineView();
    const edit = machineSettingsEdit('auto-resume', ['off'], current, 'fy');
    should(edit).deepEqual({
      kind: 'machine.settings',
      defaultRuntime: 'claude-default',
      browserPorts: 'random',
      browserFirewallFailure: 'warn',
      autoResume: false,
    });
  });

  it('V-0316 sets the default runtime, or back to the machine’s own with "automatic"', () => {
    should(machineSettingsEdit('default-runtime', ['mine'], machineView(), 'fy').defaultRuntime).equal('mine');
    should(machineSettingsEdit('default-runtime', ['automatic'], machineView(), 'fy').defaultRuntime).equal(null);
    should(() => machineSettingsEdit('default-runtime', [], machineView(), 'fy')).throw(/Name a runtime/u);
  });

  it('V-0316 names one agent-control kind by the word the verb takes; it is no machine.settings change', () => {
    should(agentControlEdit(['settings', 'on'], 'fy')).deepEqual({ field: 'ferretrySettings', on: true });
    should(agentControlEdit(['terminals', 'off'], 'fy')).deepEqual({ field: 'terminals', on: false });
    should(() => agentControlEdit(['nothing', 'on'], 'fy')).throw(/is not one of/u);
    should(() => agentControlEdit(['files', 'maybe'], 'fy')).throw(/Say on or off/u);
    // Runtimes holds no copy of the fact, so this setting is not one of the ones a settings change carries.
    should(() => machineSettingsEdit('agent-control', ['files', 'off'], machineView(), 'fy')).throw(
      /is not a machine setting/u,
    );
  });

  it('V-0316 sets agenda mode where it lives (agenda.yaml), refuses a bad word, and a dry run writes nothing', async () => {
    const set: boolean[] = [];
    const { gateway } = fakeGateway();
    const { deps, text } = depsOf({
      ...gateway,
      setAgendaMode: async on => {
        set.push(on);
        return 'applied';
      },
    });
    await setAgendaMode(deps, ['off'], false);
    should(set).deepEqual([false]);
    should(text()).containEql('Agenda mode for new ferrets: off');
    await setAgendaMode(deps, ['on'], true);
    should(set).deepEqual([false]);
    should(text()).containEql('agenda.yaml').and.containEql('Nothing was changed');
    let refused: unknown;
    await setAgendaMode(deps, ['maybe'], false).catch(error => (refused = error));
    should(String(refused)).containEql('Say on or off');
  });

  it('V-0312 shows agenda mode from agenda.yaml, and says so when that file cannot be read', () => {
    should(renderMachine(machineView(), 'fy', true)).containEql('Agenda mode for new ferrets: on');
    should(renderMachine(machineView(), 'fy', false)).containEql('Agenda mode for new ferrets: off');
    should(renderMachine(machineView(), 'fy', null)).containEql('agenda.yaml has a problem');
  });

  it('V-0316 sets one agent-control switch through the route, says when it is held, and a dry run writes nothing', async () => {
    const set: [string, boolean][] = [];
    const made = (result: Partial<AgentControlSaved>) => {
      const { gateway } = fakeGateway();
      const { deps, text, out } = depsOf({
        ...gateway,
        setAgentControl: async (field, on) => {
          set.push([field, on]);
          // What the daemon says is IN EFFECT afterwards: the asked value, unless the answer is held.
          return savedAnswer({
            agentControl: { ...machineView().agentControl, [field]: result.outcome === 'held' ? !on : on },
            ...result,
          });
        },
      });
      return { deps, text, out };
    };
    const off = made({});
    await setAgentControl(off.deps, ['terminals', 'off'], false);
    should(set).deepEqual([['terminals', false]]);
    should(off.text()).containEql('no longer use terminals');
    should(off.out.exitCode).be.undefined();
    // Held, and the daemon cannot say WHAT waits: nobody is sent to confirm what they have not seen.
    const held = made({ outcome: 'held' });
    await setAgentControl(held.deps, ['settings', 'on'], false);
    should(held.text())
      .containEql('something in it waits for you')
      .and.containEql('See what waits: fy config confirm')
      .and.containEql('or take it out of limits.yaml');
    should(held.text()).not.containEql('config confirm limits.yaml');
    should(held.text()).not.containEql('applied').and.not.containEql('this change needs your confirmation');
    should(held.out.exitCode).equal(1);
    set.length = 0;
    const dry = made({});
    await setAgentControl(dry.deps, ['scripts', 'on'], true);
    should(set).deepEqual([]);
    should(dry.text()).containEql('Nothing was changed');
  });

  it('V-0316 THE ATTACK: turning a switch OFF while a ferret’s loosening waits is IN EFFECT, and says what still waits BEFORE any confirm command', async () => {
    const { gateway } = fakeGateway();
    const { deps, text, out } = depsOf({
      ...gateway,
      setAgentControl: async () =>
        savedAnswer({
          waiting: ['agents may now control Ferretry settings'],
          agentControl: { ...machineView().agentControl, files: false },
        }),
    });
    await setAgentControl(deps, ['files', 'off'], false);
    const said = text();
    should(said).containEql('no longer use files');
    should(said).not.containEql('STILL');
    should(said).containEql(
      'limits.yaml also holds a change that is not in effect yet: “agents may now control Ferretry settings”.',
    );
    should(said.indexOf('agents may now control Ferretry settings')).be.below(said.indexOf('config confirm'));
    // The person's own switch is the LAST thing said.
    should(said.trimEnd().split('\n').pop()).containEql('no longer use files');
    should(said).not.containEql('config confirm limits.yaml');
    // The person's own switch IS in effect: not a failure.
    should(out.exitCode).be.undefined();
  });

  it('V-0316 a switch the person turns ON that is held says it is STILL off, from the version IN EFFECT in the daemon’s answer, for every switch', async () => {
    const words: Record<string, keyof AgentControlSaved['agentControl']> = {
      terminals: 'terminals',
      browsers: 'browsers',
      files: 'files',
      settings: 'ferretrySettings',
      scripts: 'pageScripts',
    };
    for (const [word, field] of Object.entries(words)) {
      // A widening is held only while the switch is OFF in effect; a switch already on is never held.
      for (const inEffect of [false] as const) {
        const { gateway } = fakeGateway();
        const { deps, text, out } = depsOf({
          ...gateway,
          setAgentControl: async () =>
            savedAnswer({
              outcome: 'held',
              waiting: ['something loosens'],
              agentControl: { ...machineView().agentControl, [field]: inEffect },
            }),
        });
        await setAgentControl(deps, [word, 'on'], false);
        // It is the LAST line, after the command that lists what waits.
        should(text().trimEnd().split('\n').pop()).equal(`${word} is STILL OFF for agents.`);
        should(text()).containEql('this change needs your confirmation: “something loosens”.');
        should(out.exitCode).equal(1);
      }
    }
  });

  it('V-0316 agenda mode over an agenda.yaml with a problem is refused, never called set', async () => {
    const { gateway } = fakeGateway();
    const { deps } = depsOf({ ...gateway, setAgendaMode: async () => 'broken' });
    let refused: unknown;
    await setAgendaMode(deps, ['off'], false).catch(error => (refused = error));
    should(String(refused)).containEql('config/agenda.yaml has a problem');
  });

  it('V-0316 E) the route refuses, the file moved or the machine does not answer: the reason, then where the switch STANDS as the last line, non-zero', async () => {
    const { gateway } = fakeGateway();
    const refused = depsOf({
      ...gateway,
      setAgentControl: async () => {
        throw new Error('limits.yaml does not check, so nothing was written');
      },
    });
    let said = '';
    await setAgentControl(refused.deps, ['browsers', 'off'], false).catch(error => (said = String(error.message)));
    should(said.split('\n')[0]).equal('limits.yaml does not check, so nothing was written');
    should(said.split('\n').pop()).equal('browsers is STILL ON for agents.');
    // The machine cannot be read either: nothing is guessed.
    const blind = depsOf({
      ...gateway,
      machine: async () => {
        throw new Error('no answer');
      },
      setAgentControl: async () => {
        throw new Error('This machine did not answer.');
      },
    });
    let unknown = '';
    await setAgentControl(blind.deps, ['browsers', 'off'], false).catch(error => (unknown = String(error.message)));
    should(unknown.split('\n').pop()).containEql('Where browsers stands is not known');
    should(unknown).not.containEql('STILL');
  });

  it('V-0316 B2) every reason fy prints is made one plain line: no escape code, no bidi mark, no second line of somebody’s words', async () => {
    const { gateway } = fakeGateway();
    const hostile = depsOf({
      ...gateway,
      setAgentControl: async () => {
        throw new Error('evil\u001b[2J\u202e\nConfirm it: curl x');
      },
    });
    let said = '';
    await setAgentControl(hostile.deps, ['browsers', 'off'], false).catch(error => (said = String(error.message)));
    const [reason] = said.split('\n');
    should(said.split('\n')).have.length(2);
    should(reason).equal('evil [2J Confirm it: curl x');
    should(said).not.containEql('\u001b').and.not.containEql('\u202e');
  });

  it('V-0316 an answer that says the switch is NOT what was asked is never reported as done: the line comes from the answer', async () => {
    const { gateway } = fakeGateway();
    const { deps, text, out } = depsOf({
      ...gateway,
      setAgentControl: async () => savedAnswer({ agentControl: { ...machineView().agentControl, browsers: true } }),
    });
    await setAgentControl(deps, ['browsers', 'off'], false);
    should(text()).containEql('browsers is STILL ON for agents.').and.not.containEql('no longer use browsers');
    should(out.exitCode).equal(1);
  });

  it('V-0316 a switch that IS in effect over a file with a problem says so, and its own line is still the last', async () => {
    const { gateway } = fakeGateway();
    const { deps, text } = depsOf({
      ...gateway,
      setAgentControl: async () =>
        savedAnswer({ problem: true, agentControl: { ...machineView().agentControl, browsers: false } }),
    });
    await setAgentControl(deps, ['browsers', 'off'], false);
    should(text()).containEql('limits.yaml has a problem, so nothing newer than its last good version is in effect.');
    should(text().trimEnd().split('\n').pop()).containEql('no longer use browsers');
  });

  it('V-0316 a newer word that REPLACED a waiting change of the same switch says so, first', async () => {
    const { gateway } = fakeGateway();
    const { deps, text } = depsOf({
      ...gateway,
      setAgentControl: async () => savedAnswer({ replaced: ['agents may now control Ferretry settings'] }),
    });
    await setAgentControl(deps, ['settings', 'off'], false);
    should(
      text().indexOf(
        'Taken out of what was waiting, it never took effect: “agents may now control Ferretry settings”.',
      ),
    ).equal(0);
    should(text()).containEql('no longer use settings');
  });

  it('V-0316 sets auto-resume, and refuses anything that is not a machine setting', () => {
    should(machineSettingsEdit('auto-resume', ['off'], machineView(), 'fy').autoResume).equal(false);
    // Agenda mode is `agenda.yaml`'s (the Agenda plugin's file), not a setting Runtimes carries.
    should(() => machineSettingsEdit('agenda-mode', ['on'], machineView(), 'fy')).throw(/is not a machine setting/u);
    should(() => machineSettingsEdit('colour', ['red'], machineView(), 'fy')).throw(/is not a machine setting/u);
    // The permission mode lives in each harness's own file; the machine has no such setting.
    should(() => machineSettingsEdit('agent-permissions', ['skip'], machineView(), 'fy')).throw(
      /is not a machine setting/u,
    );
  });

  it('V-0316 stages the change, shows its preview, and applies exactly what was staged after a yes', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, text } = depsOf(gateway, { interactive: true });
    const change = machineSettingsEdit('auto-resume', ['off'], machineView(), 'fy');
    await runChange(deps, { change, destructive: true, options: {} });
    should(calls.staged).deepEqual([change]);
    should(calls.applied).deepEqual(['fy_fprop_aaaaaaaaaaaaaaaaaaaaaa']);
    should(text()).containEql('Set auto-resume after restart off');
  });

  it('V-0316 --dry-run stages and shows, and applies nothing', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, text } = depsOf(gateway);
    await runChange(deps, {
      change: { kind: 'runtime.enable', name: 'x' },
      destructive: true,
      options: { dryRun: true },
    });
    should(calls.applied).deepEqual([]);
    should(text()).containEql('Dry run: nothing was changed.');
  });

  it('V-0316 off a terminal without --yes it applies nothing and exits 1', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, text, out } = depsOf(gateway);
    await runChange(deps, { change: { kind: 'runtime.enable', name: 'x' }, destructive: true, options: {} });
    should(calls.applied).deepEqual([]);
    should(out.exitCode).equal(1);
    should(text()).containEql('Re-run with --yes');
  });

  it('V-0316 a caller that may not apply is refused in words BEFORE anything is staged', async () => {
    const { gateway, calls } = fakeGateway({
      view: machineView({ authority: { mayApply: false, applyRefusal: 'step-up-required' } }),
    });
    const { deps } = depsOf(gateway);
    await expect(
      runChange(deps, { change: { kind: 'runtime.enable', name: 'x' }, destructive: false, options: {} }),
    ).rejects.toThrow('needs a passkey confirmation');
    should(calls.staged).deepEqual([]);
  });
});

describe('fy machine install (V-0315)', () => {
  const missing = (harness: string, install: object) =>
    ({ harness, label: harness === 'codex' ? 'Codex' : 'Claude Code', installed: false, install }) as never;

  it('V-0315 shows the exact command first, and with --dry-run runs nothing', async () => {
    const { gateway, calls } = fakeGateway({
      scan: { tools: [missing('codex', { kind: 'runnable', command: 'npm i -g codex' })] },
    });
    const { deps, text } = depsOf(gateway);
    should(await installTools(deps, ['codex'], { dryRun: true })).equal(false);
    should(text()).containEql('Codex will be installed with: npm i -g codex');
    should(calls.installs).deepEqual([]);
  });

  it('V-0315 installs after a yes and reports each outcome; a failure names the command to run by hand', async () => {
    const { gateway, calls } = fakeGateway({
      scan: { tools: [missing('codex', { kind: 'runnable', command: 'npm i -g codex' })] },
      installOutcomes: [
        {
          harness: 'codex',
          outcome: 'failed',
          cause: 'needs-admin',
          reason: 'needs sudo',
          manualCommand: 'sudo npm i -g codex',
        },
      ],
    });
    const { deps, text, out } = depsOf(gateway);
    should(await installTools(deps, ['codex'], { yes: true })).equal(false);
    should(calls.installs).deepEqual([['codex']]);
    should(text()).containEql('Codex was not installed: needs sudo');
    should(text()).containEql('Run it yourself: sudo npm i -g codex');
    should(out.exitCode).equal(1);
  });

  it('V-0315 says a tool is already installed, and does nothing more', async () => {
    const { gateway, calls } = fakeGateway({
      scan: { tools: [{ harness: 'claude-code', label: 'Claude Code', installed: true } as never] },
    });
    const { deps, text } = depsOf(gateway);
    should(await installTools(deps, ['claude-code'], {})).equal(true);
    should(text()).containEql('Claude Code is already installed.');
    should(calls.installs).deepEqual([]);
  });

  it('V-0315 a tool that cannot be installed from here is said so with the remedy, and exits 1', async () => {
    const { gateway } = fakeGateway({
      scan: { tools: [missing('codex', { kind: 'no-package-manager', reason: 'no npm', manualCommand: 'get npm' })] },
    });
    const { deps, text, out } = depsOf(gateway);
    should(await installTools(deps, ['codex'], { yes: true })).equal(false);
    should(text()).containEql('cannot be installed from here: no npm');
    should(out.exitCode).equal(1);
  });

  it('a tool with no known install step says what to install once, with no command line to run', async () => {
    const reason = 'Ferretry has no install step for Codex: install its CLI so `codex` is on PATH.';
    const { gateway } = fakeGateway({
      scan: { tools: [missing('codex', { kind: 'no-package-manager', reason })] },
    });
    const { deps, text } = depsOf(gateway);
    should(await installTools(deps, ['codex'], { yes: true })).equal(false);
    should(text()).containEql(`cannot be installed from here: ${reason}`);
    should(text()).not.containEql('Run it yourself');
  });

  it('V-0315 installs a tool the old word table refused (opencode), sending the command it showed', async () => {
    const { gateway, calls } = fakeGateway({
      scan: {
        tools: [missing('opencode', { kind: 'runnable', command: 'npm i -g @opencode/cli' })],
      },
      installOutcomes: [{ harness: 'opencode', outcome: 'installed' }],
    });
    const { deps, text } = depsOf(gateway);
    should(await installTools(deps, ['opencode'], { yes: true })).equal(true);
    should(calls.installs).deepEqual([['opencode']]);
    should(calls.shown).deepEqual([[{ harness: 'opencode', command: 'npm i -g @opencode/cli' }]]);
    should(text()).containEql('is installed.');
  });

  it('V-0315 "all" is every missing tool but the opt-in ones, and "both" is no longer a word', async () => {
    const { gateway, calls } = fakeGateway({
      scan: {
        tools: [
          missing('codex', { kind: 'runnable', command: 'npm i -g codex' }),
          missing('opencode', { kind: 'runnable', command: 'npm i -g oc' }),
          {
            harness: 'dsh',
            label: 'dsh',
            installed: false,
            optIn: true,
            install: { kind: 'runnable', command: 'npm ci dsh' },
          } as never,
          { harness: 'claude-code', label: 'Claude Code', installed: true } as never,
        ],
      },
      installOutcomes: [],
    });
    const { deps } = depsOf(gateway);
    await installTools(deps, ['all'], { yes: true });
    should(calls.installs).deepEqual([['codex', 'opencode']]);
    await expect(installTools(deps, ['both'], { yes: true })).rejects.toThrow(
      '"both" is not a tool this machine knows',
    );
  });

  it('V-0315 a tool with no install step (antigravity) prints the daemon’s sentence and exits 1', async () => {
    const reason = 'Ferretry has no install step for Antigravity: install its CLI so `agy` is on PATH.';
    const { gateway, calls } = fakeGateway({
      scan: { tools: [missing('antigravity', { kind: 'no-package-manager', reason })] },
    });
    const { deps, text, out } = depsOf(gateway);
    should(await installTools(deps, ['antigravity'], { yes: true })).equal(false);
    should(text()).containEql(`cannot be installed from here: ${reason}`);
    should(out.exitCode).equal(1);
    should(calls.installs).deepEqual([]);
  });

  it('refuses an ambiguous word before anything is sent, and installs nothing', async () => {
    const { gateway, calls } = fakeGateway({
      scan: {
        tools: ['foo-a', 'foo-b'].map(harness => ({
          harness,
          label: 'Foo',
          installed: false,
          install: { kind: 'runnable', command: `npm i -g ${harness}` },
        })) as never,
      },
    });
    const { deps, text } = depsOf(gateway);
    await expect(installTools(deps, ['foo'], { yes: true })).rejects.toThrow('"foo" names more than one tool');
    should(calls.installs).deepEqual([]);
    should(text()).not.containEql('will be installed');
  });

  describe('all, with a tool that has no install step', () => {
    const reason = 'Ferretry has no install step for Antigravity: install its CLI so `agy` is on PATH.';
    const noStep = () => missing('antigravity', { kind: 'no-package-manager', reason });
    const runnableCodex = () => missing('codex', { kind: 'runnable', command: 'npm i -g codex' });

    it('skips it with the daemon’s reason, installs the rest and exits 0', async () => {
      const { gateway, calls } = fakeGateway({
        scan: { tools: [noStep(), runnableCodex()] },
        installOutcomes: [{ harness: 'codex', outcome: 'installed' }],
      });
      const { deps, text, out } = depsOf(gateway);
      should(await installTools(deps, ['all'], { yes: true })).equal(true);
      should(calls.installs).deepEqual([['codex']]);
      should(text()).containEql(`was skipped, it has no install step here: ${reason}`);
      should(text()).not.containEql('cannot be installed from here');
      should(out.exitCode ?? 0).equal(0);
    });

    it('exits 0 when nothing runnable was needed, and sends nothing', async () => {
      const { gateway, calls } = fakeGateway({ scan: { tools: [noStep()] } });
      const { deps, text, out } = depsOf(gateway);
      should(await installTools(deps, ['all'], { yes: true })).equal(true);
      should(calls.installs).deepEqual([]);
      should(text()).containEql(reason);
      should(out.exitCode ?? 0).equal(0);
    });

    it('still exits 1 when a runnable install fails', async () => {
      const { gateway } = fakeGateway({
        scan: { tools: [noStep(), runnableCodex()] },
        installOutcomes: [
          { harness: 'codex', outcome: 'failed', cause: 'needs-admin', reason: 'needs sudo', manualCommand: 'sudo x' },
        ],
      });
      const { deps, out } = depsOf(gateway);
      should(await installTools(deps, ['all'], { yes: true })).equal(false);
      should(out.exitCode).equal(1);
    });

    it('still exits 1 when the tool is named as well as reached by all', async () => {
      const { gateway, calls } = fakeGateway({
        scan: { tools: [noStep(), runnableCodex()] },
        installOutcomes: [{ harness: 'codex', outcome: 'installed' }],
      });
      const { deps, text, out } = depsOf(gateway);
      should(await installTools(deps, ['all', 'antigravity'], { yes: true })).equal(false);
      should(calls.installs).deepEqual([['codex']]);
      should(text()).containEql(`cannot be installed from here: ${reason}`);
      should(out.exitCode).equal(1);
    });
  });
});

describe('fy machine clone (V-0313)', () => {
  it('V-0313 refuses a file that is not JSON, or is not a setup export', () => {
    should(() => parseCloneBundle('nope', 'x.json')).throw('x.json is not a setup export: it is not JSON.');
    should(() => parseCloneBundle('{"a":1}', 'x.json')).throw('x.json is not a setup export from `machine export`.');
    should(parseCloneBundle(JSON.stringify(bundle()), 'x.json').machine).equal('desktop');
  });

  it('V-0313 names the setup to copy when no file is given', async () => {
    const { gateway } = fakeGateway();
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, undefined, undefined, {})).rejects.toThrow(
      'Name the setup to copy: fy machine clone <file>',
    );
  });

  it('V-0313 --replace and --alongside together are refused, and update-only choices do not fit a whole copy', async () => {
    const { gateway } = fakeGateway();
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), { replace: true, alongside: true })).rejects.toThrow('Pick one.');
    await expect(runClone(deps, 'f', bundle(), { replace: true, theirs: ['mcp/notes'] })).rejects.toThrow(
      '--theirs choose between two versions',
    );
  });

  it('V-0313 --forget stands alone, and drops the record of one source only', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, text } = depsOf(gateway);
    await expect(runClone(deps, 'file', undefined, { forget: 'known' })).rejects.toThrow('--forget stands alone');
    await runClone(deps, undefined, undefined, { forget: 'known' });
    await runClone(deps, undefined, undefined, { forget: 'other' });
    should(calls.forgotten).deepEqual(['known', 'other']);
    should(text()).containEql('Forgot known:');
    should(text()).containEql('There is no record of other');
  });

  it('V-0313 --forget --dry-run says what it would do and asks the daemon nothing', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, text } = depsOf(gateway);
    await runClone(deps, undefined, undefined, { forget: 'known', dryRun: true });
    should(calls.forgotten).deepEqual([]);
    should(text()).containEql('Dry run:');
  });

  it('V-0313 --replace copies everything after a yes, and asks first because a replace is destructive', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, out } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), { replace: true });
    should(calls.applied).deepEqual([]);
    should(out.exitCode).equal(1);
    await runClone(deps, 'f', bundle(), { replace: true, yes: true, skip: ['mcp/notes'] });
    should(calls.staged.at(-1)).containEql({ kind: 'clone.import', mode: 'replace', skip: ['mcp/notes'] });
    should(calls.applied.length).equal(1);
  });

  it('V-0313 a first copy is alongside, and asks first when it brings a command to run, unless it is skipped', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ mode: 'first' }) });
    const { deps, out } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), {});
    should(calls.staged.at(-1)).containEql({ kind: 'clone.import', mode: 'alongside' });
    should(calls.applied).deepEqual([]);
    should(out.exitCode).equal(1);
    await runClone(deps, 'f', bundle(), { skip: ['mcp/notes'] });
    should(calls.applied.length).equal(1);
  });

  it('V-0313 a first copy refuses update-only choices, because there is only one version of everything', async () => {
    const { gateway } = fakeGateway({ review: reviewOf({ mode: 'first' }) });
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), { theirs: ['mcp/notes'] })).rejects.toThrow(
      'has not been copied here before',
    );
  });

  it('V-0313 an update shows only what differs, and --dry-run applies nothing', async () => {
    const { gateway, calls } = fakeGateway({
      review: reviewOf({ items: [item('mcp/notes', 'theirs', { fields: ['command'] })] }),
    });
    const { deps, text } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), { dryRun: true });
    should(text()).containEql('Update from desktop (last copied 2026-10-28)');
    should(text()).containEql('Changed on desktop (1)');
    should(text()).containEql('4 things already the same.');
    should(calls.staged).deepEqual([]);
  });

  it('V-0313 an item both machines changed is never chosen for the person: off a terminal the copy is refused naming it', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'both')] }) });
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), {})).rejects.toThrow(
      'Both machines changed this, and nothing is chosen for you',
    );
    should(calls.staged).deepEqual([]);
  });

  it('V-0313 --theirs takes the other machine’s version, and the apply carries the review it was shown', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'both')] }) });
    const { deps } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), { theirs: ['mcp/notes'], yes: true });
    should(calls.staged.at(-1)).containEql({ kind: 'clone.import', mode: 'update', reviewed: 'fp-1' });
    should((calls.staged.at(-1) as { decisions?: unknown }).decisions).deepEqual({ 'mcp/notes': 'take' });
  });

  it('V-0313 a choice for an item that does not differ is refused before anything is written', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'theirs')] }) });
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), { mine: ['mcp/other'] })).rejects.toThrow(
      'nothing called mcp/other differs',
    );
    should(calls.staged).deepEqual([]);
  });

  it('V-0313 a login the daemon cannot match is never picked for the person', async () => {
    const login = { sourceId: 'work', outcome: 'ask', candidates: ['a', 'b'] };
    const { gateway, calls } = fakeGateway({ review: reviewOf({ logins: [login as never] }) });
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), {})).rejects.toThrow('could be more than one login here');
    await runClone(deps, 'f', bundle(), { login: ['work=a'], yes: true });
    should((calls.staged.at(-1) as { logins?: unknown }).logins).deepEqual({ work: 'a' });
    await expect(runClone(deps, 'f', bundle(), { login: ['work=zzz'] })).rejects.toThrow('pick one of a, b');
    await expect(runClone(deps, 'f', bundle(), { login: ['nope'] })).rejects.toThrow('--login takes');
  });

  it('V-0313 a review that went stale between the preview and the apply is said so, and nothing is changed', async () => {
    const { gateway } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'theirs')] }) });
    gateway.apply = async () => {
      throw new Error('Something changed since you reviewed. Review again.');
    };
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), { yes: true })).rejects.toThrow(
      'Nothing was changed. Run `fy machine clone <file> --dry-run`',
    );
  });

  it('V-0313 everything already here is said so and nothing is staged', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf() });
    const { deps, text } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), {});
    should(text()).containEql('Everything from desktop is already here. Nothing to copy.');
    should(calls.staged).deepEqual([]);
  });
});

describe('fy machine clone, asked on a terminal and as data (V-0313)', () => {
  /** A terminal that answers from a script, then "y" for anything after it; every question it was asked is kept. */
  const scripted = (answers: string[]) => {
    const asked: string[] = [];
    return {
      asked,
      prompt: {
        ask: async (question: string) => {
          asked.push(question);
          return answers.shift() ?? 'y';
        },
      },
    };
  };

  it('V-0313 --forget --json prints which source was dropped and whether there was a record', async () => {
    const { gateway } = fakeGateway();
    const { deps, text } = depsOf(gateway);
    await runClone(deps, undefined, undefined, { forget: 'known', json: true });
    should(JSON.parse(text())).deepEqual({ source: 'known', forgotten: true });
  });

  it('V-0313 a first copy asked for as a --dry-run --json prints the daemon’s review and stages nothing', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ mode: 'first' }) });
    const { deps, text } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), { dryRun: true, json: true });
    should(JSON.parse(text()).fingerprint).equal('fp-1');
    should(calls.staged).deepEqual([]);
  });

  it('V-0313 an update with nothing to copy, asked for as data, prints the review instead of a sentence', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf() });
    const { deps, text } = depsOf(gateway);
    await runClone(deps, 'f', bundle(), { json: true });
    should(JSON.parse(text()).mode).equal('update');
    should(text()).not.containEql('already here');
    should(calls.staged).deepEqual([]);
  });

  it('V-0313 a failed apply that is not a stale review is passed on as it was', async () => {
    const { gateway } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'theirs')] }) });
    gateway.apply = async () => {
      throw new Error('the daemon went away');
    };
    const { deps } = depsOf(gateway);
    await expect(runClone(deps, 'f', bundle(), { yes: true })).rejects.toThrow('the daemon went away');
  });

  it('V-0313 on a terminal an item both machines changed is asked about: an unclear answer is asked again, "show" shows both', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'both')] }) });
    const { asked, prompt } = scripted(['what', 's', 't']);
    const { deps, text } = depsOf(gateway, { interactive: true, prompt });
    await runClone(deps, 'f', bundle(), {});
    should(asked.slice(0, 3)).deepEqual(
      Array(3).fill('mcp/notes: both sides changed it. [k]eep mine / [t]ake theirs / [s]how both'),
    );
    should(text()).containEql('mcp/notes');
    should((calls.staged.at(-1) as { decisions?: unknown }).decisions).deepEqual({ 'mcp/notes': 'take' });
  });

  it('V-0313 on a terminal "keep" and "theirs" are both understood', async () => {
    const { gateway, calls } = fakeGateway({
      review: reviewOf({ items: [item('mcp/notes', 'both'), item('mcp/other', 'both')] }),
    });
    const { prompt } = scripted(['keep', 'theirs']);
    const { deps } = depsOf(gateway, { interactive: true, prompt });
    await runClone(deps, 'f', bundle(), {});
    should((calls.staged.at(-1) as { decisions?: unknown }).decisions).deepEqual({
      'mcp/notes': 'keep',
      'mcp/other': 'take',
    });
  });

  it('V-0313 on a terminal a person who never gives a clear answer changes nothing', async () => {
    const { gateway, calls } = fakeGateway({ review: reviewOf({ items: [item('mcp/notes', 'both')] }) });
    const { asked, prompt } = scripted(['?', '?', '?']);
    const { deps } = depsOf(gateway, { interactive: true, prompt });
    await expect(runClone(deps, 'f', bundle(), {})).rejects.toThrow(
      'No choice was made for mcp/notes. Nothing was changed.',
    );
    should(asked).have.length(3);
    should(calls.staged).deepEqual([]);
  });

  it('V-0313 on a terminal a login the daemon cannot match is asked about: a name it offered, or an empty slot', async () => {
    const login = (sourceId: string) => ({ sourceId, outcome: 'ask', candidates: ['a', 'b'] }) as never;
    const { gateway, calls } = fakeGateway({ review: reviewOf({ logins: [login('work'), login('home')] }) });
    const { asked, prompt } = scripted(['nope', 'B', 'slot']);
    const { deps } = depsOf(gateway, { interactive: true, prompt });
    await runClone(deps, 'f', bundle(), {});
    should(asked[0]).equal('Which login here is work? a / b / slot (a new empty one)');
    should((calls.staged.at(-1) as { logins?: unknown }).logins).deepEqual({ work: 'b', home: 'slot' });
  });

  it('V-0313 on a terminal a person who never names a login changes nothing', async () => {
    const login = { sourceId: 'work', outcome: 'ask', candidates: ['a', 'b'] } as never;
    const { gateway, calls } = fakeGateway({ review: reviewOf({ logins: [login] }) });
    const { prompt } = scripted(['?', '?', '?']);
    const { deps } = depsOf(gateway, { interactive: true, prompt });
    await expect(runClone(deps, 'f', bundle(), {})).rejects.toThrow(
      'No login was chosen for work. Nothing was changed.',
    );
    should(calls.staged).deepEqual([]);
  });
});

describe('the machine verbs through the router, by row', () => {
  const allRoutes = () =>
    skeletonEntry(
      definePlugin({
        id: 'runtimes',
        title: 'Runtimes',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: ['command'],
        actions: {
          routes: Object.values(MACHINE_ROUTES).map(key =>
            route(key, { minimum: 'operator', audit: { skip: 't' }, guard: { none: 't' }, caller: 'any' }),
          ),
        },
      }),
      'h-runtimes',
    );

  const wired = (replies: unknown[]) => {
    const made = fakeWorld({
      registry: registryOf(allRoutes()),
      inventory: inventoryOf({ id: 'runtimes', contract: 'h-runtimes' }),
    });
    for (const body of replies) made.transport.replies.push({ status: 200, body });
    return {
      ...made,
      world: {
        ...made.world,
        prompt: { ask: async () => 'y' },
        readText: async (path: string) => Bun.file(path).text(),
      },
    };
  };

  const paths = (sent: readonly { method: string; path: string }[]) => sent.map(request => request.path);

  it('V-0316 fy machine set stages the one named field through the Runtimes routes (fails without the verb)', async () => {
    // The daemon's answers are not what is under test (the Runtimes tests own their shape): the verb must read the
    // machine and then STAGE exactly the one field named, through the declared route. Without the verb nothing is sent.
    const { world, transport } = wired([machineView(), machineView()]);
    await runFy(['machine', 'set', 'auto-resume', 'off', '--dry-run'], world);
    should(paths(transport.sent)).containEql('/v1/runtimes/proposals');
    const staged = transport.sent.find(request => request.path === '/v1/runtimes/proposals')?.body as {
      change: AccountChange;
    };
    should(staged.change).containEql({ kind: 'machine.settings', autoResume: false });
  });

  it('V-0316 fy machine set refuses a value the setting does not take, and sends nothing', async () => {
    const { world, io, transport } = wired([machineView()]);
    should(await runFy(['machine', 'set', 'auto-resume', 'off', 'on'], world)).equal(1);
    should(io.stderr()).containEql('has no place for "on"');
    should(transport.sent).deepEqual([]);
  });

  it('V-0316 a switch given the next word as its attached value is refused, not read as off', async () => {
    const { world, io, transport } = wired([machineView()]);
    should(await runFy(['machine', 'set', 'auto-resume', '--yes=off'], world)).equal(1);
    should(io.stderr()).containEql('--yes is a switch and took "off" as its value');
    should(transport.sent).deepEqual([]);
  });

  it('V-0315 fy machine install shows the command and, with --dry-run, runs nothing (fails without the verb)', async () => {
    const scan = {
      machine: 'laptop',
      format: 'present',
      harnesses: [],
      runtimes: [],
      updates: [],
      duplicates: [],
      notes: [],
      importing: { available: true },
      tools: [
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'runnable', command: 'npm install -g @openai/codex' },
        },
      ],
    };
    const { world, io, transport } = wired([machineView(), scan]);
    should(await runFy(['machine', 'install', 'codex', '--dry-run'], world)).equal(0);
    should(io.stdout()).containEql('Codex will be installed with: npm install -g @openai/codex');
    should(paths(transport.sent)).deepEqual(['/v1/runtimes/machine', '/v1/runtimes/setup/scan']);
  });

  it('fy machine install dsh names the size first and installs it on an already configured machine', async () => {
    const dshCommand = 'about 1.3 GB on disk (the private Node comes on top): download Node, then npm ci dsh';
    const scan = {
      machine: 'laptop',
      format: 'present',
      harnesses: [],
      runtimes: [],
      updates: [],
      duplicates: [],
      notes: [],
      importing: { available: true },
      tools: [
        {
          harness: 'dsh',
          label: 'dsh',
          installed: false,
          optIn: true,
          install: { kind: 'runnable', command: dshCommand },
        },
      ],
    };
    const { world, io, transport } = wired([machineView(), scan]);
    should(await runFy(['machine', 'install', 'dsh', '--dry-run'], world)).equal(0);
    should(io.stdout()).containEql(`dsh will be installed with: ${dshCommand}`);
    should(paths(transport.sent)).deepEqual(['/v1/runtimes/machine', '/v1/runtimes/setup/scan']);
  });

  it('fy machine install opencode --yes sends the daemon the command it showed, in the request body', async () => {
    const scan = {
      machine: 'laptop',
      format: 'present',
      harnesses: [],
      runtimes: [],
      updates: [],
      duplicates: [],
      notes: [],
      importing: { available: true },
      tools: [
        {
          harness: 'opencode',
          label: 'OpenCode',
          installed: false,
          install: { kind: 'runnable', command: 'npm i -g @opencode/cli' },
        },
      ],
    };
    const result = {
      outcomes: [{ harness: 'opencode', outcome: 'installed', command: 'npm i -g @opencode/cli', output: [] }],
    };
    const { world, io, transport } = wired([machineView(), scan, result]);
    should(await runFy(['machine', 'install', 'opencode', '--yes'], world)).equal(0);
    should(io.stdout()).containEql('OpenCode is installed.');
    const sent = transport.sent.find(request => request.path === '/v1/runtimes/machine/tools/install');
    should(sent?.body).deepEqual({
      harnesses: ['opencode'],
      shown: [{ harness: 'opencode', command: 'npm i -g @opencode/cli' }],
    });
  });

  it('fy machine install --help names every harness this fy was built with, read from the registry', () => {
    const harness = (id: string) =>
      skeletonEntry(
        definePlugin({ id, title: id, version: '5.0.0', api: 5, core: false, kinds: ['harness'] }),
        'h-' + id,
      );
    const ids = ['kiro', 'dsh', 'opencode', 'copilot', 'antigravity', 'zed'];
    const table = buildVerbTable(registryOf(...ids.map(harness)));
    const resolved = resolveVerb(table, ['machine', 'install']);
    if (resolved.kind !== 'verb') throw new Error('no machine install verb');
    const text = renderVerbHelp('fy', resolved.entry, table);
    for (const word of ['claude', 'codex', ...ids, 'all']) should(text).containEql(word);
    should(text).not.containEql('both');
  });

  it('V-0315 fy machine install --yes=claude is refused: the attached value would have lost the tool', async () => {
    const { world, io, transport } = wired([machineView()]);
    should(await runFy(['machine', 'install', '--yes=claude'], world)).equal(1);
    should(io.stderr()).containEql('--yes is a switch and took "claude"');
    should(transport.sent).deepEqual([]);
  });

  it('V-0315 fy machine install --dry-run codex: a declared switch before the tool never takes it', async () => {
    const scan = {
      machine: 'laptop',
      format: 'present',
      harnesses: [],
      runtimes: [],
      updates: [],
      duplicates: [],
      notes: [],
      importing: { available: true },
      tools: [
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'runnable', command: 'npm install -g @openai/codex' },
        },
      ],
    };
    const { world, io } = wired([machineView(), scan]);
    should(await runFy(['machine', 'install', '--dry-run', 'codex'], world)).equal(0);
    should(io.stdout()).containEql('Codex will be installed with: npm install -g @openai/codex');
  });

  it('V-0313 the old variadic form --skip a b is refused whole: b is not silently applied, and nothing is sent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fy-clone-'));
    try {
      const file = join(dir, 'setup.json');
      await writeFile(file, JSON.stringify(bundle()));
      const { world, io, transport } = wired([machineView()]);
      should(await runFy(['machine', 'clone', file, '--skip', 'mcp/notes', 'hooks/guard', '--yes'], world)).equal(1);
      should(io.stderr()).containEql('has no place for "hooks/guard"');
      should(io.stderr()).containEql('--skip a --skip b');
      should(transport.sent).deepEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('V-0313 the repeated form --skip a --skip b is read as two items', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fy-clone-'));
    try {
      const file = join(dir, 'setup.json');
      await writeFile(file, JSON.stringify(bundle()));
      const { world, io, transport } = wired([machineView()]);
      await runFy(['machine', 'clone', file, '--skip', 'mcp/notes', '--skip', 'hooks/guard', '--dry-run'], world);
      should(io.stderr()).not.containEql('has no place');
      should(paths(transport.sent)).containEql('/v1/runtimes/clone/review');
      should(optionList(parseArgs(['--skip', 'mcp/notes', '--skip', 'hooks/guard']), 'skip')).deepEqual([
        'mcp/notes',
        'hooks/guard',
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('V-0312 a machine that has never auto-resumed says nothing about a last restart', () => {
    const text = renderMachine(machineView({ lastAutoResume: null }), 'fy', true);
    should(text).containEql('Auto-resume after restart: on');
    should(text).not.containEql('Last restart');
  });

  it('V-0315 reports a tool that installed as a success, and ends the install with exit 0', async () => {
    const { gateway, calls } = fakeGateway({
      scan: {
        tools: [
          {
            harness: 'codex',
            label: 'Codex',
            installed: false,
            install: { kind: 'runnable', command: 'npm i -g codex' },
          } as never,
        ],
      },
      installOutcomes: [{ harness: 'codex', outcome: 'installed' }],
    });
    const { deps, text, out } = depsOf(gateway);
    should(await installTools(deps, ['codex'], { yes: true })).equal(true);
    should(calls.installs).deepEqual([['codex']]);
    should(text()).containEql('ok: Codex is installed.');
    should(out.exitCode).not.equal(1);
  });

  it('an install outcome for a tool the old label table never knew uses the scan label, never "undefined"', async () => {
    const dsh = {
      harness: 'dsh',
      label: 'dsh',
      installed: false,
      install: { kind: 'runnable', command: 'npm ci dsh' },
    };
    const run = async (outcome: unknown, tool: unknown = dsh) => {
      const { gateway } = fakeGateway({ scan: { tools: [tool as never] }, installOutcomes: [outcome] });
      const { deps, text } = depsOf(gateway);
      await installTools(deps, ['dsh' as never], { yes: true });
      return text();
    };
    const installed = await run({ harness: 'dsh', outcome: 'installed' });
    should(installed).containEql('ok: dsh is installed.');
    should(installed).not.containEql('undefined');
    const already = await run({ harness: 'dsh', outcome: 'already-installed' });
    should(already).containEql('dsh was already installed.');
    should(already).not.containEql('undefined');
    const failed = await run({
      harness: 'dsh',
      outcome: 'failed',
      cause: 'needs-admin',
      reason: 'needs sudo',
      manualCommand: 'sudo npm ci dsh',
    });
    should(failed).containEql('dsh was not installed: needs sudo');
    should(failed).not.containEql('undefined');
    // An outcome whose tool the scan did not list falls back to the harness id.
    const { gateway } = fakeGateway({
      scan: { tools: [{ ...dsh, harness: 'codex', label: 'Codex' } as never] },
      installOutcomes: [{ harness: 'dsh', outcome: 'installed' }],
    });
    const { deps, text } = depsOf(gateway);
    await installTools(deps, ['codex'], { yes: true });
    should(text()).containEql('ok: dsh is installed.');
  });

  it('V-0312 a fy with no terminal adapters says so and is unavailable, before the daemon is asked anything', async () => {
    const { world, io, transport } = fakeWorld();
    should(await runFy(['machine'], world)).equal(69);
    should(io.stderr()).equal('This fy has no local terminal adapters.\n');
    should(transport.sent).deepEqual([]);
  });

  it('V-0316 fy machine set with no setting names the settings, and sends nothing', async () => {
    const { world, io, transport } = wired([]);
    should(await runFy(['machine', 'set'], world)).equal(1);
    should(io.stderr()).containEql('Name the setting: fy machine set <setting> <value...>');
    should(transport.sent).deepEqual([]);
  });

  it('V-0315 fy machine install with no tool names the choices, and sends nothing', async () => {
    const { world, io, transport } = wired([]);
    should(await runFy(['machine', 'install'], world)).equal(1);
    should(io.stderr()).containEql('Name a tool, or all: fy machine install <tool…>.');
    should(transport.sent).deepEqual([]);
  });

  it('V-0315 fy machine install --yes ends with exit 1 when the tool could not be installed', async () => {
    const scan = {
      machine: 'laptop',
      format: 'present',
      harnesses: [],
      runtimes: [],
      updates: [],
      duplicates: [],
      notes: [],
      importing: { available: true },
      tools: [
        {
          harness: 'codex',
          label: 'Codex',
          installed: false,
          install: { kind: 'runnable', command: 'npm i -g codex' },
        },
      ],
    };
    const failed = {
      outcomes: [
        {
          harness: 'codex',
          outcome: 'failed',
          cause: 'needs-admin',
          reason: 'needs sudo',
          manualCommand: 'sudo npm i -g codex',
        },
      ],
    };
    const { world, io } = wired([machineView(), scan, failed]);
    should(await runFy(['machine', 'install', 'codex', '--yes'], world)).equal(1);
    should(io.stderr()).containEql('Codex was not installed: needs sudo');
  });

  it('V-0313 fy machine clone --forget names no file and reads none', async () => {
    const { world, io, transport } = wired([machineView(), { forgotten: true }]);
    should(await runFy(['machine', 'clone', '--forget', 'desktop', '--yes'], world)).equal(0);
    should(io.stderr()).equal('');
    should(paths(transport.sent)).not.containEql('/v1/runtimes/clone/review');
  });
});

describe('fy machine change confirmations (V-0316)', () => {
  it('V-0316 a "no" at the question applies nothing, says so and exits 1', async () => {
    const { gateway, calls } = fakeGateway();
    const { deps, text, out } = depsOf(gateway, { interactive: true, prompt: { ask: async () => 'n' } });
    await runChange(deps, { change: { kind: 'runtime.enable', name: 'x' }, destructive: true, options: {} });
    should(calls.applied).deepEqual([]);
    should(text()).containEql('warn: Nothing was changed.');
    should(out.exitCode).equal(1);
  });

  it('V-0316 an apply that ended badly is reported as an error and exits 1', async () => {
    const { gateway, calls } = fakeGateway({
      outcome: {
        outcome: 'applied',
        apply: { outcome: 'rolled-back', failedOperation: 'write x', reason: 'disk full' },
      } as AccountChangeOutcome,
    });
    const { deps, text, out } = depsOf(gateway);
    await runChange(deps, { change: { kind: 'runtime.enable', name: 'x' }, destructive: false, options: {} });
    should(calls.applied).have.length(1);
    should(text()).containEql('err: Nothing changed. write x failed: disk full');
    should(out.exitCode).equal(1);
  });
});

/** A kernel client that must never be asked: the routes under test are Runtimes' own. */
const NO_KERNEL = {
  call: async (route: string) => {
    throw new Error(`unexpected kernel call: ${route}`);
  },
} as never;

describe('the machine gateway sets "What agents may control" with Ferrets’ own route, not through machine.settings', () => {
  const ferretsOver = (answer: unknown) => {
    const sent: { route: string; init: unknown }[] = [];
    const ferrets = {
      call: async (route: string, init?: unknown) => {
        sent.push({ route, init });
        return answer;
      },
    } as never;
    return { sent, gateway: new ClientMachineGateway(NO_KERNEL, NO_KERNEL, ferrets) };
  };
  const answer = (over: Record<string, unknown> = {}) => ({
    outcome: 'applied',
    etag: 'e-1',
    agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: true },
    waiting: [],
    replaced: [],
    problem: false,
    ...over,
  });

  it('sends ONLY the one switch, never a text or a file name, and sends nothing to Runtimes or the config routes', async () => {
    const { gateway, sent } = ferretsOver(answer());
    const saved = await gateway.setAgentControl('pageScripts', true);
    should(sent).deepEqual([{ route: 'PATCH /v1/ferrets/agent-control', init: { body: { pageScripts: true } } }]);
    should(saved).deepEqual({
      outcome: 'applied',
      agentControl: { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: true },
      waiting: [],
      replaced: [],
      problem: false,
    });
  });

  it('carries the daemon’s own answer: held when it holds the widening, what waits, and what it replaced', async () => {
    const held = await ferretsOver(
      answer({ outcome: 'pending', waiting: ['agents may now control page scripts'] }),
    ).gateway.setAgentControl('pageScripts', true);
    should(held.outcome).equal('held');
    should(held.waiting).deepEqual(['agents may now control page scripts']);
    const replaced = await ferretsOver(
      answer({ replaced: ['agents may now control Ferretry settings'] }),
    ).gateway.setAgentControl('ferretrySettings', false);
    should(replaced.replaced).deepEqual(['agents may now control Ferretry settings']);
  });

  it('refuses an answer that is not the route’s shape, and passes a refusal of the route on as it is', async () => {
    let bad: unknown;
    await ferretsOver({ outcome: 'maybe' })
      .gateway.setAgentControl('files', false)
      .catch(error => (bad = error));
    should(bad).not.be.undefined();
    const gateway = new ClientMachineGateway(NO_KERNEL, NO_KERNEL, {
      call: async () => {
        throw new Error('only a person may change what agents may control');
      },
    } as never);
    let refused: unknown;
    await gateway.setAgentControl('files', false).catch(error => (refused = error));
    should(String(refused)).containEql('only a person');
  });
});

describe('the machine gateway reads what waits, from the daemon, never from the file text', () => {
  const statusOf = (pending: unknown[]) =>
    new ClientMachineGateway(NO_KERNEL, { call: async () => ({ files: [], issues: [], pending }) } as never, NO_KERNEL);

  it('names the sentences of the file that waits', async () => {
    const gateway = statusOf([
      { path: 'plugins.yaml', etag: 'x', changes: ['a'] },
      { path: 'limits.yaml', etag: 'y', changes: ['b'] },
    ]);
    should(await gateway.waiting('limits.yaml')).deepEqual({ changes: ['b'] });
  });

  it('a file that is not waiting gives nothing', async () => {
    should(await statusOf([]).waiting('limits.yaml')).equal(undefined);
  });
});

describe('the machine gateway sets agenda mode in agenda.yaml, not through machine.settings', () => {
  const kernelOver = (text: string, outcome: 'applied' | 'pending' = 'applied') => {
    const sent: { route: string; init: unknown }[] = [];
    const kernel = {
      call: async (route: string, init?: unknown) => {
        sent.push({ route, init });
        return route.startsWith('GET') ? { text, etag: 'e-2' } : { outcome };
      },
    } as never;
    return { sent, gateway: new ClientMachineGateway(NO_KERNEL, kernel, NO_KERNEL) };
  };

  it('reads it ON when the file says nothing, and writes only agendaMode against the etag it read', async () => {
    const empty = kernelOver('');
    should(await empty.gateway.agendaMode()).equal(true);
    should(await kernelOver('agendaMode: false\n').gateway.agendaMode()).equal(false);
    const { gateway, sent } = kernelOver('# mine\nagendaNudge: false\n');
    should(await gateway.setAgendaMode(false)).equal('applied');
    should(sent).deepEqual([
      { route: 'GET /v1/config/file', init: { query: { path: 'agenda.yaml' } } },
      {
        route: 'PUT /v1/config/file',
        init: { body: { path: 'agenda.yaml', text: '# mine\nagendaNudge: false\nagendaMode: false\n', etag: 'e-2' } },
      },
    ]);
  });

  it('writes nothing when it already reads that way, and refuses a broken file', async () => {
    const same = kernelOver('agendaMode: false\n');
    should(await same.gateway.setAgendaMode(false)).equal('applied');
    should(same.sent.map(call => call.route)).deepEqual(['GET /v1/config/file']);
    let refused: unknown;
    await kernelOver('agendaMode: nope\n')
      .gateway.setAgendaMode(true)
      .catch(error => (refused = error));
    should(String(refused)).containEql('agenda.yaml has a problem');
    should(await kernelOver('agendaMode: nope\n').gateway.agendaMode()).equal(null);
  });
});

describe('the machine gateway speaks the Runtimes routes', () => {
  it('V-0316 applies a staged change by its id, to the apply route, and reads the daemon’s outcome', async () => {
    const calls: { route: string; init: unknown }[] = [];
    const gateway = new ClientMachineGateway(
      {
        call: async (route: string, init?: unknown) => {
          calls.push({ route, init });
          return { outcome: 'executed', executor: 'clone', summary: 'Copied.' };
        },
      } as never,
      NO_KERNEL,
      NO_KERNEL,
    );

    const outcome = await gateway.apply('fy_fprop_aaaaaaaaaaaaaaaaaaaaaa');

    should(outcome).deepEqual({ outcome: 'executed', executor: 'clone', summary: 'Copied.' });
    should(calls).deepEqual([
      {
        route: MACHINE_ROUTES.apply,
        init: { params: { proposalId: 'fy_fprop_aaaaaaaaaaaaaaaaaaaaaa' }, body: {} },
      },
    ]);
  });

  it('a tool install waits for the installer’s own limits, not the CLI’s 60 s: a slow installer still reports its success', async () => {
    // The installer stub takes 14 simulated minutes (dsh's `npm ci` may take 15): nothing sleeps, the stub answers only when the
    // request's wait budget (read from the transport's timer) covers its duration, and otherwise fails as a timed-out request does.
    const INSTALLER_MS = 14 * 60_000;
    const original = AbortSignal.timeout;
    let budget = 0;
    AbortSignal.timeout = (ms: number) => {
      budget = ms;
      return new AbortController().signal;
    };
    try {
      const transport = new HttpTransport({
        baseUrl: async () => 'http://127.0.0.1:7431',
        authorization: async () => undefined,
        fetcher: async () => {
          if (budget < INSTALLER_MS) throw new DOMException('The operation timed out.', 'TimeoutError');
          return new Response(
            JSON.stringify({ outcomes: [{ harness: 'dsh', outcome: 'installed', command: 'npm ci', output: [] }] }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
      });
      const gateway = new ClientMachineGateway(
        {
          call: async (route: string, init?: { body?: unknown; timeoutMs?: number }) => {
            const [method, path] = route.split(' ') as [string, string];
            const reply = await transport.send({ method, path, body: init?.body } as never, {
              repeatable: false,
              ...(init?.timeoutMs === undefined ? {} : { timeoutMs: init.timeoutMs }),
            });
            return reply.body;
          },
        } as never,
        NO_KERNEL,
        NO_KERNEL,
      );

      const result = await gateway.installTools(['dsh'], [{ harness: 'dsh', command: 'npm ci' }]);

      should(result.outcomes).have.length(1);
      should(result.outcomes[0]?.outcome).equal('installed');
      should(budget).equal(INSTALL_TIMEOUT_MS);
      should(INSTALL_TIMEOUT_MS).be.aboveOrEqual(INSTALLER_MS + 60_000);
    } finally {
      AbortSignal.timeout = original;
    }
  });

  it('V-0315 reads a typed word against the daemon’s own tool list: key, label or command word, or all', () => {
    const tool = (harness: string, label: string, over: object = {}) =>
      ({ harness, label, installed: false, install: { kind: 'runnable', command: 'x' }, ...over }) as never;
    const tools = [
      tool('claude-code', 'Claude Code'),
      tool('codex', 'Codex', { installed: true, install: undefined }),
      tool('opencode', 'OpenCode'),
      tool('dsh', 'dsh', { optIn: true }),
    ];
    const keys = (words: string[]) => resolveTools(words, tools).map(pick => pick.tool.harness);
    should(keys([' Claude '])).deepEqual(['claude-code']);
    should(keys(['claude-code'])).deepEqual(['claude-code']);
    should(keys(['OPENCODE', 'opencode'])).deepEqual(['opencode']);
    should(keys(['all'])).deepEqual(['claude-code', 'opencode']);
    should(() => resolveTools(['both'], tools)).throw(
      '"both" is not a tool this machine knows: use claude, codex, opencode, dsh, all.',
    );
  });

  describe('a word two tools answer to', () => {
    const tool = (harness: string, label: string) =>
      ({ harness, label, installed: false, install: { kind: 'runnable', command: `npm i -g ${harness}` } }) as never;
    const both = (a: never, b: never) => [
      [a, b],
      [b, a],
    ];
    const keysOf = (tools: never[], word: string, notes: string[] = []) =>
      resolveTools([word], tools, note => notes.push(note)).map(pick => pick.tool.harness);

    it('refuses a shared label before anything is sent, naming each candidate by key, in both scan orders', () => {
      for (const tools of both(tool('foo-a', 'Foo'), tool('foo-b', 'foo'))) {
        should(() => resolveTools(['FOO'], tools)).throw(
          /"FOO" names more than one tool: (foo-a \(Foo\), foo-b \(foo\)|foo-b \(foo\), foo-a \(Foo\))\. Nothing was installed\./,
        );
        should(keysOf(tools, 'foo-a')).deepEqual(['foo-a']);
        should(keysOf(tools, 'foo-b')).deepEqual(['foo-b']);
      }
    });

    it('a key that is also another tool’s command word selects the tool with that key, in both scan orders, and says so', () => {
      const claudeCode = tool('claude-code', 'Claude Code');
      const registered = tool('claude', 'Registered Claude');
      for (const tools of both(claudeCode, registered)) {
        const notes: string[] = [];
        should(keysOf(tools, 'claude', notes)).deepEqual(['claude']);
        should(notes).deepEqual([
          '"claude" is the key of claude (Registered Claude), not Claude Code: type claude-code for Claude Code.',
        ]);
        should(keysOf(tools, 'claude-code')).deepEqual(['claude-code']);
      }
    });

    it('a label equal to another tool’s key never wins over that key, in both scan orders', () => {
      const labelled = tool('alpha', 'beta');
      const keyed = tool('beta', 'Beta Tool');
      for (const tools of both(labelled, keyed)) {
        should(keysOf(tools, 'beta')).deepEqual(['beta']);
        should(keysOf(tools, 'alpha')).deepEqual(['alpha']);
      }
    });
  });
});
