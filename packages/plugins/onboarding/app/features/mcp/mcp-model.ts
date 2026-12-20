/**
 * What the MCP setup page reads and does, over the routes MCP and Runtimes already serve. It holds no secret and sends
 * none: a pick is a row id and a layer, and the daemon moves the values itself. A yes is always for what is on the screen:
 * the row id and the test id are digests of it, so a server that changed meanwhile is refused and shown again.
 */
import {
  checkIdOfItem,
  McpAdoptedSchema,
  type McpAdoptList,
  McpAdoptListSchema,
  McpCheckResultSchema,
  McpOAuthCompletionSchema,
  McpOAuthConnectionListSchema,
  McpOAuthFlowSchema,
} from '@ferretry/plugin-mcp/contract';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import {
  type McpChoice,
  type McpChoices,
  mcpChoices,
  runsOf,
  testSentence,
  variablesOf,
} from '../../../contract/index.ts';

/** The plugin client, as much of it as this page calls. */
export type McpCall = (route: string, init?: { params?: Record<string, string>; body?: unknown }) => Promise<unknown>;

/** The refusals that another name answers. */
const RENAME_CODES: ReadonlySet<string> = new Set(['mcp_name_taken', 'mcp_secret_taken', 'mcp_name_unusable']);
const CHANGED = 'mcp_adopt_changed';

export interface McpPageData extends McpChoices {
  readonly hasRuntime: boolean;
}

/** Where a picked server goes. */
export interface McpPicked {
  readonly choice: McpChoice;
  /** No profile: every ferret. */
  readonly profiles: readonly string[];
  /** The other name typed after the first was refused. */
  readonly name?: string;
}

export interface McpAddResult {
  readonly key: string;
  readonly ok: boolean;
  /** One sentence about this server. */
  readonly words: string;
  /** Another name may answer the refusal. */
  readonly rename: boolean;
}

export interface McpServerState {
  readonly name: string;
  /** The digest of what is shown for it: what a test starts. */
  readonly id: string;
  readonly runs: string;
  readonly variables: readonly string[];
  readonly signIn: 'needed' | 'done' | 'none';
  /** What the last test said. */
  readonly test?: { readonly ok: boolean; readonly words: string };
  /** It changed after it was shown, so it was not tested. */
  readonly note?: string;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const codeOf = (error: unknown): string => String((error as { readonly code?: unknown } | null)?.code ?? '');

const readList = async (call: McpCall): Promise<McpAdoptList> =>
  McpAdoptListSchema.parse(await call('GET /v1/mcp/servers/adopt'));

/** Both stages list the servers in the same order. */
const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name.localeCompare(right.name);

/** The list and whether any runtime is here. */
export async function readPage(call: McpCall): Promise<McpPageData> {
  const [list, catalog] = await Promise.all([
    readList(call),
    call('GET /v1/runtimes').then(answer => RuntimeCatalogSchema.parse(answer)),
  ]);
  const view = mcpChoices(list);
  // What cannot be added goes last, so the rows that can be ticked come first.
  const choices = [...view.choices].sort(
    (left, right) => Number(left.blocked !== undefined) - Number(right.blocked !== undefined) || byName(left, right),
  );
  return { ...view, choices, hasRuntime: catalog.runtimes.length > 0 };
}

async function adopt(call: McpCall, picked: McpPicked): Promise<string> {
  const personal = picked.profiles.length > 0;
  const done = McpAdoptedSchema.parse(
    await call('POST /v1/mcp/servers/adopt', {
      body: {
        id: picked.choice.adoptId,
        layer: personal ? 'personal' : 'global',
        ...(personal ? { profiles: [...picked.profiles] } : {}),
        ...(picked.name === undefined ? {} : { name: picked.name }),
      },
    }),
  );
  if (done.held.length > 0) return `${done.name} waits for you to confirm: ${done.held.join(' ')}`;
  const where = personal
    ? `the ${done.profiles.join(' and ')} profile${done.profiles.length === 1 ? '' : 's'}`
    : 'every ferret';
  const still = picked.choice.hasKey ? ` Its key is also still in ${picked.choice.where}.` : '';
  return `Added ${done.name} for ${where}.${still}`;
}

/** Adds every picked server, one at a time; one that is refused says why and does not stop the rest. */
export async function addPicked(call: McpCall, picks: readonly McpPicked[]): Promise<readonly McpAddResult[]> {
  const results: McpAddResult[] = [];
  for (const picked of picks) {
    const { key, name } = picked.choice;
    try {
      results.push({ key, ok: true, words: await adopt(call, picked), rename: false });
    } catch (error) {
      const words =
        codeOf(error) === CHANGED
          ? `${name} changed since you looked. Check it again, then add it.`
          : `${name}: ${messageOf(error)}`;
      results.push({ key, ok: false, words, rename: RENAME_CODES.has(codeOf(error)) });
    }
  }
  return results;
}

/** The added servers, what each runs, and which still need a sign-in. */
export async function readServers(call: McpCall): Promise<readonly McpServerState[]> {
  const [list, signIns] = await Promise.all([
    readList(call),
    call('GET /v1/mcp/auth').then(answer => McpOAuthConnectionListSchema.parse(answer).connections),
  ]);
  return list.candidates
    .filter(server => server.from === 'added')
    .map(server => {
      const connection = signIns.find(candidate => candidate.component === server.name);
      return {
        name: server.name,
        id: server.id,
        runs: runsOf(server),
        variables: variablesOf(server),
        signIn: connection === undefined ? 'none' : connection.state === 'signed-in' ? 'done' : 'needed',
      } satisfies McpServerState;
    })
    .sort(byName);
}

/** Tests one added server, as it is shown, and answers what to show for it. */
export async function testServer(call: McpCall, server: McpServerState): Promise<McpServerState> {
  const { note: _note, ...shown } = server;
  try {
    const result = McpCheckResultSchema.parse(
      await call('POST /v1/mcp/check', { body: { id: checkIdOfItem(server.id) } }),
    );
    return {
      ...shown,
      ...(result.outcome === 'needs-sign-in' ? { signIn: 'needed' as const } : {}),
      test: { ok: result.outcome === 'connected', words: testSentence(result) },
    };
  } catch (error) {
    if (codeOf(error) !== CHANGED)
      return { ...shown, test: { ok: false, words: `${server.name} does not work: ${messageOf(error)}` } };
    // Shown as it reads now, untested: testing it takes another yes.
    const now = (await readServers(call)).find(candidate => candidate.name === server.name);
    return { ...(now ?? shown), note: 'It changed since you looked. Check it, then test again.' };
  }
}

/** Starts a sign-in: the address to open, and the flow the pasted address finishes. */
export async function startSignIn(call: McpCall, component: string): Promise<{ url: string; flowId: string }> {
  const flow = McpOAuthFlowSchema.parse(
    await call('POST /v1/mcp/auth/:component', { params: { component }, body: {} }),
  );
  return { url: flow.authorizeUrl, flowId: flow.flowId };
}

export async function finishSignIn(call: McpCall, flowId: string, callback: string): Promise<void> {
  const done = McpOAuthCompletionSchema.parse(
    await call('POST /v1/mcp/auth/flows/:flowId', { params: { flowId }, body: { callback } }),
  );
  if (done.connection.state !== 'signed-in') throw new Error('The sign-in did not finish. Try again.');
}
