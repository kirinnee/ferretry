import type { RegistryTool } from '../../../../contract/registry-run.ts';

/** The authenticated phase accepts prepared tarballs and two registry queries. Everything else fails closed. */
export function refusedArgument(tool: RegistryTool, args: readonly string[]): string | undefined {
  if (tool === 'docker') return 'docker';
  const [command, ...rest] = args;
  if (command === 'whoami' || command === 'ping') return rest.find(arg => arg !== '--json');
  if (command !== 'publish') return command ?? '(missing command)';
  const archive = rest[0];
  if (archive === undefined || !/^\/[^\r\n\0]*\.tgz$/u.test(archive)) return archive ?? '(prepared .tgz required)';
  const seen = new Set<string>();
  for (let index = 1; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (seen.has(arg)) return arg;
    seen.add(arg);
    if (arg === '--json' || arg === '--dry-run') continue;
    if (arg !== '--tag' && arg !== '--access') return arg;
    const value = rest[++index];
    if (value === undefined) return arg;
    if (arg === '--access' ? value !== 'public' && value !== 'restricted' : !/^[a-zA-Z][a-zA-Z0-9._-]*$/u.test(value))
      return arg;
  }
  return undefined;
}
