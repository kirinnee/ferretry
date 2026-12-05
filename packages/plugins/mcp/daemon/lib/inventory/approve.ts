/**
 * Approving ONE project server from the ferret's MCP list (owner !A676). Claude Code starts a `.mcp.json` server only
 * once it is approved; this is the person's own approval, one server at a time, never "approve all".
 *
 * The server is named by its inventory id (as a check names it) and the project folder is the one the DAEMON derived for
 * it (a registered project or a live worktree): the client supplies no path. Two steps, so the person approves exactly
 * what they saw:
 *
 * - PREVIEW: what would run (program and arguments, or the address without its query) and the NAMES of the environment
 *   variables and headers it carries, never a value, with a digest of exactly those fields.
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
}

function shown(declaration: McpDeclaration): Shown {
  const stdio = declaration.transport === 'stdio';
  return {
    name: declaration.name,
    transport: declaration.transport,
    ...(stdio
      ? { command: declaration.command, args: declaration.args }
      : { url: displayAddress(declaration.url), urlHasQuery: /[?#]/u.test(declaration.url) }),
    envNames: stdio ? Object.keys(declaration.env).sort() : [],
    headerNames: stdio ? [] : Object.keys(declaration.headers).sort(),
  };
}

const digestOf = (fields: Shown): string => sha256Hex(JSON.stringify(fields));

export class McpProjectApproval {
  constructor(private readonly deps: McpApproveDeps) {}

  async preview(ferretId: string, id: string): Promise<McpApprovePreview> {
    const { declaration, root } = await this.#target(ferretId, id);
    const fields = shown(declaration);
    const mask = this.deps.redact;
    return {
      ...fields,
      ...(fields.command === undefined ? {} : { command: await mask(fields.command) }),
      ...(fields.args === undefined ? {} : { args: await Promise.all(fields.args.map(mask)) }),
      root,
      digest: digestOf(fields),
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
    if (digestOf(shown(declaration)) !== digest)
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
    return { server, declaration, root: server.project.root };
  }
}
