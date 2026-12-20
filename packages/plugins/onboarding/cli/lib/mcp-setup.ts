/**
 * `onboard mcp import | status | signin | test`: pick, import keys, sign in and test (steps 3 to 6), one question at a
 * time. It calls only routes MCP and Runtimes already serve. It never reads a key: the daemon moves them. Running it
 * again offers only what is left, so a run stopped half way is picked up by running it again.
 */
import {
  checkIdOfItem,
  type McpAdoptCandidate,
  McpAdoptedSchema,
  type McpAdoptLayer,
  type McpAdoptList,
  McpAdoptListSchema,
  McpCheckResultSchema,
  McpOAuthCompletionSchema,
  McpOAuthConnectionListSchema,
  McpOAuthFlowSchema,
} from '@ferretry/plugin-mcp/contract';
import {
  AccountChangeOutcomeSchema,
  AccountChangeRequestSchema,
  AccountChangeViewSchema,
  harnessName,
  type HarnessScan,
  ImportItemIdSchema,
  importItemId,
  importNamedItemId,
  ProposalApplyRequestSchema,
  RuntimeCatalogSchema,
  type SetupScan,
  SetupScanSchema,
} from '@ferretry/plugin-runtimes/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  addedNames,
  hostImportChange,
  type McpChoice,
  type McpChoices,
  mcpChoices,
  type McpImportWords,
  testSentence,
} from '../../contract/index.ts';
import type { OnboardOutput, OnboardPrompt } from './ports.ts';
import { renderOutcome } from './setup.ts';

const ROUTES = {
  list: 'GET /v1/mcp/servers/adopt',
  adopt: 'POST /v1/mcp/servers/adopt',
  scan: 'GET /v1/runtimes/setup/scan',
  runtimes: 'GET /v1/runtimes',
  propose: 'POST /v1/runtimes/proposals',
  apply: 'POST /v1/runtimes/proposals/:proposalId/apply',
  signIns: 'GET /v1/mcp/auth',
  start: 'POST /v1/mcp/auth/:component',
  finish: 'POST /v1/mcp/auth/flows/:flowId',
  check: 'POST /v1/mcp/check',
} as const;

type Tool = HarnessScan['harness'];

/** Runtimes' own names for a tool and the parts of its import. */
const WORDS: McpImportWords<Tool> = {
  toolName: harnessName,
  partId: importItemId,
  namedId: importNamedItemId,
  isPartId: id => ImportItemIdSchema.safeParse(id).success,
};

/** The refusals that another name answers. */
const RENAME_CODES = new Set(['mcp_name_taken', 'mcp_secret_taken', 'mcp_name_unusable']);

export interface McpSetupDeps {
  readonly client: PluginClient;
  /** Absent when nobody can be asked. */
  readonly prompt: OnboardPrompt | undefined;
  readonly out: OnboardOutput;
  readonly bin: string;
}

interface Picked {
  readonly choice: McpChoice<Tool>;
  readonly layer: McpAdoptLayer;
  readonly profiles: readonly string[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const codeOf = (error: unknown): string => String((error as { readonly code?: unknown } | null)?.code ?? '');

const readList = async (client: PluginClient): Promise<McpAdoptList> =>
  McpAdoptListSchema.parse(await client.call(ROUTES.list));

const readRuntimes = async (client: PluginClient): Promise<readonly { readonly harness: string }[]> =>
  RuntimeCatalogSchema.parse(await client.call(ROUTES.runtimes)).runtimes;

const noRuntime = (bin: string): string =>
  `No runtime is set up here yet, so no ferret can use a server. Next: \`${bin} daemon setup\`.`;

async function readChoices(deps: McpSetupDeps): Promise<{
  readonly view: McpChoices<Tool>;
  readonly scan: SetupScan | undefined;
  readonly runtimes: readonly { readonly harness: string }[];
}> {
  const [list, runtimes] = await Promise.all([readList(deps.client), readRuntimes(deps.client)]);
  let scan: SetupScan | undefined;
  try {
    scan = SetupScanSchema.parse(await deps.client.call(ROUTES.scan));
  } catch (error) {
    deps.out.warn(`Your tools’ own setups were not read: ${messageOf(error)}`);
  }
  return { view: mcpChoices(list, scan?.harnesses, runtimes, WORDS), scan, runtimes };
}

function describe(out: OnboardOutput, choice: McpChoice<Tool>): void {
  out.report(`\n${choice.name} — ${choice.where}`);
  if (choice.runs !== undefined) out.report(`  runs: ${choice.runs}`);
  for (const variable of choice.variables) out.report(`  with: ${variable}`);
  if (choice.blocked !== undefined) out.report(`  Cannot add it: ${choice.blocked}`);
}

/** One server's answer: every ferret, some profiles, or left where it is. */
async function ask(
  prompt: OnboardPrompt,
  choice: McpChoice<Tool>,
  profiles: readonly string[],
): Promise<Picked | undefined> {
  const personal = profiles.length === 0 ? '' : ', p for some profiles';
  const answer = (await prompt.ask(`Add ${choice.name}? g for every ferret${personal}, Enter to leave it:`))
    .trim()
    .toLowerCase();
  if (answer === 'g') return { choice, layer: 'global', profiles: [] };
  if (answer !== 'p' || profiles.length === 0) return undefined;
  const typed = (await prompt.ask(`Which profiles (${profiles.join(', ')}):`))
    .split(/[\s,]+/u)
    .filter(name => profiles.includes(name));
  return typed.length === 0 ? undefined : { choice, layer: 'personal', profiles: typed };
}

/** Brings the picked servers of each tool's own setup in, then answers the list that now holds them. */
async function importHost(deps: McpSetupDeps, scan: SetupScan, picks: readonly Picked[]): Promise<void> {
  for (const harness of scan.harnesses) {
    const names = picks.filter(pick => pick.choice.harness === harness.harness).map(pick => pick.choice.name);
    if (names.length === 0) continue;
    try {
      const change = hostImportChange(harness, names, WORDS);
      const view = AccountChangeViewSchema.parse(
        await deps.client.call(ROUTES.propose, { body: AccountChangeRequestSchema.parse({ change }) }),
      );
      const outcome = AccountChangeOutcomeSchema.parse(
        await deps.client.call(ROUTES.apply, {
          params: { proposalId: view.id },
          body: ProposalApplyRequestSchema.parse({}),
        }),
      );
      const rendered = renderOutcome(outcome);
      if (rendered.ok) deps.out.report(rendered.text);
      else deps.out.warn(`${names.join(', ')}: ${rendered.text}`);
    } catch (error) {
      deps.out.warn(`${names.join(', ')}: ${messageOf(error)}`);
    }
  }
}

/** `imported`: the profiles the setup import just put it in, when it was brought in by this run. */
function sayAdded(out: OnboardOutput, pick: Picked, raw: unknown, imported: readonly string[] | undefined): void {
  const done = McpAdoptedSchema.parse(raw);
  const where =
    done.layer === 'global' ? 'every ferret' : [...new Set([...(imported ?? []), ...done.profiles])].join(', ');
  if (done.held.length > 0) out.report(`${done.name} waits for you to confirm: ${done.held.join(' ')}`);
  else if (done.unchanged && imported === undefined) out.report(`${done.name} was there already.`);
  else out.report(`${done.name} is added for ${where}.`);
  if (done.secrets.length > 0) out.report(`  Its keys are now secrets: ${done.secrets.join(', ')}.`);
  if (pick.choice.hasKey)
    out.report(`  The key is also still in ${pick.choice.where}: Ferretry did not change that file.`);
}

/** Adds one pick; a taken name asks for another. Answers whether it is in (or waiting). */
async function adoptOne(
  deps: McpSetupDeps,
  prompt: OnboardPrompt,
  pick: Picked,
  id: string,
  imported: readonly string[] | undefined,
): Promise<boolean> {
  let name: string | undefined;
  for (;;) {
    try {
      const body = {
        id,
        layer: pick.layer,
        ...(pick.layer === 'personal' ? { profiles: [...pick.profiles] } : {}),
        ...(name === undefined ? {} : { name }),
      };
      sayAdded(deps.out, pick, await deps.client.call(ROUTES.adopt, { body }), imported);
      return true;
    } catch (error) {
      deps.out.warn(`${pick.choice.name}: ${messageOf(error)}`);
      if (!RENAME_CODES.has(codeOf(error))) return false;
      name = (await prompt.ask('Another name (Enter to leave it):')).trim();
      if (name === '') return false;
    }
  }
}

/** The added server a tool's pick became. */
function importedRow(list: McpAdoptList | undefined, choice: McpChoice<Tool>): McpAdoptCandidate | undefined {
  const added = list?.candidates.filter(candidate => candidate.from === 'added') ?? [];
  return addedNames(choice.harness ?? '', choice.name)
    .map(name => added.find(candidate => candidate.name === name))
    .find(candidate => candidate !== undefined);
}

export async function runMcpImport(deps: McpSetupDeps): Promise<number> {
  const { prompt, out, bin } = deps;
  if (prompt === undefined) {
    out.warn(`\`${bin} onboard mcp import\` asks about each server, so it needs a terminal. Or add them in the app.`);
    return 1;
  }
  const { view, scan, runtimes } = await readChoices(deps);
  for (const problem of view.problems) out.warn(`Not read: ${problem}`);
  if (runtimes.length === 0) out.report(noRuntime(bin));
  if (view.choices.length === 0) {
    out.report(
      view.added.length === 0
        ? 'No MCP servers were found to add.'
        : `Nothing left to add. Added: ${view.added.join(', ')}.`,
    );
    return 0;
  }
  const picks: Picked[] = [];
  for (const choice of view.choices) {
    describe(out, choice);
    if (choice.blocked !== undefined) continue;
    const pick = await ask(prompt, choice, view.profiles);
    if (pick !== undefined) picks.push(pick);
  }
  if (picks.length === 0) {
    out.report('Nothing was added.');
    return 0;
  }
  const fromHost = picks.filter(pick => pick.choice.from === 'host');
  if (scan !== undefined && fromHost.length > 0) await importHost(deps, scan, fromHost);
  const now = fromHost.length > 0 ? await readList(deps.client) : undefined;
  let failed = false;
  for (const pick of picks) {
    const added = pick.choice.harness === undefined ? undefined : importedRow(now, pick.choice);
    const id = pick.choice.adoptId ?? added?.id;
    if (id === undefined) {
      out.warn(`${pick.choice.name}: the import did not bring it in under this name. Look in Settings › MCP servers.`);
      failed = true;
      continue;
    }
    if (!(await adoptOne(deps, prompt, pick, id, added?.profiles))) failed = true;
  }
  out.report(`Next: \`${bin} onboard mcp status\` to sign in, then \`${bin} onboard mcp test\`.`);
  return failed ? 1 : 0;
}

/** The sign-in checklist: every server that signs in, and which still needs it. */
export async function runMcpStatus(deps: McpSetupDeps): Promise<number> {
  const [list, runtimes, signIns] = await Promise.all([
    readList(deps.client),
    readRuntimes(deps.client),
    deps.client.call(ROUTES.signIns).then(answer => McpOAuthConnectionListSchema.parse(answer).connections),
  ]);
  const added = list.candidates.filter(candidate => candidate.from === 'added').map(candidate => candidate.name);
  if (runtimes.length === 0) deps.out.report(noRuntime(deps.bin));
  deps.out.report(added.length === 0 ? 'No MCP servers are added yet.' : `Added: ${added.join(', ')}.`);
  if (added.length === 0) deps.out.report(`Next: \`${deps.bin} onboard mcp import\`.`);
  for (const connection of signIns)
    deps.out.report(
      connection.state === 'signed-in'
        ? `  ✓ ${connection.component}: signed in`
        : `  • ${connection.component}: sign in with \`${deps.bin} onboard mcp signin ${connection.component}\``,
    );
  return 0;
}

export async function runMcpSignIn(deps: McpSetupDeps, component: string | undefined): Promise<number> {
  const { prompt, out, bin } = deps;
  if (component === undefined || component === '') {
    out.warn(`Name the server: \`${bin} onboard mcp signin <name>\` (see \`${bin} onboard mcp status\`).`);
    return 2;
  }
  if (prompt === undefined) {
    out.warn(`Signing in needs a terminal. Or use Settings › Sign-ins in the app.`);
    return 1;
  }
  try {
    const flow = McpOAuthFlowSchema.parse(await deps.client.call(ROUTES.start, { params: { component }, body: {} }));
    out.report(`Open this and sign in:\n${flow.authorizeUrl}`);
    const callback = (await prompt.ask('Paste the address the browser lands on (Enter to stop):')).trim();
    if (callback === '') return 1;
    const done = McpOAuthCompletionSchema.parse(
      await deps.client.call(ROUTES.finish, { params: { flowId: flow.flowId }, body: { callback } }),
    );
    out.report(`${done.component}: ${done.connection.state === 'signed-in' ? 'signed in' : 'not signed in'}.`);
    return done.connection.state === 'signed-in' ? 0 : 1;
  } catch (error) {
    out.warn(`${component}: ${messageOf(error)}`);
    return 1;
  }
}

/** Lists each added server's tools, or says why not in one sentence. */
export async function runMcpTest(deps: McpSetupDeps, name: string | undefined): Promise<number> {
  const names =
    name === undefined
      ? (await readList(deps.client)).candidates.filter(row => row.from === 'added').map(row => row.name)
      : [name];
  if (names.length === 0) {
    deps.out.report(`No MCP servers are added yet. Next: \`${deps.bin} onboard mcp import\`.`);
    return 0;
  }
  let failed = false;
  for (const server of names) {
    try {
      const result = McpCheckResultSchema.parse(
        await deps.client.call(ROUTES.check, { body: { id: checkIdOfItem(server) } }),
      );
      deps.out.report(testSentence(result));
      if (result.outcome !== 'connected') failed = true;
    } catch (error) {
      deps.out.warn(`${server} does not work: ${messageOf(error)}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
