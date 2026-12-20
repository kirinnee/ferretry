/** The SHA-256 a definition is approved by: over the WHOLE entry as a repository file holds it, values included, never shown. */
import { sha256Hex } from '../../../contract/index.ts';

/** JSON with every object's keys sorted, recursively: the same entry always spells the same. */
export const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null)
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

export const definitionDigest = (value: unknown): string => sha256Hex(canonical(value ?? null));
