import type { RegistryTool } from '../../../../contract/registry-run.ts';

/**
 * ARGUMENTS A REGISTRY RUN REFUSES. They either point the program at other configuration, another registry or another
 * docker host (so the token would go where the account's sites do not say), or write a login of the ferret's own.
 * A refusal names the argument, never anything else. This is a list of the ways found, not a proof: the sentence in
 * docs/secrets.md says what the program itself can still do.
 */
const FLAGS: Readonly<Record<RegistryTool, RegExp>> = {
  npm: /^(?:--userconfig|--globalconfig|--registry|--config|--@[^=]*:registry|--\/\/.*)(?:=|$)/u,
  docker: /^(?:--config|--host|-H|--context|-c|--tlscacert|--tlscert|--tlskey|--tls|--tlsverify)(?:=|$)/u,
};

const COMMANDS: Readonly<Record<RegistryTool, ReadonlySet<string>>> = {
  npm: new Set(['login', 'adduser', 'logout', 'config', 'token', 'set', 'get']),
  docker: new Set(['login', 'logout', 'context', 'config']),
};

/** The first argument that is refused, or `undefined`. */
export function refusedArgument(tool: RegistryTool, args: readonly string[]): string | undefined {
  const first = args.find(arg => !arg.startsWith('-'));
  if (first !== undefined && COMMANDS[tool].has(first)) return first;
  return args.find(arg => FLAGS[tool].test(arg));
}
