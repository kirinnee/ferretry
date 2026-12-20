import type { StatePort } from '@ferretry/kernel/contract';
import { type PackageEntry, PackageEntrySchema, TOOLS_SEARCH_STATE } from '../../contract/index.ts';
import type { PackageListStore } from '../lib/package-search.ts';
import { z } from 'zod';

const PIN = /^[0-9a-f]{40}$/u;
const file = (pin: string): string => `${pin}.json`;
const EntriesSchema = z.array(PackageEntrySchema);

/** The list as plugin state, one file per pin (`search/<pin>.json`); writing a pin drops the others, so one list is ever kept. */
export class StatePackageList implements PackageListStore {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write' | 'remove' | 'list'>) {}

  async read(pin: string): Promise<readonly PackageEntry[] | undefined> {
    if (!PIN.test(pin)) return undefined;
    const read = await this.state.read(TOOLS_SEARCH_STATE, file(pin)).catch(() => undefined);
    if (read === undefined || !read.ok) return undefined;
    const value = read.value;
    const text =
      typeof value === 'string' ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : undefined;
    if (text === undefined) return undefined;
    try {
      const parsed = EntriesSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  async write(pin: string, entries: readonly PackageEntry[]): Promise<void> {
    await this.state.write(TOOLS_SEARCH_STATE, JSON.stringify(entries), file(pin));
    for (const name of await this.state.list(TOOLS_SEARCH_STATE))
      if (name !== file(pin)) await this.state.remove(TOOLS_SEARCH_STATE, name);
  }

  async held(): Promise<string | undefined> {
    const names = (await this.state.list(TOOLS_SEARCH_STATE)).filter(name => PIN.test(name.replace(/\.json$/u, '')));
    return names.toSorted()[0]?.replace(/\.json$/u, '');
  }
}
