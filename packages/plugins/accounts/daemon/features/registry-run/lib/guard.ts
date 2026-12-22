import type { RegistryTool } from '../../../../contract/registry-run.ts';

/** The authenticated phase accepts prepared tarballs and two registry queries. Everything else fails closed. */
export function refusedArgument(
  tool: RegistryTool,
  args: readonly string[],
  registry = 'index.docker.io',
): string | undefined {
  if (tool === 'docker') return refusedDockerArgument(args, registry);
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

/** The names Docker Hub is written under in an image reference. */
const HUB_HOSTS = new Set(['docker.io', 'index.docker.io', 'registry-1.docker.io']);
const IMAGE =
  /^[a-z0-9][a-z0-9._-]*(?::[0-9]{1,5})?(?:\/[a-z0-9][a-z0-9._-]*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/u;
const PLATFORM = /^[a-z0-9]+\/[a-z0-9]+(?:\/[a-z0-9]+)?$/u;

/** The registry host an image reference names: its first part when that part looks like a host, else Docker Hub. */
export function imageRegistry(ref: string): string {
  const first = ref.split('/')[0] as string;
  const isHost = ref.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
  return isHost ? first : 'docker.io';
}

/**
 * `push <ref>` and `pull <ref>` (with `--quiet`, and `--platform os/arch` for a pull) are the only authenticated docker
 * steps. The reference must name the approved registry; every host, context, config, TLS and plugin spelling, `login` and
 * `--all-tags` are refused by never being listed. Answers the first thing refused, or `undefined`.
 */
function refusedDockerArgument(args: readonly string[], registry: string): string | undefined {
  const [command, ...rest] = args;
  if (command !== 'push' && command !== 'pull') return command ?? '(missing command)';
  let ref: string | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === '--quiet' || arg === '-q') {
      if (seen.has('quiet')) return arg;
      seen.add('quiet');
    } else if (arg === '--platform' && command === 'pull') {
      const value = rest[++index];
      if (seen.has('platform') || value === undefined || !PLATFORM.test(value)) return arg;
      seen.add('platform');
    } else if (arg.startsWith('-') || ref !== undefined) return arg;
    else ref = arg;
  }
  if (ref === undefined || ref.length > 255 || !IMAGE.test(ref) || ref.includes('..'))
    return ref ?? '(an image reference is required)';
  const host = imageRegistry(ref);
  const hub = registry === 'index.docker.io';
  return (hub ? HUB_HOSTS.has(host) : host === registry) ? undefined : ref;
}
