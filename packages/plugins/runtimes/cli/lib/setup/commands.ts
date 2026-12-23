import type { VerbInvocation } from '@ferretry/kernel/manifest';
import type { AccountChange, HarnessScan, SetupScan } from '../../../contract/index.ts';
import { runChange } from '../fleet/account-change.ts';
import { requireMayApply } from '../fleet/account-authority.ts';
import { flagOn, flagText, parseHarness, positional, writeFlags } from '../fleet/account-commands.ts';
import { type AccountCommandDeps, AccountCommandError, type AccountWriteOptions } from '../fleet/account-ports.ts';
import { harnessName } from '../../../contract/harness-words.ts';
import { indent, listOrNone, unavailable } from '../fleet/account-render.ts';

/** The scan's own sentences for a skill (or the skills folder) it refused: the scan words them, the header counts them. */
const SKILL_REFUSAL = /^(Skill "|Your skills folder )/u;

/**
 * How many skills the scan found (the folders an import would take: nothing has been copied yet) and how many it refused,
 * so a refused folder never reads as found.
 */
function skillsLine(scan: HarnessScan): string {
  const refused = scan.problems.filter(problem => SKILL_REFUSAL.test(problem)).length;
  const found =
    scan.skills.length === 0
      ? undefined
      : `${String(scan.skills.length)} found (an import would take: ${scan.skills.join(', ')})`;
  if (refused === 0) return found ?? 'none';
  return `${found ?? 'none found'}; ${String(refused)} refused (see the Problem lines below)`;
}

/** What the first run found for one tool, before anybody chooses. Names only, never a value. */
export function renderHarnessScan(scan: HarnessScan): string {
  const account = scan.account;
  const login =
    account.state === 'signed-in' || account.state === 'refresh-due'
      ? `signed in${account.email ? ` as ${account.email}` : ''}`
      : account.state.replace(/-/gu, ' ');
  return [
    harnessName(scan.harness),
    ...indent([
      `Your login: ${login}${account.reason ? ` (${account.reason})` : ''}`,
      ...(scan.instructions === undefined ? [] : [`Instructions: ${scan.instructions.source}`]),
      ...(scan.settings === undefined
        ? []
        : [`Settings: ${scan.settings.source} (${scan.settings.count} setting(s), ${scan.settings.hooks} hook(s))`]),
      `MCP servers: ${listOrNone(scan.mcpServers)}`,
      `Skills: ${skillsLine(scan)}`,
      ...(scan.secretKeys.length === 0
        ? []
        : [`Moved to the secret store, never copied as text: ${scan.secretKeys.join(', ')}`]),
      ...scan.missingCommands.map(command => `Command not found on this machine: ${command}`),
      ...scan.problems.map(problem => `Problem: ${problem}`),
    ]),
  ].join('\n');
}

/**
 * A tool that is not installed, with the command that would install it (or, when none is known, what to install).
 * A tool with an install plan also names `machine install`, the same install the app's button runs; one with no plan
 * does not, because that verb would refuse it.
 */
function renderMissingTool(tool: SetupScan['tools'][number], bin: string): string | undefined {
  if (tool.installed) return undefined;
  const { install } = tool;
  if (install.kind === 'runnable')
    return `${tool.label} is not installed; install it with: ${install.command}, or: ${bin} machine install ${tool.harness}`;
  const reason = install.reason.replace(/([^.!?])$/u, '$1.');
  return install.manualCommand === undefined
    ? `${tool.label} is not installed. ${reason}`
    : `${tool.label} is not installed; ${reason} Install it by hand with: ${install.manualCommand}`;
}

/** The whole scan as words: each tool found, what is missing, the notes, and whether an import may go ahead now. */
export function renderScan(scan: SetupScan, bin: string): string {
  const lines: string[] = [];
  for (const harness of scan.harnesses) {
    if (harness.installed) lines.push(renderHarnessScan(harness));
  }
  for (const tool of scan.tools) {
    const missing = renderMissingTool(tool, bin);
    if (missing !== undefined) lines.push(missing);
  }
  if (scan.runtimes.length > 0) {
    lines.push(
      'An import would create:',
      ...indent(
        scan.runtimes.map(runtime => `${runtime.name}  (${harnessName(runtime.harness)}, profile ${runtime.profile})`),
      ),
    );
  }
  for (const duplicate of scan.duplicates) {
    lines.push(
      `${duplicate.existing} already uses that ${harnessName(duplicate.harness)} login and profile, so no new runtime would be added.`,
    );
  }
  for (const update of scan.updates) {
    lines.push(`${update.reference} changed in ${update.sources.join(', ')} since the last import.`);
  }
  for (const note of scan.notes) lines.push(`${harnessName(note.harness)}: ${note.text}`);
  const blocked = unavailable(scan.importing);
  if (blocked !== undefined) lines.push(`An import is not possible now: ${blocked}`);
  return lines.join('\n');
}

/** `runtime scan`: what the first run would find, with no question asked and nothing changed. */
export async function runtimeScan(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const scan = await deps.gateway.scan();
  deps.out.report(
    flagOn(invocation.options, 'json') ? JSON.stringify(scan, null, 2) : renderScan(scan, deps.binaryName),
  );
}

/**
 * After an import: what to run next, including the sign-in a login that is not signed in still needs. It looks AGAIN: the
 * scan before the import had no login to ask, so it knows nothing of one. The import is done, so a look that fails is no error.
 */
async function reportNext(deps: AccountCommandDeps, include: readonly HarnessScan['harness'][]): Promise<void> {
  const bin = deps.binaryName;
  const scan = await deps.gateway.scan().catch(() => undefined);
  for (const harness of include) {
    const state = scan?.harnesses.find(candidate => candidate.harness === harness)?.account.state ?? 'unknown';
    if (state === 'unknown')
      deps.out.report(
        `Ferretry cannot tell yet whether ${harnessName(harness)} is signed in: \`${bin} login ls\` says it.`,
      );
    if (state === 'not-signed-in')
      deps.out.report(
        `${harnessName(harness)} is not signed in yet: find its login with \`${bin} login ls\`, then run \`${bin} login signin <login>\` before you launch.`,
      );
  }
  deps.out.report(`See what was set up with \`${bin} runtime ls\` and \`${bin} login ls\`.`);
}

/** The scan, refused in words when this machine takes no import now. */
async function openScan(deps: AccountCommandDeps): Promise<SetupScan> {
  await requireMayApply(deps);
  const scan = await deps.gateway.scan();
  const blocked = unavailable(scan.importing);
  if (blocked !== undefined) throw new AccountCommandError(blocked);
  return scan;
}

/**
 * `runtime link claude|codex`: the link with NO questions, for scripts — this tool's own login
 * (shared in place) and setup, under `--name` or the suggested runtime name (`claude-default`).
 *
 * It never installs anything: a tool that is not installed is refused with the way to get it.
 * The question-by-question first run is `onboard`, which Onboarding owns.
 */
export async function runtimeLink(deps: AccountCommandDeps, invocation: VerbInvocation): Promise<void> {
  const harness = parseHarness(positional(invocation, 0, 'tool to link'));
  const bin = deps.binaryName;
  const options: AccountWriteOptions = writeFlags(invocation.options);
  const scan = await openScan(deps);
  const found = scan.harnesses.find(candidate => candidate.harness === harness);
  if (found === undefined || !found.installed) {
    throw new AccountCommandError(
      `${harnessName(harness)} is not installed on ${scan.machine}. Install it with \`${bin} machine install ${harness}\`, then link it.`,
    );
  }
  for (const duplicate of scan.duplicates) {
    if (duplicate.harness === harness)
      deps.out.report(
        `${duplicate.existing} already uses that ${harnessName(harness)} login and profile, so no new runtime is added.`,
      );
  }
  const name = flagText(invocation.options, 'name');
  const only = flagText(invocation.options, 'only');
  if (only !== undefined && only !== 'skills') {
    throw new AccountCommandError(`--only takes \`skills\` (the only part that can be imported alone), not "${only}".`);
  }
  const change: AccountChange = {
    kind: 'setup.import',
    include: [harness],
    ...(only === undefined ? {} : { only }),
    ...(name === undefined ? {} : { names: { [harness]: name } }),
  };
  const outcome = await runChange(deps, { change, destructive: false, options });
  if (outcome !== undefined && options.json !== true) await reportNext(deps, [harness]);
}
