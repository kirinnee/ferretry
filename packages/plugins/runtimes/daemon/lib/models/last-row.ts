/**
 * THE MODELS A RUNTIME KEEPS IN THE FIRST MOMENT AFTER A START. Logins answers the model catalogs built into the release until
 * it has read the published one, and those may name models a login does not have. So a publish the daemon makes in that moment
 * takes a runtime's MODEL VALUES (its list, its default, Claude Code's tier slots) from the row it was last published with, and
 * all else (its login, address, settings, wrapper) from the files as always. Nothing waits.
 *
 * Only while its login reads the very catalog the row names, and only the built-in one stands in for it: a login that became
 * another company's, a runtime with no row and a catalog file of the owner's are derived as at any other time.
 *
 * WHAT THE FILES NAME IS ALWAYS FRESH: the model a profile's model set names wins over the row's default, and one that only the
 * built-in catalog lists leaves the row out altogether; a slot a profile sets is laid over the one kept here, and one the
 * login sets stands where the built-in catalog has no such slot. Not known from a row: whether the default or slot it holds
 * was named by a file that names none any more. It then stands until the end.
 *
 * Pure.
 */
import type { ResolvedModelSet } from '../account/layering.ts';
import type { FleetManifestAccount, HarnessKind } from '../manifest.ts';
import {
  type CatalogHalf,
  CLAUDE_TIER_VARIABLES,
  catalogHalf,
  catalogModelFor,
  type ModelCatalog,
  type ModelTier,
} from './schema.ts';

/** The longest the last models stand: with no network, or a read that hangs, the built-in catalogs count after it. */
export const FIRST_MOMENT_MS = 3_000;

/** The slice of a published row its models are read back from. */
export type LastRow = Pick<FleetManifestAccount, 'kind' | 'models' | 'modelCatalog' | 'defaultModel' | 'launchEnv'>;

const SUFFIX = /\[[^\]]*\]$/u;

/** `catalog` as `row` was published with it, when it is the same catalog and only the built-in one is known now; else as it is. */
export function lastCatalog(
  catalog: ModelCatalog | undefined,
  harness: HarnessKind,
  row: LastRow | undefined,
  modelSet: ResolvedModelSet | undefined,
  /** The variables the login sets itself. */
  loginEnv: Readonly<Record<string, string>> = {},
): ModelCatalog | undefined {
  const half = catalog === undefined ? undefined : catalogHalf(catalog, harness);
  // Family names stand for a list that cannot be used here: a row published with that list must not bring it back.
  if (catalog?.origin !== 'built-in' || catalog.byFamily || half === undefined || row === undefined) return catalog;
  const { modelCatalog: named, defaultModel, launchEnv } = row;
  if (row.kind !== harness || named?.id !== catalog.id || defaultModel === null) return catalog;
  // A row that says nothing of the slots (an older version wrote it) cannot give them back.
  if (half.tiers !== undefined && launchEnv === undefined) return catalog;
  const listed = new Set(row.models.map(model => model.id.replace(SUFFIX, '')));
  // Every slot there is: the published catalog may pin one that the built-in one does not.
  const tiers = Object.fromEntries(
    Object.entries(CLAUDE_TIER_VARIABLES).flatMap(([slot, variable]) => {
      const value = launchEnv?.[variable];
      if (value === undefined) return [];
      // A slot names a model of the catalog's; another value is a profile's, and is laid over this one again if it still stands.
      if (half.tiers !== undefined && slot in half.tiers)
        return [[slot, listed.has(value.replace(SUFFIX, '')) ? value : defaultModel]];
      return variable in loginEnv || !listed.has(value.replace(SUFFIX, '')) ? [] : [[slot, value]];
    }),
  );
  const models = row.models.map(model => {
    const id = model.id.replace(SUFFIX, '');
    const note = half.models.find(known => known.id === id)?.note;
    return {
      id,
      label: model.displayName ?? model.id,
      // Absent only for a model a local server reported itself, and it stays so.
      tier: model.tier as ModelTier,
      ...(id === model.id ? {} : { suffix: model.id.slice(id.length) }),
      ...(model.context === undefined ? {} : { [model.contextOwn ? 'ownContext' : 'context']: model.context }),
      ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
      efforts: [...(model.efforts ?? [])],
      ...(model.defaultEffort === undefined ? {} : { defaultEffort: model.defaultEffort }),
      default: model.id === defaultModel,
      ...(note === undefined ? {} : { note }),
    };
  });
  const pinned = half.tiers !== undefined || Object.keys(tiers).length > 0;
  const last: CatalogHalf = { ...half, ...(pinned ? { tiers } : {}), models };
  const wanted = modelSet?.source === 'model-set' ? modelSet.declaredDefault : undefined;
  if (
    wanted !== undefined &&
    catalogModelFor(last, wanted, catalog.id) === undefined &&
    catalogModelFor(half, wanted, catalog.id) !== undefined
  )
    return catalog;
  return { ...catalog, label: named.label, customIds: named.customIds, [harness]: last };
}
