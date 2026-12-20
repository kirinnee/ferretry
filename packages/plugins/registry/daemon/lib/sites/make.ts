/**
 * MAKING A SITE: this registry's MCP items as static files in the official MCP registry format, plus the signed export
 * beside it. Pure: a signed registry file in, the files (every byte of them) and what could not be carried out. Nothing is
 * written, nothing is uploaded, and no value of a secret exists to be included: a setup holds only `${secret:NAME}`.
 *
 * - `v0.1/servers` is the official list answer: `{ "servers": [{ "server": … }], "metadata": { "count": n } }`, the exact path
 *   other tools ask the official registry for, with no ending. Each item is one `server`, in the schema
 *   https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json (an npm, PyPI or OCI package at an exact
 *   version, or a remote). Per-server pages (`/servers/<name>/versions`) are not made.
 * - Every server is read BACK through the same interpreter a reader uses and must give the setup it came from. One that does
 *   not is left out, by name, with the reason; it is still in the signed file.
 * - Skills (and every other kind) have no place in the MCP format: the signed file carries them.
 */
import {
  type MakeSitePreview,
  type RegistryMcpSetup,
  type SiteFile,
  type SiteLeftOut,
  SITE_LEDGER_FILE,
  SITE_LIST_FILE,
  SITE_README_FILE,
  SITE_SIGNED_FILE,
  ServerJsonSchema,
  serverJsonSetup,
  siteLedgerText,
} from '../../../contract/index.ts';
import { canonicalJson } from '@ferretry/std';
import type { SharedRegistryFile } from '../boundary.ts';

export const SERVER_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';
const EXACT = '(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\\+[0-9A-Za-z.-]+)?)';
const NPM = new RegExp(`^((?:@[a-z0-9._-]+/)?[a-z0-9][a-z0-9._-]*)@${EXACT}$`, 'u');
const PYPI = new RegExp(`^([A-Za-z0-9][A-Za-z0-9._-]*)==${EXACT}$`, 'u');
const OCI = new RegExp(`^((?:[a-z0-9]+(?:[._-][a-z0-9]+)*/)+[a-z0-9]+(?:[._-][a-z0-9]+)*):${EXACT}$`, 'u');
const SECRET = /^\$\{secret:([A-Za-z_][A-Za-z0-9_]*)\}$/u;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/u;
const DESCRIPTION_MAX = 100;

class LeftOut extends Error {}
const no = (reason: string): never => {
  throw new LeftOut(reason);
};

type Json = Record<string, unknown>;

const positional = (args: readonly string[]): Json[] => args.map(value => ({ type: 'positional', value }));

function environment(env: Readonly<Record<string, string>>): Json[] {
  return Object.entries(env).map(([name, value]) => {
    if (!ENV_NAME.test(name)) return no(`The variable ${name} has a name the standard format cannot hold.`);
    const secret = SECRET.exec(value);
    if (secret !== null) {
      if (secret[1] !== name)
        return no(`${name} uses a secret with another name, and the standard format names a secret like its variable.`);
      return { name, isRequired: true, isSecret: true };
    }
    return { name, value };
  });
}

function packageOf(setup: Extract<RegistryMcpSetup, { transport: 'command' }>): Json {
  const { command, args, env } = setup;
  if (command === 'npx' && args[0] === '-y') {
    const match = NPM.exec(args[1] ?? '');
    if (match !== null)
      return {
        registryType: 'npm',
        identifier: match[1],
        version: match[2],
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
        packageArguments: positional(args.slice(2)),
        environmentVariables: environment(env),
      };
  }
  if (command === 'uvx') {
    const match = PYPI.exec(args[0] ?? '');
    if (match !== null)
      return {
        registryType: 'pypi',
        identifier: match[1],
        version: match[2],
        runtimeHint: 'uvx',
        transport: { type: 'stdio' },
        packageArguments: positional(args.slice(1)),
        environmentVariables: environment(env),
      };
  }
  if (command === 'docker' && args[0] === 'run' && args[1] === '--rm' && args[2] === '-i') {
    const names = Object.keys(env);
    const flags = names.flatMap(name => ['-e', name]);
    const given = args.slice(3, 3 + flags.length);
    const match = OCI.exec(args[3 + flags.length] ?? '');
    if (match !== null && given.join('\u0000') === flags.join('\u0000'))
      return {
        registryType: 'oci',
        identifier: match[1],
        version: match[2],
        runtimeHint: 'docker',
        transport: { type: 'stdio' },
        packageArguments: positional(args.slice(4 + flags.length)),
        environmentVariables: environment(env),
      };
  }
  return no(
    'This setup is a command the standard format has no package for (it names an exact npm, PyPI or OCI version).',
  );
}

function serverOf(setup: RegistryMcpSetup): { packages?: Json[]; remotes?: Json[] } {
  if (setup.transport === 'url') {
    if (setup.auth !== undefined || setup.oauth !== undefined)
      return no('This server signs in with OAuth, which the standard format cannot say.');
    return { remotes: [{ type: 'streamable-http', url: setup.url }] };
  }
  return { packages: [packageOf(setup)] };
}

const describe = (summary: string): string => {
  const points = [...summary];
  return points.length <= DESCRIPTION_MAX ? summary : `${points.slice(0, DESCRIPTION_MAX - 1).join('')}…`;
};

const same = (a: unknown, b: unknown): boolean => {
  const [x, y] = [canonicalJson(a), canonicalJson(b)];
  return x.ok && y.ok && x.text === y.text;
};

const README = (namespace: string, servers: number): string =>
  `# MCP servers, in the standard registry format

This folder was made by Ferretry. It lists ${String(servers)} MCP server${servers === 1 ? '' : 's'} under \`${namespace}/\`.

- \`v0.1/servers\` is the official MCP registry list answer. Other tools read it at that exact address.
- \`ferretry-registry.json\` is the same registry as a signed file, and it carries skills too. Ferretry can install from it.
- Per-server pages (\`/servers/<name>/versions\`) are not here.

To use it: put this folder on a static host, then paste its address into Ferretry (Registries, Add a registry, Marketplace site).
`;

export interface MadeSite {
  readonly preview: Omit<MakeSitePreview, 'registryId'>;
}

/** The files of a site for `file`'s MCP items. `namespace` is validated by the caller. */
export async function makeSite(file: SharedRegistryFile, namespace: string): Promise<MadeSite['preview']> {
  const servers: Json[] = [];
  const leftOut: SiteLeftOut[] = [];
  let other = 0;
  for (const item of file.items) {
    if (item.kind !== 'mcp') {
      other += 1;
      continue;
    }
    try {
      const server: Json = {
        $schema: SERVER_SCHEMA,
        name: `${namespace}/${item.name}`,
        description: describe(item.summary),
        version: `${String(item.itemVersion)}.0.0`,
        ...serverOf(item.mcp),
      };
      if (server.name !== undefined && String(server.name).length > 200)
        return no('The name is longer than 200 characters.');
      const parsed = ServerJsonSchema.safeParse(server);
      const back = parsed.success ? serverJsonSetup(parsed.data) : undefined;
      if (back?.kind !== 'setup' || !same(back.setup, item.mcp))
        return no('This server would not read back as the same setup, so it is not listed.');
      servers.push(server);
    } catch (error) {
      if (!(error instanceof LeftOut)) throw error;
      leftOut.push({ name: item.name, kind: item.kind, reason: error.message });
    }
  }
  const files: SiteFile[] = [
    {
      path: SITE_LIST_FILE,
      text: `${JSON.stringify({ servers: servers.map(server => ({ server })), metadata: { count: servers.length } }, null, 2)}\n`,
    },
    { path: SITE_SIGNED_FILE, text: `${JSON.stringify(file, null, 2)}\n` },
    { path: SITE_README_FILE, text: README(namespace, servers.length) },
  ];
  files.push({ path: SITE_LEDGER_FILE, text: await siteLedgerText(files) });
  return { namespace, files, leftOut, servers: servers.length, carriedOnlyBySignedFile: other };
}
