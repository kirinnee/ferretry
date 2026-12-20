const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The two names an install's origin had before catalogs became registries, and their names now. */
const RENAMED = { catalogId: 'registryId', catalogName: 'registryName' } as const;

/**
 * Where an installed item came from, under today's field names. Configuration files written before the rename, and those
 * the converter carries over from 4.x, still say `catalogId` and `catalogName`; a patch over such a file leaves both
 * spellings, and then today's wins. Only the two names change: the caller's own strict schema judges everything else.
 */
export function installOrigin(value: unknown): unknown {
  if (!isRecord(value) || !Object.keys(RENAMED).some(old => old in value)) return value;
  const { catalogId, catalogName, ...rest } = value;
  return {
    ...(catalogId === undefined ? {} : { [RENAMED.catalogId]: catalogId }),
    ...(catalogName === undefined ? {} : { [RENAMED.catalogName]: catalogName }),
    ...rest,
  };
}
