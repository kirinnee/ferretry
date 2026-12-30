/**
 * `daemon setup`: the first run at a terminal, ONE QUESTION AT A TIME (v4's words and order): install what is missing,
 * then for each tool found "use your login and setup?", then each runtime's name, then ONE reviewed `setup.import`
 * change that imports what was chosen, then ONE block about how the Warden helps (`warden-setup.ts`: rules, Jev, the LLM
 * Warden; the free answer is the default and the Jev key is typed hidden).
 *
 * It never re-implements the import: it calls the routes Runtimes serves to the app (the machine, the scan, a staged
 * proposal, its apply, the tool install) and asks the questions. It needs a person: with nobody to ask it refuses and
 * names `runtime link <tool>`, the no-questions verb for scripts. A login or secret is never asked for or printed: the
 * scan carries names only, and a signed-out tool is signed in afterwards with `login signin`.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { inToolOrder } from '@ferretry/plugin-logins/contract';
import {
  type AccountChange,
  AccountChangeOutcomeSchema,
  AccountChangeRequestSchema,
  type AccountChangeView,
  AccountChangeViewSchema,
  type HarnessScan,
  harnessName,
  MachineViewSchema,
  ProposalApplyRequestSchema,
  type SetupScan,
  SetupScanSchema,
  type SetupTool,
  ToolInstallRequestSchema,
  ToolInstallResultSchema,
} from '@ferretry/plugin-runtimes/contract';
import type { OnboardOutput, OnboardPrompt } from './ports.ts';
import { askWarden } from './warden-setup.ts';

type Harness = HarnessScan['harness'];

/** The routes Runtimes declares for the app; the client refuses any that no manifest declares. */
const ROUTES = {
  machine: 'GET /v1/runtimes/machine',
  scan: 'GET /v1/runtimes/setup/scan',
  install: 'POST /v1/runtimes/machine/tools/install',
  propose: 'POST /v1/runtimes/proposals',
  apply: 'POST /v1/runtimes/proposals/:proposalId/apply',
} as const;

export interface SetupFlags {
  readonly dryRun: boolean;
  readonly json: boolean;
}

export interface SetupDeps {
  readonly client: PluginClient;
  /** Absent when nobody can be asked. */
  readonly prompt: OnboardPrompt | undefined;
  readonly out: OnboardOutput;
  readonly bin: string;
}

const REFUSALS = {
  'not-granted': "This caller is not allowed to change this machine's setup: the operator has not granted it.",
  'device-not-granted':
    "This device has not been given permission to change this machine's setup. Grant it at the machine with `device grant`, or from a device that holds it.",
  'step-up-required':
    'This change needs a passkey confirmation from a paired device, which a command line cannot give. Make it from the app, or run this on the machine itself.',
  undetermined: "This machine's grant settings could not be read, so no change is allowed until they are fixed.",
  granted: "This caller is not allowed to change this machine's setup.",
} as const;

/** A refusal said in words, with exit 1 (a daemon error is said the same way). */
class Refusal extends Error {}

const list = (items: readonly string[]): string => (items.length === 0 ? 'none' : items.join(', '));

/** What the first run found for one tool, before anybody chooses. Names only, never a value. */
export function renderHarnessScan(scan: HarnessScan): string {
  const { account } = scan;
  const login =
    account.state === 'signed-in' || account.state === 'refresh-due'
      ? `signed in${account.email ? ` as ${account.email}` : ''}`
      : account.state.replace(/-/gu, ' ');
  const lines = [
    `Your login: ${login}${account.reason ? ` (${account.reason})` : ''}`,
    ...(scan.instructions === undefined ? [] : [`Instructions: ${scan.instructions.source}`]),
    ...(scan.settings === undefined
      ? []
      : [`Settings: ${scan.settings.source} (${scan.settings.count} setting(s), ${scan.settings.hooks} hook(s))`]),
    `MCP servers: ${list(scan.mcpServers)}`,
    `Skills: ${list(scan.skills)}`,
    ...(scan.secretKeys.length === 0
      ? []
      : [`Moved to the secret store, never copied as text: ${scan.secretKeys.join(', ')}`]),
    ...scan.missingCommands.map(command => `Command not found on this machine: ${command}`),
    ...scan.problems.map(problem => `Problem: ${problem}`),
  ];
  return [harnessName(scan.harness), ...lines.map(line => `  ${line}`)].join('\n');
}

/** What a staged change would do, for the person deciding whether to apply it. */
function renderChangeView(view: AccountChangeView): string {
  const lines = [view.summary, ...view.consequences.map(sentence => `  • ${sentence}`)];
  if (view.preview.kind === 'apply' && view.preview.runtimes.length > 0)
    lines.push(
      'Runtimes after this change:',
      ...view.preview.runtimes.map(
        runtime =>
          `  ${runtime.name} (${harnessName(runtime.harness)}) — ${runtime.launch.available ? 'ready to launch' : runtime.launch.reason}`,
      ),
    );
  return lines.join('\n');
}

/** How an applied change ended, and whether a script should trust it as done. */
function renderOutcome(outcome: ReturnType<typeof AccountChangeOutcomeSchema.parse>): { text: string; ok: boolean } {
  if (outcome.outcome === 'executed') return { ok: true, text: outcome.summary };
  if (outcome.outcome !== 'applied') return { ok: false, text: 'The change did not apply as a setup import.' };
  const { apply } = outcome;
  if (apply.outcome === 'committed') return { ok: true, text: 'Done.' };
  if (apply.outcome === 'committed-with-history-failure')
    return {
      ok: false,
      text: `Saved, but the shared ${apply.failedHarness} history could not be set up: ${apply.reason}`,
    };
  return { ok: false, text: `${apply.failedOperation} failed: ${apply.reason}` };
}

/** Drives `daemon setup`. Returns the exit code. */
export async function runDaemonSetup(deps: SetupDeps, flags: SetupFlags): Promise<number> {
  const { out, prompt, bin } = deps;
  if (prompt === undefined) {
    out.warn(
      `\`${bin} daemon setup\` asks a few questions, so it needs a terminal. In a script, run \`${bin} runtime link claude\` or \`${bin} runtime link codex\` instead.`,
    );
    return 1;
  }
  try {
    return await interview(deps, prompt, flags);
  } catch (error: unknown) {
    if (!(error instanceof Error)) throw error;
    out.warn(error.message);
    return 1;
  }
}

const askYes = async (prompt: OnboardPrompt, question: string): Promise<boolean> => {
  const answer = (await prompt.ask(`${question} [Y/n]`)).trim().toLowerCase();
  return answer === '' || answer === 'y' || answer === 'yes';
};

/** A yes/no that defaults to NO: an update to a component somebody may have edited is offered, never assumed. */
const askNo = async (prompt: OnboardPrompt, question: string): Promise<boolean> => {
  const answer = (await prompt.ask(`${question} [y/N]`)).trim().toLowerCase();
  return answer === 'y' || answer === 'yes';
};

async function openScan(client: PluginClient): Promise<SetupScan> {
  const { authority } = MachineViewSchema.parse(await client.call(ROUTES.machine));
  if (!authority.mayApply) throw new Refusal(REFUSALS[authority.applyRefusal]);
  const scan = SetupScanSchema.parse(await client.call(ROUTES.scan));
  if (!scan.importing.available) throw new Refusal(scan.importing.reason);
  return scan;
}

/** The tools of the scan that are missing and were asked about, in the scan's own order. */
const missingTools = (scan: SetupScan): Extract<SetupTool, { installed: false }>[] =>
  scan.tools.filter((tool): tool is Extract<SetupTool, { installed: false }> => !tool.installed);

/** A missing tool Ferretry can install from here: the only kind an install request may carry. */
type RunnableTool = Extract<SetupTool, { installed: false }> & {
  readonly install: { readonly kind: 'runnable'; readonly command: string };
};
const runnableTools = (tools: readonly Extract<SetupTool, { installed: false }>[]): RunnableTool[] =>
  tools.filter((tool): tool is RunnableTool => tool.install.kind === 'runnable');

/** What each missing tool's install would do, said BEFORE anybody is asked: the exact command, or why there is none. */
function reportInstallPlans(deps: SetupDeps, tools: readonly Extract<SetupTool, { installed: false }>[]): void {
  for (const tool of tools)
    deps.out.report(
      tool.install.kind === 'runnable'
        ? tool.optIn === true
          ? `${tool.label} is optional and is only installed if you say yes below: ${tool.install.command}`
          : `${tool.label} will be installed with: ${tool.install.command}`
        : `${tool.label} cannot be installed from here: ${tool.install.reason}${tool.install.manualCommand === undefined ? '' : `\n  Run it yourself: ${tool.install.manualCommand}`}`,
    );
}

/**
 * Installs the tools the person agreed to. The request carries the command they were SHOWN for each, so the daemon refuses
 * if the machine changed between the look and the yes; a failure names the command to run by hand. Each tool is named by
 * the scan's own label, so a harness this file has no words for is still said by name.
 */
async function installMissing(deps: SetupDeps, tools: readonly RunnableTool[]): Promise<void> {
  deps.out.report('Installing… this can take a few minutes.');
  const body = ToolInstallRequestSchema.parse({
    harnesses: tools.map(tool => tool.harness),
    shown: tools.map(tool => ({ harness: tool.harness, command: tool.install.command })),
  });
  const result = ToolInstallResultSchema.parse(await deps.client.call(ROUTES.install, { body }));
  const label = (harness: Harness): string =>
    tools.find(tool => tool.harness === harness)?.label ?? harnessName(harness);
  for (const outcome of result.outcomes) {
    if (outcome.outcome === 'failed')
      deps.out.warn(
        `${label(outcome.harness)} was not installed: ${outcome.reason}\n  Run it yourself: ${outcome.manualCommand}`,
      );
    else deps.out.report(`${label(outcome.harness)} is installed.`);
  }
}

async function interview(deps: SetupDeps, prompt: OnboardPrompt, flags: SetupFlags): Promise<number> {
  const { client, out, bin } = deps;
  let scan = await openScan(client);

  // Tools come first, and only on a machine that has no setup yet: Import again is about what changed.
  if (scan.format === 'none') {
    const missing = missingTools(scan);
    if (missing.length > 0 && !flags.dryRun) {
      reportInstallPlans(deps, missing);
      // A tool that can only be installed by hand was explained above; it is never part of the request, so it cannot
      // block the ones that can be installed.
      // An opt-in tool (a heavy one, like dsh) is never part of "install everything missing": it is asked about on its own
      // below, its size first, and an empty answer leaves it out.
      const installable = runnableTools(missing).filter(tool => tool.optIn !== true);
      const label = installable.map(tool => tool.label).join(' and ');
      const agreed: RunnableTool[] = [];
      if (
        installable.length > 0 &&
        (await askYes(prompt, `${label} ${installable.length === 1 ? 'is' : 'are'} not installed. Install now?`))
      )
        agreed.push(...installable);
      for (const tool of runnableTools(missing).filter(item => item.optIn === true))
        if (await askNo(prompt, `Install the optional ${tool.label} too?`)) agreed.push(tool);
      if (agreed.length > 0) {
        await installMissing(deps, agreed);
        scan = SetupScanSchema.parse(await client.call(ROUTES.scan));
      }
    }
  }

  const include: Harness[] = [];
  // The one tool order, as every other place that offers tools.
  for (const harness of inToolOrder(scan.harnesses, each => each.harness)) {
    if (!harness.installed) continue;
    out.report(renderHarnessScan(harness));
    const name = harnessName(harness.harness);
    if (harness.account.state === 'not-signed-in')
      out.report(`Your ${name} login is not signed in. You can still import it, and sign in afterwards.`);
    if (await askYes(prompt, `We found ${name} on ${scan.machine}. Use your login and setup?`))
      include.push(harness.harness);
  }
  for (const note of scan.notes) out.report(`${harnessName(note.harness)}: ${note.text}`);

  const acceptedUpdates: string[] = [];
  for (const update of scan.updates)
    if (
      await askNo(
        prompt,
        `${update.reference} changed in ${update.sources.join(', ')} since the last import. Update it?`,
      )
    )
      acceptedUpdates.push(update.reference);

  if (include.length === 0 && acceptedUpdates.length === 0) {
    out.report(
      scan.format === 'none'
        ? `Nothing was set up, so ${scan.machine} has no runtimes yet. Run \`${bin} daemon setup\` again when you are ready, or finish in the app.`
        : 'Nothing was imported. Your runtimes are unchanged.',
    );
    return 0;
  }

  const names: Record<string, string> = {};
  for (const runtime of scan.runtimes) {
    if (!include.includes(runtime.harness)) continue;
    const answer = (await prompt.ask(`Name for the ${harnessName(runtime.harness)} runtime [${runtime.name}]:`)).trim();
    if (answer !== '') names[runtime.harness] = answer;
  }
  for (const duplicate of scan.duplicates)
    if (include.includes(duplicate.harness))
      out.report(
        `${duplicate.existing} already uses that ${harnessName(duplicate.harness)} login and profile, so no new runtime is added.`,
      );

  const change: AccountChange = {
    kind: 'setup.import',
    include,
    ...(Object.keys(names).length === 0 ? {} : { names }),
    ...(acceptedUpdates.length === 0 ? {} : { acceptedUpdates }),
  };
  const view = AccountChangeViewSchema.parse(
    await client.call(ROUTES.propose, { body: AccountChangeRequestSchema.parse({ change }) }),
  );
  if (!flags.json) out.report(renderChangeView(view));
  if (flags.dryRun) {
    if (flags.json) out.report(JSON.stringify({ change: view }, null, 2));
    // The Warden's questions are asked in a dry run too, but it asks for no secret and writes nothing.
    const code = await askWarden(deps, prompt, flags);
    if (!flags.json) out.report('Dry run: nothing was changed.');
    return code;
  }
  const outcome = AccountChangeOutcomeSchema.parse(
    await client.call(ROUTES.apply, { params: { proposalId: view.id }, body: ProposalApplyRequestSchema.parse({}) }),
  );
  const rendered = renderOutcome(outcome);
  if (flags.json) out.report(JSON.stringify({ change: view, outcome }, null, 2));
  else if (rendered.ok) out.report(rendered.text);
  else out.warn(rendered.text);
  if (!rendered.ok) return 1;
  if (!flags.json) await reportNext(deps, include);
  // After the runtimes exist: the LLM Warden is asked to run on one of them.
  return await askWarden(deps, prompt, flags);
}

/**
 * After an import: what to run next, including the sign-in a login that is not signed in still needs. It looks AGAIN: the
 * scan before the import had no login to ask, so it knows nothing of one. The import is done, so a look that fails is no error.
 */
async function reportNext(deps: SetupDeps, include: readonly Harness[]): Promise<void> {
  const scan = await deps.client.call(ROUTES.scan).then(SetupScanSchema.parse, () => undefined);
  for (const harness of include) {
    const state = scan?.harnesses.find(candidate => candidate.harness === harness)?.account.state ?? 'unknown';
    if (state === 'unknown')
      deps.out.report(
        `Ferretry cannot tell yet whether ${harnessName(harness)} is signed in: \`${deps.bin} login ls\` says it.`,
      );
    if (state === 'not-signed-in')
      deps.out.report(
        `${harnessName(harness)} is not signed in yet: find its login with \`${deps.bin} login ls\`, then run \`${deps.bin} login signin <login>\` before you launch.`,
      );
  }
  deps.out.report(`See what was set up with \`${deps.bin} runtime ls\` and \`${deps.bin} login ls\`.`);
}
