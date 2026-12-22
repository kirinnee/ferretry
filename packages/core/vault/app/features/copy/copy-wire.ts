/**
 * THE PANEL'S THREE CALLS AND THE CHECKS BETWEEN THEM (docs/secrets.md › Copying secrets to another machine).
 *
 * The browser carries messages between two machines and cannot read what it carries. Nothing here opens a bundle, and every
 * answer is parsed against the wire's own schema before the panel believes it.
 *
 * THE OFFER MUST BE FROM THE MACHINE THAT WAS PICKED. The offer is signed by whichever machine answered the first call; the panel
 * does not assume it was the one it asked. Before anything goes to the source, {@link checkOffer} compares the offer's own ids with
 * the picked row's pinned daemon id, with this machine's id and with the names that were asked for; before the second step,
 * {@link checkBundle} compares the bundle and both ids the same way. A mismatch stops the copy and sends nothing further.
 *
 * Every function takes the client it speaks through. Nothing is cached at module scope: the offer and the bundle live in the
 * panel's memory and nowhere else.
 */
import {
  type SealedSecretBundle,
  type SecretCloneAccountsAsk,
  SecretExportResponseSchema,
  type SecretExportResponse,
  type SecretImportOffer,
  SecretImportOfferSchema,
  SecretImportResultSchema,
  type SecretImportResult,
} from '../../../contract/index.ts';
import type { VaultClient } from '../../shell.tsx';

const OPEN_ROUTE = 'POST /v1/secrets/imports';
const SEAL_ROUTE = 'POST /v1/secrets/exports/:importId';
const FILE_ROUTE = 'POST /v1/secrets/imports/:importId';

/** What a person asked for, in the wire's own words. `names` may be empty (accounts alone); `accounts` is absent for secrets alone. */
export interface CopyAsk {
  readonly names: readonly string[];
  readonly accounts?: SecretCloneAccountsAsk;
}

/** The machine's step 1, sent to the PICKED machine: open an import that takes THESE secrets from THIS machine. */
export async function openImport(
  target: VaultClient,
  sourceDaemonId: string,
  names: readonly string[],
): Promise<SecretImportOffer> {
  return SecretImportOfferSchema.parse(await target.call(OPEN_ROUTE, { body: { sourceDaemonId, names } }));
}

/** Step 2, sent to THIS machine (the source): seal what was ticked to that offer. The passkey for the copy is asked here. */
export async function sealExport(
  source: VaultClient,
  offer: SecretImportOffer,
  ask: CopyAsk,
): Promise<SecretExportResponse> {
  return SecretExportResponseSchema.parse(
    await source.call(SEAL_ROUTE, {
      params: { importId: offer.importId },
      body: { offer, names: ask.names, ...(ask.accounts === undefined ? {} : { accounts: ask.accounts }) },
    }),
  );
}

/** Step 3, sent to the picked machine again: it opens the bundle once and files it. */
export async function fileImport(target: VaultClient, bundle: SealedSecretBundle): Promise<SecretImportResult> {
  return SecretImportResultSchema.parse(
    await target.call(FILE_ROUTE, { params: { importId: bundle.importId }, body: { bundle } }),
  );
}

/** Both ends of one copy, by daemon id: `picked` is the pinned id of the row the person chose. */
export interface CopyEnds {
  readonly picked: string;
  readonly pickedName: string;
  readonly here: string;
}

const same = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/**
 * `undefined` when the offer is the one this copy asked for; otherwise the sentence that says why the copy stops. Nothing was
 * sent to this machine yet when it is said.
 */
export function checkOffer(offer: SecretImportOffer, ends: CopyEnds, ask: CopyAsk): string | undefined {
  if (offer.daemonId !== ends.picked)
    return `The offer did not come from ${ends.pickedName}. Nothing was sent, and nothing was copied.`;
  if (offer.sourceDaemonId !== ends.here)
    return `${ends.pickedName} made an offer for another machine. Nothing was sent, and nothing was copied.`;
  if (!same(offer.names, ask.names))
    return `${ends.pickedName} made an offer for other secrets than the ones you ticked. Nothing was sent, and nothing was copied.`;
  return undefined;
}

/** The accounts a sealed bundle says it carries, in the order it says them: what the panel compares with what was ticked. */
const accountsOf = (response: SecretExportResponse, bundle: SealedSecretBundle) => ({
  handles: response.accounts ?? [],
  seeds: bundle.accounts?.seeds ?? false,
  bundled: bundle.accounts?.ids ?? [],
});

/**
 * `undefined` when the sealed bundle is the one asked for: this import, from this machine, for the picked machine, with the
 * names and accounts that were ticked. Nothing has been saved on the other machine when it is said.
 */
export function checkBundle(
  response: SecretExportResponse,
  offer: SecretImportOffer,
  ends: CopyEnds,
  ask: CopyAsk,
): string | undefined {
  const { bundle } = response;
  if (bundle.importId !== offer.importId)
    return `This machine sealed the copy for another offer. Nothing was saved on ${ends.pickedName}.`;
  if (bundle.sourceDaemonId !== ends.here)
    return `The sealed copy did not come from this machine. Nothing was saved on ${ends.pickedName}.`;
  if (bundle.targetDaemonId !== ends.picked)
    return `The sealed copy is for another machine than ${ends.pickedName}. Nothing was saved there.`;
  const carried = accountsOf(response, bundle);
  const wanted = ask.accounts;
  if (
    !same(response.names, ask.names) ||
    !same(bundle.names, ask.names) ||
    !same(carried.handles, wanted?.ids ?? []) ||
    !same(carried.bundled, wanted?.ids ?? []) ||
    carried.seeds !== (wanted?.seeds ?? false)
  )
    return `The sealed copy holds something other than what you ticked. Nothing was saved on ${ends.pickedName}.`;
  return undefined;
}
