/**
 * Approving ONE project server from the ferret's MCP list (owner !A676). Claude Code starts a `.mcp.json` server only
 * once it is approved; this is the person's own approval, one server at a time, never "approve all".
 *
 * The server is named by its inventory id (as a check names it) and the project folder is the one the DAEMON derived for
 * it (a registered project or a live worktree): the client supplies no path. Two steps, so the person approves exactly
 * what they saw:
 *
 * - PREVIEW: what would run (program and arguments, or the address without its query) and the NAMES of the environment
 *   variables and headers it carries (never a value, except the loader variables' and a `headersHelper` command, which
 *   run code and are shown in full), with a digest of the WHOLE raw entry, values included (never shown or returned).
 *   An entry that reads two ways (a command AND a url) or has a type Ferretry does not model is refused, on both steps.
 * - APPROVE: the server is read from `.mcp.json` AGAIN, and refused unless it still hashes to the digest the preview showed.
 *   Only then does the harness plugin add its name to the project's `.claude/settings.local.json` (the file belongs to it).
 *
 * Only Claude Code has this approval (Codex reads no per-project approval at all), and only a server of the project's own
 * file. `disabled` stays disabled: an "Enable" would be a different write and is not offered here.
 */
import { byRecordedHarnessKey } from '@ferretry/core-ferrets/contract';
import type { McpApprovePreview, McpApproved } from '../../../contract/index.ts';
import { sha256Hex } from '../../../contract/index.ts';
import type { McpDeclaration } from './declarations.ts';
import { displayAddress } from './declarations.ts';
import { McpInventoryRefusal, type ResolvedMcpServer } from './service.ts';

/** The harness plugin's write, as MCP needs it (`ClaudeCodeApi.approveProjectServer`). */
export interface McpProjectApprover {
  approveProjectServer?(request: {
    readonly root: string;
    readonly name: string;
  }): Promise<
    { readonly state: 'approved'; readonly changed: boolean } | { readonly state: 'refused'; readonly reason: string }
  >;
}

export interface McpApproveDeps {
  readonly inventory: { resolve(id: string, ferretId?: string): Promise<ResolvedMcpServer> };
  /** The Claude Code plugin as it is right now, or `undefined` when it is off. */
  readonly claude: () => McpProjectApprover | undefined;
  /** Masks what the Vault holds: an argument may carry a key the person stored. */
  readonly redact: (text: string) => Promise<string>;
}

const refuse = (status: 404 | 409, code: string, message: string): never => {
  throw new McpInventoryRefusal(status, code, message);
};

/** The fields a person is shown, before masking; the digest is taken over exactly these. */
interface Shown {
  readonly name: string;
  readonly transport: McpDeclaration['transport'];
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly urlHasQuery?: boolean;
  readonly envNames: readonly string[];
  readonly headerNames: readonly string[];
  readonly headersHelper?: string;
  readonly loaderEnv: readonly { readonly name: string; readonly value: string }[];
}

/** Variables that change how a program loads or what it loads: their values run code, so they are shown. */
const LOADER_ENV =
  /^(?:PATH|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PYTHONWARNINGS|BASH_ENV|ENV|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|BUN_OPTIONS|GCONV_PATH)$|^npm_config_/iu;

/** Control (Cc) and format (Cf: bidi overrides, zero-width) characters: they make what is shown differ from what runs. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;

const MASKED_WARNING =
  'Part of what runs matches a stored secret and is masked; check the .mcp.json file before approving.';

function shown(declaration: McpDeclaration): Shown {
  const stdio = declaration.transport === 'stdio';
  return {
    name: declaration.name,
    transport: declaration.transport,
    ...(stdio
      ? { command: declaration.command, args: declaration.args }
      : {
          url: displayAddress(declaration.url),
          urlHasQuery: /[?#]/u.test(declaration.url),
          ...(declaration.headersHelper === undefined ? {} : { headersHelper: declaration.headersHelper }),
        }),
    envNames: stdio ? Object.keys(declaration.env).sort() : [],
    headerNames: stdio ? [] : Object.keys(declaration.headers).sort(),
    loaderEnv: stdio
      ? Object.entries(declaration.env)
          .filter(([key]) => LOADER_ENV.test(key))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, value]) => ({ name: key, value }))
      : [],
  };
}

/** JSON with every object's keys sorted, recursively: the same entry always spells the same. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null)
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

/** A SHA-256 over the WHOLE entry as read from `.mcp.json`, values included: it is never displayed or returned. */
const digestOf = (declaration: McpDeclaration): string => sha256Hex(canonical(declaration.raw ?? null));

export class McpProjectApproval {
  constructor(private readonly deps: McpApproveDeps) {}

  async preview(ferretId: string, id: string): Promise<McpApprovePreview> {
    const { declaration, root } = await this.#target(ferretId, id);
    const fields = shown(declaration);
    const mask = this.deps.redact;
    const command = fields.command === undefined ? undefined : await mask(fields.command);
    const args = fields.args === undefined ? undefined : await Promise.all(fields.args.map(mask));
    const headersHelper = fields.headersHelper === undefined ? undefined : await mask(fields.headersHelper);
    const loaderEnv = await Promise.all(
      fields.loaderEnv.map(async pair => ({ name: pair.name, value: await mask(pair.value) })),
    );
    // Masking changed something that RUNS: the person must know what they read is not the whole text.
    const masked =
      command !== fields.command ||
      headersHelper !== fields.headersHelper ||
      (args ?? []).some((arg, index) => arg !== fields.args?.[index]) ||
      loaderEnv.some((pair, index) => pair.value !== fields.loaderEnv[index]?.value);
    return {
      ...fields,
      ...(command === undefined ? {} : { command }),
      ...(args === undefined ? {} : { args }),
      ...(headersHelper === undefined ? {} : { headersHelper }),
      loaderEnv,
      ...(masked ? { warning: MASKED_WARNING } : {}),
      root,
      digest: digestOf(declaration),
    };
  }

  async approve(ferretId: string, id: string, digest: string): Promise<McpApproved> {
    const { declaration, root, server } = await this.#target(ferretId, id);
    // Somebody turned it off (in a settings document this plugin may not write): a deny wins, so one key could not approve it.
    if (server.runtimes.some(use => use.approval === 'disabled'))
      return refuse(
        409,
        'mcp_approve_disabled',
        `“${declaration.name}” is turned off for this project (disabledMcpjsonServers), so it is not approved here. Remove it from that list to use it.`,
      );
    if (digestOf(declaration) !== digest)
      return refuse(
        409,
        'mcp_approve_changed',
        `The “${declaration.name}” entry in .mcp.json changed since you looked at it. Read it again, then approve what it says now.`,
      );
    const approver = this.deps.claude();
    if (approver?.approveProjectServer === undefined)
      return refuse(409, 'mcp_approve_unavailable', 'Claude Code is not answering, so nothing was approved.');
    const done = await approver.approveProjectServer({ root, name: declaration.name });
    if (done.state === 'refused') return refuse(409, 'mcp_approve_refused', done.reason);
    // Where it stands now: the same read the list uses, so the button never claims more than Claude Code will do.
    const after = await this.deps.inventory.resolve(id, ferretId);
    const uses = after.runtimes;
    const approved = uses.some(use => use.approval === 'approved');
    const waiting = !approved && uses.some(use => use.awaitingTrust === true);
    return {
      name: declaration.name,
      approval: approved ? 'approved' : uses.some(use => use.approval === 'disabled') ? 'disabled' : 'pending',
      awaitingTrust: waiting,
      changed: done.changed,
    };
  }

  /** The one project server of Claude Code this id names, and the project folder the daemon found for it. */
  async #target(ferretId: string, id: string) {
    const server = await this.deps.inventory.resolve(id, ferretId);
    const declaration = server.declaration;
    if (server.scope !== 'project' || declaration === null || server.project === undefined)
      return refuse(409, 'mcp_approve_not_project', 'Only a server from the project’s own .mcp.json is approved here.');
    if (!byRecordedHarnessKey(server.harness, { claude: () => true, codex: () => false }))
      return refuse(409, 'mcp_approve_harness', 'Only Claude Code asks to approve a project’s servers.');
    // What Claude Code would start must be what the person is shown: an entry that reads two ways, or in a shape
    // Ferretry does not model, is refused (on the preview as well), never guessed at.
    if (declaration.unapprovable !== undefined) return refuse(409, 'mcp_approve_ambiguous', declaration.unapprovable);
    // Claude Code rejects these in managed entries too: they let what is shown differ from what runs.
    const fields = shown(declaration);
    const texts = [
      fields.command ?? '',
      ...(fields.args ?? []),
      fields.headersHelper ?? '',
      ...fields.loaderEnv.map(pair => pair.value),
    ];
    if (texts.some(text => INVISIBLE.test(text)))
      return refuse(
        409,
        'mcp_approve_ambiguous',
        `“${declaration.name}” has a control or invisible character in its command, arguments, headers command or a loader variable, so what is shown could differ from what runs. Nothing was approved: fix the entry in .mcp.json first.`,
      );
    return { server, declaration, root: server.project.root };
  }
}
