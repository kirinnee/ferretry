import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import { AcpInstalledHarnessSchema, type AcpInstalledHarness } from '../../contract/harness-directory.ts';

export interface HarnessEntryStore {
  read(key: string): Promise<AcpInstalledHarness | undefined>;
  fingerprint(row: AcpInstalledHarness | undefined): string;
  replace(key: string, expected: string, next: AcpInstalledHarness | undefined): Promise<void>;
}

/** Only the registry adapter calls apply, after its existing review/approve path. Preparation is read-only. */
export class AcpEntryInstaller {
  constructor(private readonly store: HarnessEntryStore) {}

  async prepare(input: Omit<AcpInstalledHarness, 'provenance'>, previous?: AcpInstalledHarness) {
    const draft = AcpInstalledHarnessSchema.omit({ provenance: true }).parse(input);
    const key = draft.entry.key;
    const before = await this.store.read(key);
    if (
      before !== undefined &&
      (before.owner !== draft.owner ||
        previous === undefined ||
        this.store.fingerprint(before) !== this.store.fingerprint(previous))
    )
      throw new LaunchRefusal('Another registry install owns this ACP harness key');
    const fingerprint = this.store.fingerprint(before);
    let after: string | undefined;
    let attempted = false;
    return {
      view: {
        destination: `acp:${key}`,
        fingerprint,
        review: [{ label: 'ACP harness command and scope', text: JSON.stringify(draft, null, 2), document: true }],
        warnings: [],
        placeholders: [],
        requiresPasskey: true as const,
        trustedSourceOnly: true as const,
      },
      apply: async (provenance: JsonValue) => {
        const installed = AcpInstalledHarnessSchema.parse({ ...draft, provenance });
        after = this.store.fingerprint(installed);
        attempted = true;
        await this.store.replace(key, fingerprint, installed);
        return { installed };
      },
      rollback: async () => {
        if (!attempted || after === undefined) return;
        const current = await this.store.read(key);
        if (this.store.fingerprint(current) === fingerprint) return;
        await this.store.replace(key, after, before);
      },
    };
  }

  async prepareRemove(input: unknown) {
    const receipt = AcpInstalledHarnessSchema.parse(input);
    const key = receipt.entry.key;
    const before = await this.store.read(key);
    const expected = this.store.fingerprint(receipt);
    if (this.store.fingerprint(before) !== expected)
      throw new LaunchRefusal('The installed ACP harness was edited; removal was refused');
    const absent = this.store.fingerprint(undefined);
    let attempted = false;
    return {
      apply: async () => {
        attempted = true;
        await this.store.replace(key, expected, undefined);
      },
      rollback: async () => {
        if (!attempted) return;
        const current = await this.store.read(key);
        if (this.store.fingerprint(current) === expected) return;
        await this.store.replace(key, absent, receipt);
      },
    };
  }
}
