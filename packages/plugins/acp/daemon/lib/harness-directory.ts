import type { Harness, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { AcpInstalledHarness } from '../../contract/harness-directory.ts';
import type { AcpHarnessEntry } from '../../contract/harness-entry.ts';
import { AcpApprovalNotReady } from './registry-approvals.ts';

export interface ApprovedAcpEntries {
  /** Only entries whose apply completed. Kept current by apply/remove/rollback, never by a TTL. */
  entries(): readonly AcpInstalledHarness[];
  /** A fresh durable read at launch, so a cached Harness never keeps an approval alive. */
  read(key: string): Promise<AcpInstalledHarness | undefined>;
}

/** The directory is deliberately local to ACP: no general dynamic harness hook or executable registry payload. */
export class AcpEntryDirectory {
  constructor(
    private readonly source: ApprovedAcpEntries,
    private readonly make: (entry: AcpHarnessEntry, approved: (spec: LaunchSpec) => Promise<boolean>) => Harness,
  ) {}

  keys(): readonly string[] {
    return this.source.entries().map(row => `acp:${row.entry.key}`);
  }

  resolve(key: string): Harness | undefined {
    if (!key.startsWith('acp:')) return undefined;
    const row = this.source.entries().find(item => `acp:${item.entry.key}` === key);
    if (row === undefined) return undefined;
    const snapshot = JSON.stringify(row);
    try {
      return this.make(row.entry, async spec => {
        const current = await this.source.read(row.entry.key).catch(error => {
          if (error instanceof AcpApprovalNotReady) throw error;
          return undefined;
        });
        if (current === undefined || JSON.stringify(current) !== snapshot) return false;
        if (row.scope.kind === 'machine') return true;
        return row.scope.kind === 'runtime'
          ? spec.runtime === row.scope.runtime
          : spec.folder === row.scope.root || spec.folder.startsWith(`${row.scope.root.replace(/\/$/u, '')}/`);
      });
    } catch {
      return undefined;
    }
  }
}
