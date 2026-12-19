/**
 * Signing in to a PROJECT's MCP server from Ferretry (docs/mcp-scopes.md › Signing in to a project server).
 *
 * WHY THIS EXISTS. A `.mcp.json` server that asks for OAuth was left to the harness to sign in to itself, whose own sign-in
 * sends the browser back to a localhost port on the ferret's machine — a phone, or a laptop reaching a remote box, can never
 * finish it. The sign-in is the components' flow unchanged (docs/mcp-oauth.md), filed under the server's SUBJECT
 * (`mcpProjectSubject`: its name and a digest of its project's root) and the address the project file names, so every
 * worktree of one project shares it and another project's same-named server does not.
 *
 * This file lists the project servers a person may sign in to. HOW A LAUNCH GETS the token — renewed on use, bound as an
 * optional `${secret?:NAME}` reference, written in each harness's own way — is the merged catalog's (`../launch-parts.ts`,
 * `../catalog/`), the same for every harness and only for a server the person approved.
 */
import { posix } from 'node:path';
import { parseMcpProjectSubject } from '../../../contract/index.ts';
import type { McpOAuthServer, McpOAuthServers } from '../oauth/ports.ts';
import { claudeServers, type McpDeclaration } from './declarations.ts';
import { type McpProjectFolders, mcpFolderSubject, mcpProjectKey } from './folders.ts';
import { McpDocumentUnreadable, type McpHarnessDocuments } from './service.ts';

/**
 * The project's own `.mcp.json` remote servers, as sign-in targets — from the very folders the inventory
 * lists them from (`./folders.ts`), so every subject a row offers is one this list holds.
 */
export class ProjectMcpOAuthServers implements McpOAuthServers {
  constructor(
    private readonly folders: McpProjectFolders,
    private readonly documents: McpHarnessDocuments,
  ) {}

  async list(): Promise<readonly McpOAuthServer[]> {
    const servers = new Map<string, McpOAuthServer>();
    for (const folder of await this.folders.list())
      for (const declaration of await remoteServers(this.documents, folder.root)) {
        const component = mcpFolderSubject(folder, declaration.name);
        // The registered project's own file wins over a worktree's copy of it.
        if (!servers.has(component) || folder.root === folder.project)
          servers.set(component, {
            component,
            url: declaration.url,
            auth: 'oauth',
            optional: true,
            origin: { kind: 'repo', name: folder.name ?? posix.basename(folder.project.replace(/\/+$/u, '')) },
            ...(declaration.oauth === undefined ? {} : { client: declaration.oauth }),
          });
      }
    return [...servers.values()];
  }

  /** Why a project subject is not listed, naming the project it was looked for in when there is one. */
  async missing(subject: string): Promise<string | undefined> {
    const parsed = parseMcpProjectSubject(subject);
    if (parsed === null) return undefined;
    const folders = await this.folders.list();
    const project = folders.find(folder => mcpProjectKey(folder.project) === parsed.projectKey)?.project;
    if (project !== undefined)
      return `There is no web MCP server named “${parsed.name}” in ${project.replace(/\/+$/u, '')}/.mcp.json any more. Read the list again.`;
    return `“${parsed.name}” belongs to a project (${parsed.projectKey}) Ferretry does not know on this machine any more: none of the ${folders.length} project, worktree and ferret folders it knows is that project. Read the list again from the ferret it belongs to.`;
  }
}

/** Both kinds of sign-in target, components first: a component name can never be a project subject. */
export const combinedMcpOAuthServers = (...sources: readonly McpOAuthServers[]): McpOAuthServers => ({
  list: async () => (await Promise.all(sources.map(source => source.list()))).flat(),
  missing: async component => {
    for (const source of sources) {
      const reason = await source.missing?.(component);
      if (reason !== undefined) return reason;
    }
    return undefined;
  },
});

type RemoteDeclaration = Extract<McpDeclaration, { readonly url: string }>;

async function remoteServers(documents: McpHarnessDocuments, root: string): Promise<readonly RemoteDeclaration[]> {
  try {
    return claudeServers(await documents.read(`${root.replace(/\/+$/u, '')}/.mcp.json`, 'json')).servers.filter(
      (declaration): declaration is RemoteDeclaration => declaration.transport !== 'stdio',
    );
  } catch (error) {
    if (error instanceof McpDocumentUnreadable) return [];
    throw error;
  }
}
