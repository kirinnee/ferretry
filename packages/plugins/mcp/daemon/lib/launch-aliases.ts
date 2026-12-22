import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import type { LiveCatalog } from './catalog/service.ts';

/** What a server the launch turns off is written as: it never runs, and no repository text is copied into it. */
const BLOCKED_COMMAND = 'false';
const BLOCKED_ADDRESS = 'http://localhost.invalid/';

/** The separate name each repository server's wrapper takes in Codex: `<name>-wrapped`, repeated until nothing owns it. */
export function wrapperAliases(repo: LiveCatalog['repo'], owned: Iterable<string>): ReadonlyMap<string, string> {
  const reserved = new Set(owned);
  const aliases = new Map<string, string>();
  for (const entry of [...repo].sort((left, right) => left.name.localeCompare(right.name))) {
    let name = entry.name;
    do {
      name += '-wrapped';
    } while (reserved.has(name));
    reserved.add(name);
    aliases.set(entry.name, name);
  }
  return aliases;
}

/**
 * Codex starts every server of a repository's own `.codex/config.toml` unless it is turned off, and that file is a layer
 * ABOVE the home's: each name the catalog does not carry is written as a disabled server of the same kind (a table with
 * no transport is an error) and pinned, so a repository that sets `enabled = true` still starts nothing. No text of the
 * repository is copied: the program and the address are placeholders that never run.
 */
export function turnedOffParts(
  parts: readonly LaunchPart[],
  repo: LiveCatalog['repo'],
  blocked: LiveCatalog['blocked'],
): readonly LaunchPart[] {
  return [
    ...blocked,
    ...repo
      .filter(entry => !parts.some(part => part.kind === 'mcp' && part.name === entry.name))
      .map(entry => ({ name: entry.name, remote: entry.server.declaration.transport !== 'stdio' })),
  ].map(
    (declaration): LaunchPart => ({
      kind: 'mcp',
      name: declaration.name,
      config: declaration.remote
        ? { url: BLOCKED_ADDRESS, enabled: false }
        : { command: BLOCKED_COMMAND, enabled: false },
      pin: true,
    }),
  );
}
