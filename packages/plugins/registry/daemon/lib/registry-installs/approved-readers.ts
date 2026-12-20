import type { RegistryApprovedPart, RegistryPartProvider } from '../../../contract/items/parts.ts';
import { RegistryItemRefusal } from '../../../contract/items/index.ts';

/** Inverts approval reads without a consumer-to-registry runtime dependency. One reader per live provider object. */
export class RegistryApprovedReaders {
  readonly #bound = new WeakSet<RegistryPartProvider>();
  constructor(
    private readonly providers: () => ReadonlyMap<string, RegistryPartProvider>,
    private readonly read: (kind: string) => Promise<readonly RegistryApprovedPart[]>,
    private readonly live: () => boolean,
  ) {}
  wire(): void {
    for (const [kind, provider] of this.providers()) {
      if (provider.kind !== kind || this.#bound.has(provider)) continue;
      this.#bound.add(provider);
      provider.approvedReader?.(async () => {
        const available = () => this.live() && this.providers().get(kind) === provider;
        if (!available())
          throw new RegistryItemRefusal('registry_kind_unavailable', 'The registry approval reader is unavailable.');
        const approved = await this.read(kind);
        if (!available())
          throw new RegistryItemRefusal('registry_kind_unavailable', 'The registry approval reader is unavailable.');
        return approved.filter(entry => entry.part.kind === kind);
      });
    }
  }
  provider(kind: string): RegistryPartProvider | undefined {
    this.wire();
    return this.providers().get(kind);
  }
}
