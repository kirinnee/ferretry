/**
 * Writes `daemon/lib/built-ins.json`: what Logins' shipped model catalogs and endpoint presets parse to, so the daemon
 * imports the values as data and parses no YAML on boot (`daemon/lib/built-ins.ts` says why it is not a Bun macro).
 *
 *   bun run scripts/built-ins.ts           writes the file (then formats it with biome when biome is on PATH)
 *   bun run scripts/built-ins.ts --check   writes nothing; exits 1 when the file is not what the YAML parses to now
 *
 * The check compares parsed VALUES, never bytes, so a formatter's line breaks never make it stale.
 * Run it after changing anything under `daemon/data/models/` or `daemon/data/endpoints/`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { clearYamlLogSwitches } from '@ferretry/std/yaml';
import type { BuiltIns } from '../daemon/lib/built-ins.ts';
import { builtInModelCatalogs } from '../daemon/lib/catalog/catalog.ts';
import { builtInPresets } from '../daemon/lib/presets/catalog.ts';

const BUILT_INS_FILE = resolve(import.meta.dir, '..', 'daemon', 'lib', 'built-ins.json');
const ENV_NAMES_FILE = resolve(import.meta.dir, '..', 'contract', 'preset-env-names.json');
const SHIPPED_VIEWS_FILE = resolve(import.meta.dir, '..', 'contract', 'testing', 'shipped-model-catalogs.json');

/** What the shipped YAML parses to NOW: the value the file must hold. Parses every file. */
export function parsedBuiltIns(): BuiltIns {
  return { models: builtInModelCatalogs(), presets: builtInPresets() };
}

/** The file's text for these values: two-space JSON, one trailing newline. */
export function builtInsText(values: BuiltIns): string {
  return `${JSON.stringify(values, null, 2)}\n`;
}

/**
 * The variable names the presets declare, then the `PREFIX_*` families their `detect.variables` name, sorted, each once:
 * the one list `permissions.cliEnvReads` is built from (`contract/preset-env-names.ts`), so `fy login add --from-env`
 * may read exactly these shell variables and these families (a provider the shell tells only through `ZAI_*`).
 */
export function presetEnvNames(presets: BuiltIns['presets']): readonly string[] {
  const names = presets
    .flatMap(preset => [preset, ...Object.values(preset.halves)])
    .flatMap(from => Object.keys(from?.env ?? {}));
  const families = presets.flatMap(preset => (preset.detect?.variables ?? []).filter(name => name.endsWith('_*')));
  return [...new Set([...names, ...families])].sort();
}

/**
 * The shipped model catalogs in the shape a consumer's picker reads (id, label, each CLI's models with the value a CLI is
 * handed, tier, efforts and window): the real lists for OTHER packages' tests, which reach Logins only through
 * `contract/testing` (`SHIPPED_MODEL_CATALOGS`).
 */
export function shippedCatalogViews(models: BuiltIns['models']) {
  const entry = (
    model: BuiltIns['models'][string]['claude'] extends infer H ? NonNullable<H>['models'][number] : never,
  ) => ({
    id: `${model.id}${model.suffix ?? ''}`,
    label: model.label,
    tier: model.tier,
    efforts: [...model.efforts],
    ...(model.context === undefined ? {} : { context: model.context }),
  });
  return Object.entries(models).map(([id, catalog]) => ({
    id,
    label: catalog.label,
    ...(catalog.claude === undefined ? {} : { claude: catalog.claude.models.map(entry) }),
    ...(catalog.codex === undefined ? {} : { codex: catalog.codex.models.map(entry) }),
  }));
}

/** Whether `file` holds `expected` (values, not formatting); an unreadable or unparseable file does not. */
function holds(file: string, expected: unknown): boolean {
  try {
    return Bun.deepEquals(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(expected)), true);
  } catch {
    return false;
  }
}

/** Whether both files on disk hold exactly what the shipped YAML parses to now (values, not formatting). */
export function builtInsFresh(
  file: string = BUILT_INS_FILE,
  namesFile: string = ENV_NAMES_FILE,
  viewsFile: string = SHIPPED_VIEWS_FILE,
): boolean {
  const parsed = parsedBuiltIns();
  return (
    holds(file, parsed) &&
    holds(namesFile, presetEnvNames(parsed.presets)) &&
    holds(viewsFile, shippedCatalogViews(parsed.models))
  );
}

if (import.meta.main) {
  // An entry point: the yaml library prints every token it parses when either switch is set.
  clearYamlLogSwitches();
  if (process.argv.includes('--check')) {
    if (builtInsFresh()) {
      console.log('✅ built-ins-fresh');
      process.exit(0);
    }
    console.error(
      '❌ built-ins-fresh · packages/plugins/logins/daemon/lib/built-ins.json: differs from what the shipped YAML ' +
        'parses to; run `bun run packages/plugins/logins/scripts/built-ins.ts`',
    );
    process.exit(1);
  }
  const parsed = parsedBuiltIns();
  writeFileSync(BUILT_INS_FILE, builtInsText(parsed));
  writeFileSync(ENV_NAMES_FILE, `${JSON.stringify(presetEnvNames(parsed.presets), null, 2)}\n`);
  writeFileSync(SHIPPED_VIEWS_FILE, `${JSON.stringify(shippedCatalogViews(parsed.models), null, 2)}\n`);
  const biome = spawnSync('biome', ['format', '--write', BUILT_INS_FILE, ENV_NAMES_FILE, SHIPPED_VIEWS_FILE], {
    cwd: join(import.meta.dir, '..', '..', '..', '..'),
    stdio: 'inherit',
  });
  if (biome.error !== undefined) console.log('biome is not on PATH; the file is written unformatted');
  console.log(`wrote ${BUILT_INS_FILE}`);
}
