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
import type { PluginClient } from '@ferretry/kernel/manifest';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { type McpChoice, mcpChoices, runsOf, testSentence, variablesOf } from '../../contract/index.ts';
import type { OnboardOutput, OnboardPrompt } from './ports.ts';

const ROUTES = {
  list: 'GET /v1/mcp/servers/adopt',
  adopt: 'POST /v1/mcp/servers/adopt',
  runtimes: 'GET /v1/runtimes',
  signIns: 'GET /v1/mcp/auth',
  start: 'POST /v1/mcp/auth/:component',
  finish: 'POST /v1/mcp/auth/flows/:flowId',
  check: 'POST /v1/mcp/check',
} as const;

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
  readonly choice: McpChoice;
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

function describe(
  out: OnboardOutput,
  choice: Pick<McpChoice, 'name' | 'where' | 'runs' | 'variables' | 'blocked'>,
): void {
  out.report(`\n${choice.name} — ${choice.where}`);
  out.report(`  runs: ${choice.runs}`);
  for (const variable of choice.variables) out.report(`  with: ${variable}`);
  if (choice.blocked !== undefined) out.report(`  Cannot add it: ${choice.blocked}`);
}

/** One server's answer: every ferret, some profiles, or left where it is. */
async function ask(prompt: OnboardPrompt, choice: McpChoice, profiles: readonly string[]): Promise<Picked | undefined> {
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

const CHANGED = 'mcp_adopt_changed';

function sayAdded(out: OnboardOutput, pick: Picked, raw: unknown): void {
  const done = McpAdoptedSchema.parse(raw);
  const where = done.layer === 'global' ? 'every ferret' : done.profiles.join(', ');
  if (done.held.length > 0) out.report(`${done.name} waits for you to confirm: ${done.held.join(' ')}`);
  else if (done.unchanged) out.report(`${done.name} was there already.`);
  else out.report(`${done.name} is added for ${where}.`);
  if (done.secrets.length > 0) out.report(`  Its secrets: ${done.secrets.join(', ')}.`);
  if (pick.choice.hasKey)
    out.report(`  What is kept secret is also still in ${pick.choice.where}: Ferretry did not change that file.`);
}

/** The same server as it reads now, shown again and asked about again. `undefined`: left, or no longer there. */
async function again(deps: McpSetupDeps, prompt: OnboardPrompt, pick: Picked): Promise<Picked | undefined> {
  const view = mcpChoices(await readList(deps.client));
  const now = view.choices.find(row => row.name === pick.choice.name && row.where === pick.choice.where);
  if (now === undefined) return undefined;
  describe(deps.out, now);
  return now.blocked === undefined ? await ask(prompt, now, view.profiles) : undefined;
}

/** Adds one pick; a taken name asks for another, a changed server is shown again. Answers whether it is in (or waiting). */
async function adoptOne(deps: McpSetupDeps, prompt: OnboardPrompt, first: Picked): Promise<boolean> {
  let pick = first;
  let name: string | undefined;
  for (;;) {
    try {
      const body = {
        id: pick.choice.adoptId,
        layer: pick.layer,
        ...(pick.layer === 'personal' ? { profiles: [...pick.profiles] } : {}),
        ...(name === undefined ? {} : { name }),
      };
      sayAdded(deps.out, pick, await deps.client.call(ROUTES.adopt, { body }));
      return true;
    } catch (error) {
      deps.out.warn(`${pick.choice.name}: ${messageOf(error)}`);
      if (codeOf(error) === CHANGED) {
        const next = await again(deps, prompt, pick);
        if (next === undefined) return false;
        pick = next;
        continue;
      }
      if (!RENAME_CODES.has(codeOf(error))) return false;
      name = (await prompt.ask('Another name (Enter to leave it):')).trim();
      if (name === '') return false;
    }
  }
}

export async function runMcpImport(deps: McpSetupDeps): Promise<number> {
  const { prompt, out, bin } = deps;
  if (prompt === undefined) {
    out.warn(`\`${bin} onboard mcp import\` asks about each server, so it needs a terminal. Or add them in the app.`);
    return 1;
  }
  const [list, runtimes] = await Promise.all([readList(deps.client), readRuntimes(deps.client)]);
  const view = mcpChoices(list);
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
  let failed = false;
  for (const pick of picks) if (!(await adoptOne(deps, prompt, pick))) failed = true;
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

const addedRows = async (client: PluginClient): Promise<readonly McpAdoptCandidate[]> =>
  (await readList(client)).candidates.filter(row => row.from === 'added');

/**
 * One server's test, after a yes to what is shown. The check is bound to that: a server changed meanwhile is not started,
 * and is shown and asked about again. Answers whether it failed.
 */
async function testOne(deps: McpSetupDeps, prompt: OnboardPrompt, shown: McpAdoptCandidate): Promise<boolean> {
  let row = shown;
  for (;;) {
    const { name } = row;
    describe(deps.out, { name, where: 'added here', runs: runsOf(row), variables: variablesOf(row) });
    const answer = await prompt.ask(`Test ${name}? It runs or calls what is shown. y to test, Enter to skip:`);
    if (answer.trim().toLowerCase() !== 'y') return false;
    try {
      const result = McpCheckResultSchema.parse(
        await deps.client.call(ROUTES.check, { body: { id: checkIdOfItem(row.id) } }),
      );
      deps.out.report(testSentence(result));
      return result.outcome !== 'connected';
    } catch (error) {
      const next =
        codeOf(error) === CHANGED ? (await addedRows(deps.client)).find(one => one.name === name) : undefined;
      deps.out.warn(`${name} does not work: ${messageOf(error)}`);
      if (next === undefined) return true;
      row = next;
    }
  }
}

/** Lists each added server's tools, or says why not in one sentence. Nothing is started without a yes. */
export async function runMcpTest(deps: McpSetupDeps, name: string | undefined): Promise<number> {
  const { prompt, out, bin } = deps;
  if (prompt === undefined) {
    out.warn(`Testing asks before it starts a server, so it needs a terminal. Or test in the app.`);
    return 1;
  }
  const added = await addedRows(deps.client);
  const rows = name === undefined ? added : added.filter(row => row.name === name);
  if (rows.length === 0) {
    out.report(
      name === undefined
        ? `No MCP servers are added yet. Next: \`${bin} onboard mcp import\`.`
        : `No added server is named ${name}.`,
    );
    return name === undefined ? 0 : 1;
  }
  let failed = false;
  for (const row of rows) if (await testOne(deps, prompt, row)) failed = true;
  return failed ? 1 : 0;
}
