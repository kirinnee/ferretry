/**
 * The app's half of the Git accounts routes. Every call goes through the machine's plugin client and every answer is
 * parsed against the contract's strict schemas, so a reply that carried a field no schema names (a token, a device
 * code) is refused rather than drawn. Nothing here is cached at module scope: an account belongs to a machine.
 */
import {
  type BackupRestoreAnswer,
  BackupRestoreAnswerSchema,
  type BackupRestoreOffer,
  BackupRestoreOfferSchema,
  type BackupStatus,
  BackupStatusSchema,
  type BackupSwitchAnswer,
  BackupSwitchAnswerSchema,
  type GitAccount,
  type GitAccountId,
  GitAccountListSchema,
  type GitAccountRemoved,
  GitAccountRemovedSchema,
  type GitDeviceFlow,
  GitDeviceFlowSchema,
  type GitDeviceFlowStatus,
  GitDeviceFlowStatusSchema,
  type GitProjectKeysAnswer,
  GitProjectKeysAnswerSchema,
  type GitKeyFormat,
  type GitProvider,
  GitGpgKeyResultSchema,
  GitKeyRemovedSchema,
  type GitTokenConnected,
  GitTokenConnectedSchema,
} from '../../contract/index.ts';
import type { GitAccountsClient } from '../shell.tsx';

const LIST_ROUTE = 'GET /v1/git-accounts';
const START_ROUTE = 'POST /v1/git-accounts/:provider/device';
const POLL_ROUTE = 'GET /v1/git-accounts/:provider/device/:flowId';
const REMOVE_ROUTE = 'DELETE /v1/git-accounts/:id';

/** `pressed`: the owner pressed for this read (a retry after a cancelled passkey prompt), so it may ask again. */
export async function listAccounts(client: GitAccountsClient, pressed = false): Promise<readonly GitAccount[]> {
  return GitAccountListSchema.parse(
    await (pressed ? client.call(LIST_ROUTE, { quiet: false }) : client.call(LIST_ROUTE)),
  );
}

export async function startFlow(
  client: GitAccountsClient,
  signingFormat: GitKeyFormat = 'ssh',
  expectedLogin?: string,
  provider: GitProvider = 'github',
  webhooks = false,
): Promise<GitDeviceFlow> {
  return GitDeviceFlowSchema.parse(
    await client.call(START_ROUTE, {
      params: { provider },
      body: {
        signingFormat,
        ...(expectedLogin === undefined ? {} : { expectedLogin }),
        ...(webhooks ? { webhooks: true } : {}),
      },
    }),
  );
}

/** An account's GPG signing key. SSH keys are not asked for: each project has its own, made when it gets the account. */
export async function createSigningKey(client: GitAccountsClient, id: GitAccountId): Promise<void> {
  const answer = await client.call('POST /v1/git-accounts/:id/keys', {
    params: { id },
    body: { purpose: 'signing', format: 'gpg' },
  });
  GitGpgKeyResultSchema.parse(answer);
}

/** The keys Ferretry made for projects, the deletions waiting at the host, and the keys that could not be made. */
export async function listProjectKeys(client: GitAccountsClient): Promise<GitProjectKeysAnswer> {
  return GitProjectKeysAnswerSchema.parse(await client.call('GET /v1/git-accounts/project-keys'));
}

export async function removeSigningKey(client: GitAccountsClient, id: GitAccountId): Promise<void> {
  GitKeyRemovedSchema.parse(
    await client.call('DELETE /v1/git-accounts/:id/keys/:purpose', { params: { id, purpose: 'signing' } }),
  );
}

/** `pressed`: the person pressed to confirm with their passkey, so this poll may ask for the step-up; every other poll is a timer, so it is `quiet` and can never open a prompt. */
export async function pollFlow(
  client: GitAccountsClient,
  flowId: string,
  pressed = false,
  provider: GitProvider = 'github',
): Promise<GitDeviceFlowStatus> {
  const params = { provider, flowId };
  return GitDeviceFlowStatusSchema.parse(
    await (pressed
      ? client.call(POLL_ROUTE, { params, quiet: false })
      : client.call(POLL_ROUTE, { params, quiet: true })),
  );
}

export async function removeAccount(client: GitAccountsClient, id: GitAccountId): Promise<GitAccountRemoved> {
  return GitAccountRemovedSchema.parse(await client.call(REMOVE_ROUTE, { params: { id } }));
}

/**
 * Connects an account with a classic token typed on this device. The token goes in this one request body and nowhere else:
 * the answer names the account and its scopes, never the token, and a refusal's sentence never repeats it.
 */
export async function connectWithToken(
  client: GitAccountsClient,
  token: string,
  options: { readonly replace?: boolean; readonly expectedLogin?: string } = {},
  provider: GitProvider = 'github',
): Promise<GitTokenConnected> {
  return GitTokenConnectedSchema.parse(
    await client.call('POST /v1/git-accounts/:provider/token', {
      params: { provider },
      body: {
        token,
        replace: options.replace === true,
        ...(options.expectedLogin === undefined ? {} : { expectedLogin: options.expectedLogin }),
      },
    }),
  );
}

/** The owners an account's projects are kept under, with each switch (owner Q6: off until a person turns it on). */
export async function getBackup(client: GitAccountsClient, id: GitAccountId): Promise<BackupStatus> {
  return BackupStatusSchema.parse(await client.call('GET /v1/git-accounts/:id/backup', { params: { id } }));
}

/** Turns one owner's backup on or off. A person's act: the daemon asks for the passkey step-up first. */
export async function setBackup(
  client: GitAccountsClient,
  id: GitAccountId,
  owner: string,
  enabled: boolean,
): Promise<BackupSwitchAnswer> {
  return BackupSwitchAnswerSchema.parse(
    await client.call('PUT /v1/git-accounts/:id/backup/:owner', { params: { id, owner }, body: { enabled } }),
  );
}

/** The backups found for this account, offered while none of their projects is on this machine. */
export async function getRestoreOffer(client: GitAccountsClient, id: GitAccountId): Promise<BackupRestoreOffer> {
  return BackupRestoreOfferSchema.parse(
    await client.call('GET /v1/git-accounts/:id/backup/restore', { params: { id } }),
  );
}

export async function restoreBackup(
  client: GitAccountsClient,
  id: GitAccountId,
  owner: string,
  ids: readonly string[],
): Promise<BackupRestoreAnswer> {
  return BackupRestoreAnswerSchema.parse(
    await client.call('POST /v1/git-accounts/:id/backup/restore', { params: { id }, body: { owner, ids } }),
  );
}
