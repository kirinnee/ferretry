import { LaunchPartsRefusal } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { neutralConfig, neutralPath } from './neutral-launch.ts';
import { repoConfig } from './repo-config.ts';
import type { LiveCatalog } from './service.ts';

/**
 * What the neutral launch needs from the machine (docs/mcp-scopes.md › The neutral launch): the empty folder a riding server is
 * started in (one per server definition, `key`), the person's real home, the daemon's PATH, and the kernel's neutral-launch
 * facts (the absolute `env` and the daemon's own ordinary variables, `kernel.hostFacts.neutralLaunch()`) and platform. Every value
 * is the daemon's own, decided before the harness starts the entry. Absent, or a machine with no `env`: a launch that holds a
 * riding stdio server is refused, never written with the checkout as its folder.
 */
export interface NeutralMachine {
  folder(key: string): Promise<string>;
  home(): string;
  path(): string | undefined;
  facts(): Promise<{ readonly envProgram?: string; readonly ordinary: Readonly<Record<string, string>> }>;
  platform(): string;
}

/** One repository server as the harness's document takes it: a riding program is started in the neutral folder, anything else as it reads. */
export async function repoEntry(
  entry: LiveCatalog['repo'][number],
  format: 'json' | 'toml' | undefined,
  neutral: NeutralMachine | undefined,
  told: Readonly<Record<string, string>> = {},
): Promise<JsonValue> {
  const declaration = entry.server.declaration;
  if (!entry.neutral || declaration.transport !== 'stdio') return repoConfig(declaration, format);
  // Both refusals are fixed sentences: the server's name is read from the repository's file, so it is not quoted.
  if (neutral === undefined)
    throw new LaunchPartsRefusal(
      'An MCP server of this repository would be started in an empty folder Ferretry keeps, and this machine cannot make one, so the launch was not started.',
    );
  const facts = await neutral.facts();
  if (facts.envProgram === undefined)
    throw new LaunchPartsRefusal(
      'An MCP server of this repository would be started through `env`, and this machine has none at /usr/bin/env or /bin/env, so the launch was not started.',
    );
  return neutralConfig(declaration, format, {
    folder: await neutral.folder(entry.server.digest.slice(0, 32)),
    env: facts.envProgram,
    home: neutral.home(),
    path: neutralPath(neutral.path(), entry.places),
    passed: facts.ordinary,
    told,
    platform: neutral.platform(),
  });
}
