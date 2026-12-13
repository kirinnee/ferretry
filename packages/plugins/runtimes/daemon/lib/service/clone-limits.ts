/**
 * What a copy does with "what agents may control": the `agentControl` switches are `limits.yaml`'s (Ferrets' file), so
 * this machine's are READ from that file for the comparison and the switches taken are WRITTEN back into it as text (its
 * comments and other keys stay), through the same config door as any copied settings file. The model holds no copy.
 */
import { agentControlOf, LIMITS_FILE, withAgentControl } from '../../../contract/index.ts';
import { CloneRefusal } from '../account/clone-parts.ts';
import { type CloneControls, controlsDocument } from '../account/clone-settings.ts';
import type { AccountModel } from '../account/schema.ts';
import { FleetCatalogRefusal } from './catalog-service.ts';

/** `limits.yaml` as the comparison read it: the text and the version a write is made against. */
export interface LimitsReading {
  readonly text: string;
  readonly etag: string;
}

type LimitsFiles = { file(path: string): Promise<{ readonly text: string; readonly etag: string }> };

/** This machine's controls document for the comparison, and the `limits.yaml` it was read from. */
export async function readControls(
  files: LimitsFiles | undefined,
  machine: AccountModel['machine'],
): Promise<{ readonly mine: string; readonly limits: LimitsReading }> {
  if (files === undefined)
    throw new CloneRefusal(`This machine cannot read ${LIMITS_FILE} yet. Leave the controls out and copy the rest.`);
  const { text, etag } = await files.file(LIMITS_FILE);
  const switches = agentControlOf(text);
  if (switches === null)
    throw new CloneRefusal(`${LIMITS_FILE} on this machine has a problem; fix it first, or leave the controls out.`);
  return { mine: controlsDocument(machine, switches), limits: { text, etag } };
}

/** `limits.yaml` with the switches a copy took, or nothing when it took none or they already read that way. */
export function limitsWriteOf(
  limits: LimitsReading | undefined,
  taken: CloneControls['agentControl'],
  machine: string,
): { readonly path: string; readonly text: string; readonly etag: string } | undefined {
  if (taken === undefined || limits === undefined || Object.keys(taken).length === 0) return undefined;
  const current = agentControlOf(limits.text);
  const next = current === null ? null : withAgentControl(limits.text, { ...current, ...taken });
  if (next === null)
    throw new FleetCatalogRefusal(
      'fleet_change_refused',
      `${LIMITS_FILE} on ${machine} has a problem; fix it first. Nothing was changed.`,
    );
  return next === limits.text ? undefined : { path: LIMITS_FILE, text: next, etag: limits.etag };
}
