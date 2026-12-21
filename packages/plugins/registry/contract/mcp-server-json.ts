/**
 * THE OFFICIAL MCP REGISTRY'S `server.json`, READ AS ONE EXACT MCP SETUP, and nothing else: a pure interpretation of
 * outside text that two plugins share (the official list's exact-version reader, and a marketplace site's reader).
 * The format is the registry's own: https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json
 * (the answer of `GET /v0.1/servers` wraps each `server` with `_meta`). Whatever this cannot express EXACTLY it refuses
 * with a sentence; it never guesses a command, never fills a suggestion in, and never carries a value that is a secret.
 */
import { z } from 'zod';
import {
  HIDDEN_IN_LINE,
  holdsCredential,
  RegistryMcpSetupSchema,
  type RegistryMcpSetup,
} from './wire/shared-registry.ts';
import type { RegistryReviewEntry } from './wire/shared-registry-review.ts';

const text = z.string().max(4096);
const Input = z.object({
  value: text.optional(),
  default: text.optional(),
  placeholder: text.optional(),
  isRequired: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  variables: z.record(z.string(), z.unknown()).optional(),
});
const Argument = Input.extend({ type: z.enum(['named', 'positional']), name: text.optional() });
const Package = z.object({
  registryType: text,
  identifier: text,
  version: text.optional(),
  registryBaseUrl: text.optional(),
  runtimeHint: text.optional(),
  fileSha256: text.optional(),
  transport: z.object({ type: text }),
  runtimeArguments: z.array(Argument).max(64).default([]),
  packageArguments: z.array(Argument).max(64).default([]),
  environmentVariables: z
    .array(Input.extend({ name: text }))
    .max(64)
    .default([]),
});
/** The `server` object of one entry. */
export const ServerJsonSchema = z.object({
  name: z
    .string()
    .regex(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u)
    .max(200),
  version: z.string().min(1).max(64),
  packages: z.array(Package).max(16).default([]),
  remotes: z
    .array(
      z.object({
        type: text,
        url: text,
        headers: z.array(z.unknown()).max(64).default([]),
        variables: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(16)
    .default([]),
});
export type ServerJson = z.infer<typeof ServerJsonSchema>;

class CannotExpress extends Error {}
const no = (sentence: string): never => {
  throw new CannotExpress(sentence);
};
const exact = (version: string): boolean =>
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z.-]+)?$/u.test(version);
const hasVariables = (input: z.infer<typeof Input>): boolean =>
  Object.keys(input.variables ?? {}).length > 0 || /[{}]/u.test(input.value ?? '');

function packageSetup(pkg: z.infer<typeof Package>, review: RegistryReviewEntry[]): RegistryMcpSetup {
  if (pkg.transport.type !== 'stdio' || pkg.fileSha256 !== undefined || pkg.runtimeArguments.length > 0)
    return no(
      'This entry needs a transport, integrity check or runtime arguments that this setup cannot express exactly.',
    );
  const version = pkg.version;
  if (version === undefined || !exact(version))
    return no('This package does not name an exact supported version, so it cannot be installed.');
  const id = pkg.identifier;
  let command: string;
  let args: string[];
  if (pkg.registryType === 'npm' && /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/u.test(id)) {
    if (pkg.registryBaseUrl !== undefined && pkg.registryBaseUrl !== 'https://registry.npmjs.org')
      return no('This npm package uses another registry that this setup cannot express exactly.');
    command = 'npx';
    args = ['-y', `${id}@${version}`];
  } else if (pkg.registryType === 'pypi' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id)) {
    if (pkg.registryBaseUrl !== undefined && pkg.registryBaseUrl !== 'https://pypi.org')
      return no('This Python package uses another registry that this setup cannot express exactly.');
    command = 'uvx';
    args = [`${id}==${version}`];
  } else if (
    pkg.registryType === 'oci' &&
    /^(?:[a-z0-9]+(?:[._-][a-z0-9]+)*\/)+[a-z0-9]+(?:[._-][a-z0-9]+)*$/u.test(id)
  ) {
    if (pkg.registryBaseUrl !== undefined && pkg.registryBaseUrl !== 'https://docker.io')
      return no('This container uses another registry that this setup cannot express exactly.');
    command = 'docker';
    review.push({
      label: 'Container version',
      text: 'The owner of this container can change what this version holds later.',
      document: false,
    });
    args = ['run', '--rm', '-i'];
    for (const env of pkg.environmentVariables) args.push('-e', env.name);
    args.push(`${id}:${version}`);
  } else return no('This package cannot be expressed as one exact npx, uvx or docker setup.');
  if (pkg.runtimeHint !== undefined && pkg.runtimeHint !== command)
    return no('This entry asks for a different runtime that this setup cannot express exactly.');
  for (const arg of pkg.packageArguments) {
    if (arg.value === undefined || arg.isSecret === true || hasVariables(arg))
      return no('This entry needs an argument supplied by the person that this setup cannot express exactly.');
    if (arg.type === 'named') {
      if (arg.name === undefined || !/^--?[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(arg.name))
        return no('This entry has a named argument that this setup cannot express exactly.');
      args.push(`${arg.name}=${arg.value}`);
    } else args.push(arg.value);
  }
  const env: Record<string, string> = {};
  for (const input of pkg.environmentVariables) {
    if (!/^[A-Z_][A-Z0-9_]*$/u.test(input.name) || Object.hasOwn(env, input.name) || hasVariables(input))
      return no('This entry has environment variables that this setup cannot express exactly.');
    if (input.isSecret === true && input.value !== undefined)
      return no('This entry contains a secret value instead of a placeholder, so it cannot be installed.');
    env[input.name] = input.value ?? `\${secret:${input.name}}`;
    const suggested = input.isSecret === true ? undefined : (input.default ?? input.placeholder);
    if (suggested !== undefined) {
      const unsafe = HIDDEN_IN_LINE.test(suggested) || holdsCredential(suggested);
      review.push({
        label: `${input.name} suggestion${unsafe ? '' : ' · Shown only. Never filled in for you.'}`,
        text: unsafe ? 'A suggestion was left out because it holds hidden characters or looks like a key.' : suggested,
        document: false,
      });
    }
  }
  return { transport: 'command', command, args, env };
}

/** What one `server` object says, as one exact setup with the review lines it needs; or why it cannot be expressed. */
export type ServerJsonSetup =
  | { readonly kind: 'setup'; readonly setup: RegistryMcpSetup; readonly review: readonly RegistryReviewEntry[] }
  | { readonly kind: 'cannot-express'; readonly sentence: string };

export function serverJsonSetup(server: ServerJson): ServerJsonSetup {
  try {
    const review: RegistryReviewEntry[] = [];
    let setup: RegistryMcpSetup;
    if (server.packages.length + server.remotes.length !== 1)
      return no('This entry offers several setups or none, so one cannot be chosen for you.');
    const remote = server.remotes[0];
    if (remote !== undefined) {
      if (
        !['sse', 'streamable-http'].includes(remote.type) ||
        remote.headers.length > 0 ||
        Object.keys(remote.variables ?? {}).length > 0 ||
        /[{}]/u.test(remote.url)
      )
        return no('This remote needs headers, variables or a transport that this setup cannot express exactly.');
      setup = { transport: 'url', url: remote.url };
    } else setup = packageSetup(server.packages[0] as z.infer<typeof Package>, review);
    const checked = RegistryMcpSetupSchema.safeParse(setup);
    if (!checked.success)
      return no('This entry contains a command, address or credential that a public setup cannot carry.');
    return { kind: 'setup', setup: checked.data, review };
  } catch (error) {
    return {
      kind: 'cannot-express',
      sentence: error instanceof CannotExpress ? error.message : 'This entry cannot be read as one ordinary MCP setup.',
    };
  }
}
