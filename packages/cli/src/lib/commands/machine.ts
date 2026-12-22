/**
 * `fy machine`, `machine set|install|export|clone`: this machine's tools, its agent permissions, and copying a setup
 * from another machine (V-0312 … V-0316). Moved from today's `machine/commands.ts`; every daemon read and write goes
 * through the guarded client to the Runtimes routes, parsed through the Runtimes contract.
 *
 * The shell reads one value per `--name`, so what commander took as `--skip <item...>` is written
 * `--skip mcp/notes --skip hooks/guard`.
 */
import {
  fileProblemInTerminal,
  heldSaveInTerminal,
  replacedWaitingWords,
  terminalLine,
  savedBesideWaitingInTerminal,
} from '@ferretry/kernel/contract';
import type { VerbInvocation } from '@ferretry/kernel/manifest';
import {
  type AccountChange,
  type AgentControl,
  type CloneBundle,
  CloneBundleSchema,
  AGENDA_FILE,
  LIMITS_FILE,
  type MachineView,
  type SetupTool,
  type ToolInstallOutcome,
} from '@ferretry/plugin-runtimes/contract';
import { optionOn } from '../argv.ts';
import { EXIT } from '../errors.ts';
import { confirmStep, requireMayApply, runChange } from '../machine/change.ts';
import { type CloneOptions, runClone } from '../machine/clone-command.ts';
import {
  optionList,
  readLocalFile,
  refuseLeftoverWords,
  refuseSwallowingSwitches,
  resolveTools,
  WRITE_SWITCHES,
  writeFlags,
} from '../machine/flags.ts';
import { ClientMachineGateway } from '../machine/gateway.ts';
import { type MachineDeps, MachineCommandError } from '../machine/ports.ts';
import { indent } from '../machine/render.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';

/** "What agents may control", by the word `machine set agent-control` takes, in the order it names them. */
const AGENT_CONTROL_FIELDS = {
  terminals: 'terminals',
  browsers: 'browsers',
  files: 'files',
  // The `config.*` tools: an agent editing this machine's configuration files (docs/config-files.md).
  settings: 'ferretrySettings',
  // `browser.eval`: an agent's own JavaScript in a page it drives. Turning it on waits for the owner.
  scripts: 'pageScripts',
} as const satisfies Record<string, keyof AgentControl>;
type AgentControlWord = keyof typeof AGENT_CONTROL_FIELDS;

const agentControlWords = (control: AgentControl): string =>
  (Object.entries(AGENT_CONTROL_FIELDS) as [AgentControlWord, keyof AgentControl][])
    .map(([word, field]) => `${word} ${control[field] ? 'on' : 'off'}`)
    .join(', ');

/** The machine's facts: its tools and whether it is set up yet. */
export function renderMachine(machine: MachineView, binaryName: string, agendaMode: boolean | null): string {
  const format = machine.format === 'none' ? 'not set up yet' : 'the account model';
  return [
    machine.name,
    ...indent([
      `Setup: ${format}${machine.setUp ? `, ${String(machine.runtimeCount)} runtime(s)` : ''}`,
      `Default runtime for new agents: ${machine.defaultRuntime ?? 'none set, and no claude-default runtime exists yet'}`,
      `What agents may control: ${agentControlWords(machine.agentControl)}`,
      ...autoResumeLines(machine),
      `Agenda mode for new ferrets: ${agendaMode === null ? 'unreadable (agenda.yaml has a problem)' : agendaMode ? 'on' : 'off'}`,
      `Ferrets running: ${String(machine.runningSessions)}`,
      'Tools:',
      ...machine.tools.map(
        tool =>
          `  ${tool.label}: ${tool.installed ? `installed${tool.command ? ` (${tool.command})` : ''}` : 'not installed'}`,
      ),
    ]),
    ...(machine.setUp ? [] : ['', `Set it up with \`${binaryName} onboard\`, or pair a phone and finish in the app.`]),
  ].join('\n');
}

/** "Auto-resume after restart" and what the last pass did, in words. */
function autoResumeLines(machine: MachineView): string[] {
  const last = machine.lastAutoResume;
  return [
    `Auto-resume after restart: ${machine.autoResume ? 'on' : 'off'}`,
    ...(last === null
      ? []
      : [
          `  Last restart: resumed ${String(last.resumed)} ferret${last.resumed === 1 ? '' : 's'} (${last.at})`,
          ...last.skipped.map(item => `  Couldn't auto-resume ${item.sessionId}: ${item.reason}`),
        ]),
  ];
}

/** How installing one tool ended, in words, under the label the daemon's scan gave it (the harness id when it gave none). */
function renderInstallOutcome(outcome: ToolInstallOutcome, tools: readonly SetupTool[]): string {
  const label = tools.find(tool => tool.harness === outcome.harness)?.label ?? outcome.harness;
  if (outcome.outcome === 'already-installed') return `${label} was already installed.`;
  if (outcome.outcome === 'installed') return `${label} is installed.`;
  return `${label} was not installed: ${outcome.reason}\n  Run it yourself: ${outcome.manualCommand}`;
}

/**
 * Install harness tools, named by the words typed (read against the daemon's scan): show the exact command first, ask,
 * then run it through the daemon, which refuses a command that changed since it was shown. Returns whether every
 * requested tool ended installed or needed nothing. A tool the person NAMED that cannot be installed from here, and any
 * install that fails, is a non-zero exit with the command to run by hand; a tool only `all` reached that has no install
 * step is skipped with the daemon's reason and does not fail the command. Nothing here runs `sudo`.
 */
export async function installTools(
  deps: MachineDeps,
  words: readonly string[],
  options: { yes?: boolean; dryRun?: boolean },
): Promise<boolean> {
  await requireMayApply(deps);
  const scan = await deps.gateway.scan();
  const picked = resolveTools(words, scan.tools, note => deps.out.warn(note));
  const wanted = picked.map(pick => pick.tool);
  const missing = picked.filter(
    (pick): pick is { tool: Extract<SetupTool, { installed: false }>; named: boolean } => !pick.tool.installed,
  );
  for (const tool of wanted)
    if (tool.installed)
      deps.out.report(`${tool.label} is already installed.${tool.note === undefined ? '' : ` ${tool.note}`}`);
  if (missing.length === 0) {
    if (wanted.length === 0) deps.out.report('Everything that installs here is already installed.');
    return true;
  }
  const runnable = missing.flatMap(({ tool }) => (tool.install.kind === 'runnable' ? [tool] : []));
  let refused = false;
  for (const { tool, named } of missing) {
    if (tool.install.kind === 'runnable') {
      deps.out.report(`${tool.label} will be installed with: ${tool.install.command}`);
      continue;
    }
    const remedy = tool.install.manualCommand === undefined ? '' : `\n  Run it yourself: ${tool.install.manualCommand}`;
    if (named) {
      refused = true;
      deps.out.warn(`${tool.label} cannot be installed from here: ${tool.install.reason}${remedy}`);
    } else deps.out.warn(`${tool.label} was skipped, it has no install step here: ${tool.install.reason}${remedy}`);
  }
  if (refused) deps.out.setExitCode(1);
  if (runnable.length === 0) return !refused;
  if (options.dryRun) return false;
  if (!(await confirmStep(deps, 'Install now?', options.yes))) return false;
  deps.out.report('Installing… this can take several minutes (up to 30 for the slowest tool); keep this open.');
  const shown = runnable.flatMap(tool =>
    tool.install.kind === 'runnable' ? [{ harness: tool.harness, command: tool.install.command }] : [],
  );
  const result = await deps.gateway.installTools(
    runnable.map(tool => tool.harness),
    shown,
  );
  let ok = !refused;
  for (const outcome of result.outcomes) {
    const text = renderInstallOutcome(outcome, scan.tools);
    if (outcome.outcome === 'failed') {
      ok = false;
      deps.out.error(text);
    } else deps.out.success(text);
  }
  if (!ok) deps.out.setExitCode(1);
  return ok;
}

/** A clone bundle read from a file, refused in words when it is not one. */
export function parseCloneBundle(text: string, path: string): CloneBundle {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new MachineCommandError(`${path} is not a setup export: it is not JSON.`);
  }
  const parsed = CloneBundleSchema.safeParse(value);
  if (!parsed.success) throw new MachineCommandError(`${path} is not a setup export from \`machine export\`.`);
  return parsed.data;
}

type MachineSettings = Extract<AccountChange, { kind: 'machine.settings' }>;

/**
 * The machine settings as one change always carries them, built from the ONE field a person named: the wire contract
 * never lets one field be changed without restating the others, so a single-setting command reads the current view and
 * changes only the field it names.
 */
export function machineSettingsEdit(
  setting: string,
  value: readonly string[],
  current: MachineView,
  binaryName: string,
): MachineSettings {
  const base: MachineSettings = {
    kind: 'machine.settings',
    defaultRuntime: current.defaultRuntime,
    browserPorts: current.browserPorts,
    browserFirewallFailure: current.browserFirewallFailure,
    autoResume: current.autoResume,
  };
  const onOff = (): boolean => {
    const [state] = value;
    if (state !== 'on' && state !== 'off') throw new MachineCommandError('Say on or off.');
    return state === 'on';
  };
  if (setting === 'default-runtime') {
    const [next] = value;
    if (next === undefined || next === '') {
      throw new MachineCommandError(
        `Name a runtime, or "automatic" for the machine's own fallback. Try: ${binaryName} machine set default-runtime claude-default`,
      );
    }
    return { ...base, defaultRuntime: next === 'automatic' ? null : next };
  }
  if (setting === 'auto-resume') return { ...base, autoResume: onOff() };
  throw new MachineCommandError(
    `"${setting}" is not a machine setting. Try: ${binaryName} machine set default-runtime claude-default`,
  );
}

/**
 * `machine set agent-control <kind> on|off`: the one switch it names. It is `agentControl` in `limits.yaml`, Ferrets' file,
 * so it is not a `machine.settings` change (Runtimes holds no copy of it and refuses one that moves it).
 */
export function agentControlEdit(
  value: readonly string[],
  binaryName: string,
): { readonly field: keyof AgentControl; readonly on: boolean } {
  const [kind, state] = value;
  if (kind === undefined || !Object.hasOwn(AGENT_CONTROL_FIELDS, kind)) {
    throw new MachineCommandError(
      `"${kind}" is not one of ${Object.keys(AGENT_CONTROL_FIELDS).join(', ')}. Try: ${binaryName} machine set agent-control terminals on`,
    );
  }
  if (state !== 'on' && state !== 'off') throw new MachineCommandError('Say on or off.');
  return { field: AGENT_CONTROL_FIELDS[kind as AgentControlWord], on: state === 'on' };
}

/** The flags `machine clone` takes, as the shell parsed them. */
function cloneOptions(invocation: VerbInvocation): CloneOptions {
  const forget = invocation.options.forget;
  return {
    ...writeFlags(invocation),
    ...(optionOn(invocation, 'replace') ? { replace: true } : {}),
    ...(optionOn(invocation, 'alongside') ? { alongside: true } : {}),
    skip: optionList(invocation, 'skip'),
    theirs: optionList(invocation, 'theirs'),
    mine: optionList(invocation, 'mine'),
    remove: optionList(invocation, 'remove'),
    login: optionList(invocation, 'login'),
    ...(typeof forget === 'string' ? { forget } : {}),
  };
}

/**
 * Builds the verb's dependencies and runs it, turning a refusal in words into its message and exit 1. Everything
 * else (a daemon that refuses, a network error) is left to the router's own handling.
 */
function withMachine(run: (deps: MachineDeps, ctx: ShellContext) => Promise<void>): ShellVerb {
  return async ctx => {
    const { world } = ctx;
    if (world.prompt === undefined || world.readText === undefined) {
      world.io.err('This fy has no local terminal adapters.\n');
      return EXIT.unavailable;
    }
    let code = 0;
    const { io } = world;
    const prompt = world.prompt;
    const deps: MachineDeps = {
      gateway: new ClientMachineGateway(ctx.client('runtimes'), ctx.client('kernel'), ctx.client('ferrets')),
      out: {
        success: message => io.out(`${message}\n`),
        report: message => io.out(`${message}\n`),
        warn: message => io.err(`${message}\n`),
        error: message => io.err(`${message}\n`),
        setExitCode: value => {
          code = value;
        },
      },
      prompt,
      interactive: io.isTty,
      readText: world.readText,
      binaryName: world.identity.binary,
    };
    try {
      await run(deps, ctx);
    } catch (error) {
      if (!(error instanceof MachineCommandError)) throw error;
      io.err(`${error.message}\n`);
      return EXIT.failure;
    }
    return code;
  };
}

/** V-0312: this machine, as words or (--json) as the daemon's own view. */
export const machineShowVerb = withMachine(async (deps, ctx) => {
  const view = await deps.gateway.machine();
  deps.out.report(
    optionOn(ctx.invocation, 'json')
      ? JSON.stringify(view, null, 2)
      : renderMachine(view, deps.binaryName, await deps.gateway.agendaMode()),
  );
});

/** A repeat command over a file that does not check: it already says so, but nothing it says is in effect. */
const brokenFileWords = (file: string, binary: string): string =>
  `config/${file} has a problem, so what it says is not in effect. Nothing was written.\n  See the problem: ${binary} config check\n  Fix it, then run this again.`;

/** `machine set agent-control <kind> on|off`: one switch, written where it lives (see {@link agentControlEdit}). */
export async function setAgentControl(deps: MachineDeps, value: readonly string[], dryRun: boolean): Promise<void> {
  const { field, on } = agentControlEdit(value, deps.binaryName);
  const [kind] = value;
  const state = on ? 'on' : 'off';
  if (dryRun) {
    deps.out.report(`Would turn ${kind} ${state} for agents (${LIMITS_FILE}). Nothing was changed.`);
    return;
  }
  /** Where the switch stands: always the LAST line, whatever happened (it is the one thing the person wants to know). */
  const standsOf = (inEffect: boolean): string =>
    inEffect === on ? `${kind} is ${state} for agents.` : `${kind} is STILL ${inEffect ? 'ON' : 'OFF'} for agents.`;
  let saved: Awaited<ReturnType<typeof deps.gateway.setAgentControl>>;
  try {
    saved = await deps.gateway.setAgentControl(field, on);
  } catch (error) {
    // The route refused, the file moved (409) or the machine did not answer: nothing is claimed, and where the switch
    // stands is read from the machine's own view when it can be; when it cannot, that is said instead of a guess.
    // Words of the daemon's answer are printed as one plain line (a file's own words may reach a refusal).
    const inEffect = await deps.gateway
      .machine()
      .then(view => view.agentControl[field])
      .catch(() => undefined);
    const reason = terminalLine(error instanceof Error ? error.message : String(error));
    throw new MachineCommandError(
      `${reason}\n${
        inEffect === undefined
          ? `Where ${kind} stands is not known: ${deps.binaryName} machine show says.`
          : standsOf(inEffect)
      }`,
    );
  }
  // The person's newer word replaced a waiting change of this same switch: said first, before anything else.
  if (saved.replaced.length > 0) deps.out.report(replacedWaitingWords(saved.replaced));
  // The file has a problem: a save over it never reads as "all is well".
  if (saved.problem) deps.out.warn(fileProblemInTerminal({ file: LIMITS_FILE, binary: deps.binaryName }));
  if (saved.outcome === 'held') {
    // WHAT waits is shown before any confirm command is named: confirming puts all of it into effect. Where the switch
    // stands is the version IN EFFECT, which the daemon's own answer carries (defaults of every switch included), never the
    // file's text, which is the waiting one.
    deps.out.warn(
      `${heldSaveInTerminal({
        file: LIMITS_FILE,
        binary: deps.binaryName,
        sentences: saved.waiting,
      })}\n${standsOf(saved.agentControl[field])}`,
    );
    // A save that is not in effect is not a success: a script that turned a switch on must not think it did.
    deps.out.setExitCode(EXIT.failure);
    return;
  }
  // In effect, and somebody else's change still waits in the same file: it was neither put into effect nor discarded.
  if (saved.waiting.length > 0)
    deps.out.warn(
      savedBesideWaitingInTerminal({ file: LIMITS_FILE, binary: deps.binaryName, sentences: saved.waiting }),
    );
  // The line comes from what the daemon says is IN EFFECT, never from what was asked.
  if (saved.agentControl[field] !== on) {
    deps.out.warn(standsOf(saved.agentControl[field]));
    deps.out.setExitCode(EXIT.failure);
    return;
  }
  deps.out.success(
    `Agents may ${on ? '' : 'no longer '}use ${kind}: ${kind} ${state}. Applies to an agent's next action.`,
  );
}

/** `machine set agenda-mode on|off`: `agendaMode` in `agenda.yaml`, the Agenda plugin's file (Runtimes holds no copy). */
export async function setAgendaMode(deps: MachineDeps, value: readonly string[], dryRun: boolean): Promise<void> {
  const [state] = value;
  if (state !== 'on' && state !== 'off') throw new MachineCommandError('Say on or off.');
  if (dryRun) {
    deps.out.report(`Would turn agenda mode for new ferrets ${state} (${AGENDA_FILE}). Nothing was changed.`);
    return;
  }
  if ((await deps.gateway.setAgendaMode(state === 'on')) === 'broken')
    throw new MachineCommandError(brokenFileWords(AGENDA_FILE, deps.binaryName));
  deps.out.success(
    `Agenda mode for new ferrets: ${state}. Applies to ferrets started after this; ferrets that already exist keep their own switch.`,
  );
}

/** How many values each machine setting takes after its name. */
const VALUES_TAKEN: Readonly<Record<string, number>> = {
  'default-runtime': 1,
  'agent-control': 2,
  'auto-resume': 1,
  'agenda-mode': 1,
};

/** V-0316: change one machine setting. */
export const machineSetVerb = withMachine(async (deps, ctx) => {
  refuseSwallowingSwitches(ctx.invocation, WRITE_SWITCHES, deps.binaryName);
  const [setting, ...value] = ctx.invocation.args;
  const takes = setting !== undefined && Object.hasOwn(VALUES_TAKEN, setting) ? VALUES_TAKEN[setting] : undefined;
  if (takes !== undefined) refuseLeftoverWords(ctx.invocation, 1 + takes, 'machine set', deps.binaryName);
  if (setting === undefined)
    throw new MachineCommandError(
      `Name the setting: ${deps.binaryName} machine set <setting> <value...> (default-runtime, agent-control, auto-resume, agenda-mode).`,
    );
  if (setting === 'agent-control') return await setAgentControl(deps, value, optionOn(ctx.invocation, 'dry-run'));
  if (setting === 'agenda-mode') return await setAgendaMode(deps, value, optionOn(ctx.invocation, 'dry-run'));
  const current = await deps.gateway.machine();
  const change = machineSettingsEdit(setting, value, current, deps.binaryName);
  await runChange(deps, { change, destructive: true, options: writeFlags(ctx.invocation) });
});

/** V-0315: install the tools named, or `all`: any harness the daemon's scan lists. */
export const machineInstallVerb = withMachine(async (deps, ctx) => {
  refuseSwallowingSwitches(ctx.invocation, WRITE_SWITCHES, deps.binaryName);
  const tools = ctx.invocation.args;
  if (tools.length === 0)
    throw new MachineCommandError(
      `Name a tool, or all: ${deps.binaryName} machine install <tool…>. ${deps.binaryName} machine lists the tools this machine knows.`,
    );
  await installTools(deps, tools, writeFlags(ctx.invocation));
});

/** V-0314: print this machine's setup for `machine clone` on another. */
export const machineExportVerb = withMachine(async deps => {
  await requireMayApply(deps);
  deps.out.report(JSON.stringify(await deps.gateway.exportBundle(), null, 2));
});

/** V-0313: copy a setup exported from another machine, or update an earlier copy. */
export const machineCloneVerb = withMachine(async (deps, ctx) => {
  refuseSwallowingSwitches(ctx.invocation, [...WRITE_SWITCHES, 'replace', 'alongside'], deps.binaryName);
  refuseLeftoverWords(ctx.invocation, 1, 'machine clone', deps.binaryName);
  const [file] = ctx.invocation.args;
  const options = cloneOptions(ctx.invocation);
  const bundle =
    options.forget !== undefined || file === undefined
      ? undefined
      : parseCloneBundle(await readLocalFile(deps.readText, file), file);
  await runClone(deps, file, bundle, options);
});
