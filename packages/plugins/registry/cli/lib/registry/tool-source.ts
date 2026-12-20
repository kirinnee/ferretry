import { RegistryItemSourceSchema, type RegistryItemSource } from '../../../contract/wire/index.ts';
import { REGISTRY_PACKAGE_MAX_BYTES } from '../../../contract/items/package.ts';
import type { IRegistryFileReader } from '../registry-install/ports.ts';

/** Read a bounded portable source on the CLI machine. The daemon receives bytes, never this local path. */
export async function readToolSource(
  files: IRegistryFileReader,
  path: string,
): Promise<Extract<RegistryItemSource, { kind: 'tool' }>> {
  const limit = REGISTRY_PACKAGE_MAX_BYTES + 4096;
  if ((await files.size(path)) > limit) throw new Error('This tool source is too large to publish.');
  const text = await files.read(path, limit);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('This tool source is not JSON.');
  }
  const parsed = RegistryItemSourceSchema.safeParse(value);
  if (!parsed.success || parsed.data.kind !== 'tool') throw new Error('This is not a portable tool bundle source.');
  return parsed.data;
}
