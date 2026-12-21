const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Exact earlier spellings of registry metadata; all actual component fields remain in the edit hash. */
export function priorComponentOrigins(component: unknown): readonly unknown[] {
  if (!isRecord(component) || !isRecord(component.installedFrom)) return [];
  const origin = component.installedFrom;
  if (origin.source !== 'registry') return [];
  const { source: _source, ...untagged } = origin;
  const { registryId, registryName, ...same } = untagged;
  return [
    { ...component, installedFrom: untagged },
    { ...component, installedFrom: { ...same, catalogId: registryId, catalogName: registryName } },
  ];
}
