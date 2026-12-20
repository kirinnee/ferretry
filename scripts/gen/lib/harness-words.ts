import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Workspace } from './workspace.ts';

/**
 * Where the command words of Runtimes' own harnesses live (`claude`, `codex`): `fy machine install --help` names them. The
 * `fy` shell reaches no plugin by hand (`shell-plugin-ratchet`), so the generator reads them here and writes them into
 * `packages/cli/src/generated/commands.ts` as data. A workspace without the file (a fixture) has none.
 */
const HARNESS_WORDS = { plugin: 'runtimes', file: 'contract/harness-words.ts' } as const;

export async function harnessCommandWords(ws: Workspace): Promise<readonly string[]> {
  const pkg = ws.byId(HARNESS_WORDS.plugin);
  const file = pkg === undefined ? undefined : join(pkg.dir, HARNESS_WORDS.file);
  if (file === undefined || !existsSync(file)) return [];
  const words = (await import(pathToFileURL(file).href)) as {
    readonly supportedHarnessKeys: () => readonly string[];
    readonly harnessWords: (key: string) => { readonly commandWord?: string } | undefined;
  };
  return words.supportedHarnessKeys().map(key => words.harnessWords(key)?.commandWord ?? key);
}
