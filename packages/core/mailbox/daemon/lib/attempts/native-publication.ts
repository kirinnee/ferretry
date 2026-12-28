import type { FerretsApi, SendProof } from '@ferretry/core-ferrets/contract';
import {
  harnessFamily,
  type ClaudeChannel,
  type LedgerRecord,
  type SendLedger,
  type SessionId,
} from '../../../contract/index.ts';
import { projectAttemptFate } from './fate-projection.ts';
import { publishNativeAlias } from './native-aliases.ts';
import type { NativeCoordinator } from './native-coordinator.ts';
import { lastAttempt } from './rules.ts';

type Project = ConstructorParameters<typeof NativeCoordinator>[0]['project'];

/** Existing public fate/effects, fed only by a committed native ledger verdict and its canonical receipt. */
export function nativePublication(deps: {
  readonly ferrets: Pick<FerretsApi, 'get'>;
  readonly ledger: SendLedger;
  readonly claude?: ClaudeChannel;
  readonly notify: (sender: string, ferret: SessionId, row: LedgerRecord, dedupeId?: string) => Promise<void>;
  /** The correction of an earlier failure notice, under the same names; silent for a sender that was never told. */
  readonly arrived: (sender: string, ferret: SessionId, row: LedgerRecord, dedupeId?: string) => Promise<void>;
}): { readonly project: Project; readonly alias: (ferret: SessionId, proof: SendProof) => Promise<void> } {
  return {
    project: async (ferret, entry, context) =>
      await projectAttemptFate(entry, {
        row: async () => (await deps.ledger.list(ferret)).find(row => row.sendId === entry.sendId),
        settle: async patch => await deps.ledger.settle(ferret, entry.sendId, patch),
        evidence: async (proven, row) => {
          const last = lastAttempt(proven);
          const metadata = await deps.ferrets.get(ferret);
          if (
            last?.phase !== 'proven' ||
            last.recordId === undefined ||
            metadata === undefined ||
            (last.channel !== 'mcp-channel' && last.channel !== 'app-server' && last.channel !== 'typed')
          )
            throw new Error('the native verdict has no canonical receipt owner');
          return {
            key: last.recordId,
            harness: harnessFamily(metadata.harness) ?? metadata.harness,
            kind:
              last.channel === 'app-server' || harnessFamily(metadata.harness) === 'codex'
                ? 'response_item'
                : 'chat.user',
            proof: 'normal-user-record',
            observedAt: last.at,
            shapeVersion: 1,
            matchedTurn: row.acceptedTurn,
            tier: 'queue-file-id',
          };
        },
        aliases: async recordId => context.aliases(recordId),
        received: () => deps.claude?.received(ferret, entry.sendId),
        broken: () => deps.claude?.markBroken(ferret),
        notify: async (sender, sendId, row) =>
          row.retryOf === undefined
            ? await deps.notify(sender, ferret, { ...row, sendId })
            : await deps.notify(sender, ferret, row, JSON.stringify([row.sendId, sendId])),
        arrived: async (sender, sendId, row) =>
          row.retryOf === undefined
            ? await deps.arrived(sender, ferret, { ...row, sendId })
            : await deps.arrived(sender, ferret, row, JSON.stringify([row.sendId, sendId])),
        returnRefused: context.returnRefused,
        ...(context.remoteRefused === undefined ? {} : { remoteRefused: context.remoteRefused }),
      }),
    alias: async (ferret, proof) =>
      await publishNativeAlias(proof, {
        rows: async () => await deps.ledger.list(ferret),
        settle: async (sendId, patch) => await deps.ledger.settle(ferret, sendId, patch),
      }),
  };
}
