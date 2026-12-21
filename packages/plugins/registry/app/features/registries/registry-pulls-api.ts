/**
 * The browser's half of the pulled-item routes (docs/registry.md § Pulled items): hand a machine a publisher's signed list so
 * it can mark what was withdrawn, and read, set or lift a block. A block asks for a fresh passkey through the carrier on its
 * own (`403 grant_step_up_required`); nothing here handles one.
 */
import {
  REGISTRY_PULLS_BLOCKED_PATH,
  REGISTRY_PULLS_PATH,
  REGISTRY_PULLS_WITHDRAWN_PATH,
  type RegistryBlockRequest,
  RegistryBlockRequestSchema,
  type RegistryPulls,
  RegistryPullsSchema,
  type RegistryWithdrawalAnswer,
  RegistryWithdrawalAnswerSchema,
  RegistryWithdrawalReportSchema,
  type SignedRegistryManifest,
  registryPullsBlockedPath,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from './registries-api.ts';

const jsonBody = (body: unknown): RequestInit => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** The publishers this machine blocks. */
export async function listPulls(client: RegistryClient): Promise<RegistryPulls> {
  return await client.request(REGISTRY_PULLS_PATH, RegistryPullsSchema);
}

/** A publisher's signed list: the machine checks it and marks the installs of what was withdrawn. */
export async function reportWithdrawals(
  client: RegistryClient,
  signedManifest: SignedRegistryManifest,
): Promise<RegistryWithdrawalAnswer> {
  return await client.request(REGISTRY_PULLS_WITHDRAWN_PATH, RegistryWithdrawalAnswerSchema, {
    method: 'POST',
    ...jsonBody(RegistryWithdrawalReportSchema.parse({ signedManifest })),
  });
}

export async function blockPublisher(client: RegistryClient, request: RegistryBlockRequest): Promise<RegistryPulls> {
  return await client.request(REGISTRY_PULLS_BLOCKED_PATH, RegistryPullsSchema, {
    method: 'POST',
    ...jsonBody(RegistryBlockRequestSchema.parse(request)),
  });
}

export async function unblockPublisher(client: RegistryClient, publisher: string): Promise<RegistryPulls> {
  return await client.request(registryPullsBlockedPath(publisher), RegistryPullsSchema, { method: 'DELETE' });
}
