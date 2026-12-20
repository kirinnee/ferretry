/** The words and rules of the stored-server section. */
import type { McpStoredServer, McpStoredUsed } from '../../contract/stored.ts';

export const isOn = (server: McpStoredServer): boolean => server.everywhere || server.profiles.length > 0;

export const storedRuns = (server: McpStoredServer): string =>
  server.url ?? [server.command ?? '', ...(server.args ?? [])].join(' ');

export const storedVariables = (server: McpStoredServer): readonly string[] => [
  ...server.env.map(pair => (pair.value === undefined ? `${pair.name} (kept secret)` : `${pair.name}=${pair.value}`)),
  ...server.headers.map(name => `header ${name} (kept secret)`),
];

const NEXT_START = 'Running ferrets get it at their next start.';

export function turnedOnSentence(used: McpStoredUsed): string {
  if (used.held.length > 0) return used.held.join(' ');
  const [only] = used.profiles;
  const who = used.everywhere
    ? 'every ferret'
    : used.profiles.length === 1
      ? only
      : `${String(used.profiles.length)} profiles`;
  return `${used.name} is on for ${who}. ${NEXT_START}`;
}

export function turnedOffSentence(used: McpStoredUsed): string {
  if (used.held.length > 0) return used.held.join(' ');
  return `${used.name} is off. Running ferrets keep it until their next start.`;
}

/** What a link that names a server says when there is no waiting row for it. */
export function linkSentence(name: string, servers: readonly McpStoredServer[]): string | undefined {
  const named = servers.find(server => server.name === name);
  if (named === undefined) return `There is no stored server named ${name}.`;
  return isOn(named) ? `${name} is already on.` : undefined;
}
