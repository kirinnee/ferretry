/**
 * The browser's half of the accounts (`/v1/accounts*`), through the plugin client by route key.
 *
 * A VALUE TRAVELS IN ONLY. A password is sent on a put and never comes back; a 2FA seed is not sent from here at all
 * (it is staged and committed by the shared automatic-codes panel, with a passkey). Every write is a person route.
 * Nothing is cached at module scope, because an account belongs to a machine. Every answer is parsed by its schema, as
 * today's `request(path, schema)` did.
 */
import {
  type DockerSignInView,
  DockerSignInViewSchema,
  PutDockerSignInRequestSchema,
} from '../../../contract/docker-sign-in.ts';
import { type GitAccountsView, GitAccountsViewSchema } from '../../../contract/git-view.ts';
import { AccountsHealthSchema, type AccountsHealth } from '../../../contract/routes/health.ts';
import { z } from 'zod';

const DroppedCodesSchema = z.strictObject({ account: z.string(), codes: z.literal(false) });
import {
  type AccountHistoryView,
  AccountHistoryViewSchema,
  CommitImportRequestSchema,
  type CommitImportRequest,
  type ImportId,
  type ImportPreview,
  ImportPreviewSchema,
  ImportListSchema,
  type ImportResult,
  ImportResultSchema,
  StageImportRequestSchema,
  type AccountId,
  type AccountList,
  AccountListSchema,
  type AccountLookAlike,
  AccountLookAlikeSchema,
  AccountPairRequestSchema,
  type AccountSummary,
  AccountSummarySchema,
  AddSshServerRequestSchema,
  AnswerSshGrantRequestSchema,
  PinHostKeyRequestSchema,
  type PutSshKeyRequest,
  PutSshKeyRequestSchema,
  type SshGrantAnswerView,
  SshGrantAnswerSchema,
  type SshGrantList,
  SshGrantListSchema,
  type SshHostKeysSeen,
  SshHostKeysSeenSchema,
  type AddSignInRequest,
  AddSignInRequestSchema,
  type GeneratedPassword,
  GeneratedPasswordSchema,
  type GeneratePasswordRequest,
  GeneratePasswordRequestSchema,
  ForgottenIdentityLinkSchema,
  type IdentityLinksView,
  type SignInWaysView,
  SignInWaysViewSchema,
  ForgottenSignInWaySchema,
  IdentityLinksViewSchema,
  LinkedAgainIdentitySchema,
  type AddTwoFactorKeyRequest,
  type CopySaveView,
  CopySaveViewSchema,
  type SaveCopyRequest,
  SaveCopyRequestSchema,
  type DeviceCode,
  type DeviceCodeList,
  DeviceCodeListSchema,
  type PhoneApproval,
  type PhoneApprovalList,
  PhoneApprovalListSchema,
  AddTwoFactorKeyRequestSchema,
  type PutAccountDefaultRequest,
  PutAccountDefaultRequestSchema,
  type PutAccountDefaultResult,
  PutAccountDefaultResultSchema,
  type AccountSwitchesView,
  AccountSwitchesViewSchema,
  type PutAccountRequest,
  PutAccountRequestSchema,
  PutAccountSwitchRequestSchema,
  type PutSignInRequest,
  PutSignInRequestSchema,
  RemovedAccountSchema,
  RemovedSignInSchema,
  RemovedTwoFactorKeySchema,
  type SignInId,
  type SignInSummary,
  type SignInTreesView,
  SignInTreesViewSchema,
  SignInSummarySchema,
  type StageTwoFactorSeedRequest,
  StageTwoFactorSeedRequestSchema,
  type TwoFactorId,
  type TwoFactorKeySummary,
  TwoFactorKeySummarySchema,
  type TwoFactorSeedSaved,
  TwoFactorSeedSavedSchema,
  type TwoFactorSeedStaged,
  TwoFactorSeedStagedSchema,
  type TwoFactorSeedStageView,
  TwoFactorSeedStageViewSchema,
  type TwoFactorStageId,
} from '../../../contract/routes/index.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { quietInit, type ReadMode } from '../../lib/step-up-refusal.ts';
import type { AccountsClient } from '../../shell.tsx';

export type { AccountsClient };

type Init = Parameters<AccountsClient['call']>[1];

export async function readHealth(client: AccountsClient): Promise<AccountsHealth> {
  return await ask(client, 'GET /v1/accounts/health', AccountsHealthSchema);
}

/** One route by its manifest key, the answer parsed (today's `client.request(path, schema, init)`). */
async function ask<Schema extends z.ZodType>(
  client: AccountsClient,
  route: string,
  schema: Schema,
  init?: Init,
): Promise<z.infer<Schema>> {
  return schema.parse(await client.call(route, init));
}

/** Create the account or change the parts named. The password goes in here and nothing answers with it. */
export async function putAccount(
  client: AccountsClient,
  id: AccountId,
  body: PutAccountRequest,
): Promise<AccountSummary> {
  return await ask(client, 'PUT /v1/accounts/:id', AccountSummarySchema, {
    params: { id },
    body: PutAccountRequestSchema.parse(body),
  });
}

export async function removeAccount(client: AccountsClient, id: AccountId): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/:id', RemovedAccountSchema, { params: { id } });
}

/** Hides the account from ferrets and the default list; only ever narrows, so no passkey. */
export async function archiveAccount(client: AccountsClient, id: AccountId): Promise<AccountSummary> {
  return await ask(client, 'POST /v1/accounts/:id/archive', AccountSummarySchema, { params: { id }, body: {} });
}

/** Brings it back to Ask first (never Use automatically). */
export async function unarchiveAccount(client: AccountsClient, id: AccountId): Promise<AccountSummary> {
  return await ask(client, 'POST /v1/accounts/:id/unarchive', AccountSummarySchema, { params: { id }, body: {} });
}

export async function addSignIn(client: AccountsClient, id: AccountId, body: AddSignInRequest): Promise<SignInSummary> {
  return await ask(client, 'POST /v1/accounts/:id/sign-ins', SignInSummarySchema, {
    params: { id },
    body: AddSignInRequestSchema.parse(body),
  });
}

export async function putSignIn(client: AccountsClient, id: SignInId, body: PutSignInRequest): Promise<SignInSummary> {
  return await ask(client, 'PUT /v1/accounts/sign-ins/:signIn', SignInSummarySchema, {
    params: { signIn: id },
    body: PutSignInRequestSchema.parse(body),
  });
}

export async function removeSignIn(client: AccountsClient, id: SignInId): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/sign-ins/:signIn', RemovedSignInSchema, { params: { signIn: id } });
}

/** The owner's answer to one ferret recipe proposal. */
export async function decideProposal(
  client: AccountsClient,
  id: SignInId,
  proposalId: string,
  decision: 'approve' | 'decline',
  /** The pin of the proposal the owner was shown (an approval from its ask card): the daemon refuses another. */
  pin?: string,
): Promise<SignInSummary> {
  return await ask(client, 'POST /v1/accounts/sign-ins/:signIn/recipe/proposals/:proposalId', SignInSummarySchema, {
    params: { signIn: id, proposalId },
    body: pin === undefined ? { decision } : { decision, pin },
  });
}

/** A 2FA key with no value: a label and its plain facts. A seed never goes through here. */
export async function addTwoFactorKey(
  client: AccountsClient,
  id: AccountId,
  body: AddTwoFactorKeyRequest,
): Promise<TwoFactorKeySummary> {
  return await ask(client, 'POST /v1/accounts/:id/factors', TwoFactorKeySummarySchema, {
    params: { id },
    body: AddTwoFactorKeyRequestSchema.parse(body),
  });
}

/** Never needs a passkey: removing a key only narrows what this machine can do. */
export async function removeTwoFactorKey(client: AccountsClient, id: AccountId, key: TwoFactorId): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/:id/factors/:factor', RemovedTwoFactorKeySchema, {
    params: { id, factor: key },
  });
}

/** Handles only: which accounts the daemon thinks are one. A daemon without the route answers an error, never "none". */
export async function readLookAlike(client: AccountsClient): Promise<AccountLookAlike> {
  return await ask(client, 'GET /v1/accounts/look-alike', AccountLookAlikeSchema);
}

/** Where each account lives (the browser identities its sign-ins are live in): keys, names and times, never a value. */
export async function readIdentityLinks(client: AccountsClient, read: ReadMode = {}): Promise<IdentityLinksView> {
  return await ask(client, 'GET /v1/accounts/identity-links', IdentityLinksViewSchema, quietInit(read));
}

/** The sign-in tree of each browser profile (W1-7): Google → GitHub → another site. Ids, names, places and times only. */
export async function readSignInTrees(client: AccountsClient, read: ReadMode = {}): Promise<SignInTreesView> {
  return await ask(client, 'GET /v1/accounts/sign-in-trees', SignInTreesViewSchema, quietInit(read));
}

/** The steps kept for each site, the one that worked last first. Addresses, kinds and dates: no name, no password. */
export async function readSignInWays(client: AccountsClient, read: ReadMode = {}): Promise<SignInWaysView> {
  return await ask(client, 'GET /v1/accounts/sign-in-ways', SignInWaysViewSchema, quietInit(read));
}

/** Forgets the steps of ONE exact address and nothing else: no account, no saved login. */
export async function forgetSignInWay(client: AccountsClient, start: string): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/sign-in-ways', ForgottenSignInWaySchema, { query: { start } });
}

/** "Forget this link": the graph's edge only. The account, its sign-in and the login in the browser all stay. */
export async function forgetIdentityLink(client: AccountsClient, signIn: SignInId, identity: string): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity', ForgottenIdentityLinkSchema, {
    params: { signIn, identity },
  });
}

/** The owner's deliberate relink, behind the same secrets configure gate as Forget. */
export async function linkIdentityAgain(
  client: AccountsClient,
  signIn: SignInId,
  identity: string,
  forgottenAt: string,
): Promise<void> {
  await ask(
    client,
    'POST /v1/accounts/sign-ins/:signIn/identity-links/:identity/link-again',
    LinkedAgainIdentitySchema,
    {
      params: { signIn, identity },
      body: { forgottenAt },
    },
  );
}

const PairSchema = z.unknown();

/** Fold `from` into `keep`: its sign-ins and 2FA keys move, and it goes. */
export async function mergeAccounts(client: AccountsClient, keep: AccountId, from: AccountId): Promise<void> {
  await ask(client, 'POST /v1/accounts/:id/merge', PairSchema, {
    params: { id: keep },
    body: AccountPairRequestSchema.parse({ from }),
  });
}

/** Say these two are different accounts, so they stop being offered as one. */
export async function keepApart(client: AccountsClient, one: AccountId, other: AccountId): Promise<void> {
  await ask(client, 'POST /v1/accounts/:id/apart', PairSchema, {
    params: { id: one },
    body: AccountPairRequestSchema.parse({ from: other }),
  });
}

// ─── today's `lib/input-api.ts` calls the accounts screens and the seed card make ────────────────────────────────

export async function readAccounts(client: AccountsClient, read: ReadMode = {}): Promise<AccountList> {
  return await ask(client, 'GET /v1/accounts', AccountListSchema, quietInit(read));
}

/**
 * The OWNER'S full list: archived accounts too, each marked `archived`. Only the Accounts screen reads this (it filters the
 * archived ones out of its default view); every other reader takes {@link readAccounts}, which leaves them out.
 */
export async function readAccountsWithArchived(client: AccountsClient, read: ReadMode = {}): Promise<AccountList> {
  return await ask(client, 'GET /v1/accounts', AccountListSchema, {
    query: { archived: 'include' },
    ...quietInit(read),
  });
}

export async function putAccountDefault(
  client: AccountsClient,
  body: PutAccountDefaultRequest,
): Promise<PutAccountDefaultResult> {
  return await ask(client, 'PUT /v1/accounts/defaults', PutAccountDefaultResultSchema, {
    body: PutAccountDefaultRequestSchema.parse(body),
  });
}

/** Every account's switch in effect (W1-10), by handle: the owner's entry, else the upgrade reading. */
export async function readAccountSwitches(client: AccountsClient): Promise<AccountSwitchesView> {
  return await ask(client, 'GET /v1/accounts/switches', AccountSwitchesViewSchema);
}

/** Docker sign-in: whether it is on, and whether this machine can have it on at all. */
export async function readDockerSignIn(client: AccountsClient): Promise<DockerSignInView> {
  return await ask(client, 'GET /v1/accounts/docker-sign-in', DockerSignInViewSchema);
}

/** Turns docker sign-in on or off. Off is written at once; on asks for the passkey first and is refused off Linux. */
export async function putDockerSignIn(client: AccountsClient, enabled: boolean): Promise<DockerSignInView> {
  return await ask(client, 'PUT /v1/accounts/docker-sign-in', DockerSignInViewSchema, {
    body: PutDockerSignInRequestSchema.parse({ enabled }),
  });
}

/** Turns "codes made here" off for an account on Use automatically: it only takes away, so no passkey (W1-19). */
export async function dropAccountCodes(client: AccountsClient, id: AccountId): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/:id/switch/codes', DroppedCodesSchema, { params: { id } });
}

/** Sets what ferrets may do with one account. Use automatically takes the owner's passkey; the others never do. */
export async function putAccountSwitch(
  client: AccountsClient,
  id: AccountId,
  value: AccountSwitch,
): Promise<AccountSwitchesView> {
  return await ask(client, 'PUT /v1/accounts/:id/switch', AccountSwitchesViewSchema, {
    params: { id },
    body: PutAccountSwitchRequestSchema.parse({ switch: value }),
  });
}

/** The daemon makes a password and keeps it as the current one; the answer is its length, never the value. */
export async function generatePassword(
  client: AccountsClient,
  id: AccountId,
  body: GeneratePasswordRequest,
): Promise<GeneratedPassword> {
  return await ask(client, 'POST /v1/accounts/:id/password/generate', GeneratedPasswordSchema, {
    params: { id },
    body: GeneratePasswordRequestSchema.parse(body),
  });
}

/** When each old password was replaced and who used the account: names and times. */
export async function readAccountHistory(client: AccountsClient, id: AccountId): Promise<AccountHistoryView> {
  return await ask(client, 'GET /v1/accounts/:id/history', AccountHistoryViewSchema, { params: { id } });
}

/** Sends the export file's text to the daemon (held in its memory only) and reads the preview: names, hosts and flags. */
export async function stageImport(client: AccountsClient, text: string): Promise<ImportPreview> {
  return await ask(client, 'POST /v1/accounts/imports', ImportPreviewSchema, {
    body: StageImportRequestSchema.parse({ text }),
  });
}

/** Waiting imports include files staged on the host by fy; a paired phone needs no second copy of the file. */
export async function listImports(client: AccountsClient): Promise<readonly ImportPreview[]> {
  return (await ask(client, 'GET /v1/accounts/imports', ImportListSchema)).imports;
}

export async function cancelImport(client: AccountsClient, id: ImportId): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/imports/:id', z.object({ cancelled: z.boolean() }).passthrough(), {
    params: { id },
  });
}

/** Saves the picked rows. The daemon asks for the passkey bound to exactly this selection; the client runs it and sends this again. */
export async function commitImport(
  client: AccountsClient,
  id: ImportId,
  body: CommitImportRequest,
): Promise<ImportResult> {
  return await ask(client, 'POST /v1/accounts/imports/:id/commit', ImportResultSchema, {
    params: { id },
    body: CommitImportRequestSchema.parse(body),
  });
}

/** Seals a pasted key in the daemon's memory until a passkey commits it (S89); the value goes in once, never back. */
export async function stageSeed(
  client: AccountsClient,
  account: AccountId,
  body: StageTwoFactorSeedRequest,
): Promise<TwoFactorSeedStaged> {
  return await ask(client, 'POST /v1/accounts/:id/factors/seed', TwoFactorSeedStagedSchema, {
    params: { id: account },
    body: StageTwoFactorSeedRequestSchema.parse(body),
  });
}

export async function commitSeed(
  client: AccountsClient,
  account: AccountId,
  stage: TwoFactorStageId,
): Promise<TwoFactorSeedSaved> {
  return await ask(client, 'POST /v1/accounts/:id/factors/seed/:stage/commit', TwoFactorSeedSavedSchema, {
    params: { id: account, stage },
  });
}

const DroppedSchema = z.object({ stage: z.string(), dropped: z.literal(true) });

export async function dropSeed(client: AccountsClient, account: AccountId, stage: TwoFactorStageId): Promise<void> {
  await ask(client, 'DELETE /v1/accounts/:id/factors/seed/:stage', DroppedSchema, { params: { id: account, stage } });
}

export async function readSeedStage(
  client: AccountsClient,
  account: AccountId | undefined,
  stage: TwoFactorStageId,
  read: ReadMode = {},
): Promise<TwoFactorSeedStageView> {
  // A card from this daemon names no account (its handle is often the label and username): the stage says which.
  if (account === undefined)
    return await ask(client, 'GET /v1/accounts/seed-stages/:stage', TwoFactorSeedStageViewSchema, {
      params: { stage },
      ...quietInit(read),
    });
  return await ask(client, 'GET /v1/accounts/:id/factors/seed/:stage', TwoFactorSeedStageViewSchema, {
    params: { id: account, stage },
    ...quietInit(read),
  });
}

// ─── the approve-on-phone card (today's `lib/input-api.ts`) ──────────────────────────────────────────────────────

/** The approve-on-phone cards still waiting (owner only). Nothing is cached: the daemon is the only source of a number. */
export async function listPhoneApprovals(client: AccountsClient, read: ReadMode = {}): Promise<PhoneApprovalList> {
  return await ask(client, 'GET /v1/phone-approvals', PhoneApprovalListSchema, quietInit(read));
}

// ─── the device-code card (W3-2) ─────────────────────────────────────────────────────────────────────────────────

/** The device-code requests (owner only). The code lives only in the daemon's memory, so nothing is cached. */
export async function listDeviceCodes(client: AccountsClient, read: ReadMode = {}): Promise<DeviceCodeList> {
  return await ask(client, 'GET /v1/device-codes', DeviceCodeListSchema, quietInit(read));
}

/** "Not me — stop": the only answer the card gives. There is no route that approves; the owner does that on their phone. */
export async function dismissDeviceCode(
  client: AccountsClient,
  request: Pick<DeviceCode, 'id' | 'ferret'>,
): Promise<void> {
  await ask(client, 'POST /v1/ferrets/:ferretId/device-codes/:requestId/dismiss', z.unknown(), {
    params: { ferretId: request.ferret, requestId: request.id },
    body: {},
  });
}

/** "Not me — stop": the only answer a card gives. There is no route that says the owner approved. */
export async function refusePhoneApproval(
  client: AccountsClient,
  approval: Pick<PhoneApproval, 'id' | 'sessionId'>,
): Promise<void> {
  await ask(client, 'POST /v1/ferrets/:ferretId/phone-approvals/:approvalId/refuse', z.unknown(), {
    params: { ferretId: approval.sessionId, approvalId: approval.id },
    body: {},
  });
}

// ─── a copy saved onto an account (W2-4b) ───────────────────────────────────────────────────────────────────────────

/** The save a card draws, read by its id: the daemon's facts only (where from, how long, which account and field). */
export async function readCopySave(client: AccountsClient, id: string, read: ReadMode = {}): Promise<CopySaveView> {
  return await ask(client, 'GET /v1/copy-saves/:saveId', CopySaveViewSchema, {
    params: { saveId: id },
    ...quietInit(read),
  });
}

/** The owner's Save. The daemon writes the value itself; nothing but the owner's tap travels from here. */
export async function saveCopy(
  client: AccountsClient,
  id: string,
  choice: SaveCopyRequest = {},
): Promise<CopySaveView> {
  return await ask(client, 'POST /v1/copy-saves/:saveId/save', CopySaveViewSchema, {
    params: { saveId: id },
    body: SaveCopyRequestSchema.parse(choice),
  });
}

/** The owner's Decline: nothing is written. */
export async function declineCopySave(client: AccountsClient, id: string): Promise<CopySaveView> {
  return await ask(client, 'POST /v1/copy-saves/:saveId/decline', CopySaveViewSchema, {
    params: { saveId: id },
    body: {},
  });
}

/** The Git accounts Ferretry holds, as public facts (W4-5): `available: false` when Git accounts is off. */
export async function readGitAccounts(client: AccountsClient, read: ReadMode = {}): Promise<GitAccountsView> {
  return await ask(client, 'GET /v1/accounts/git-accounts', GitAccountsViewSchema, quietInit(read));
}

// ── SSH key accounts (W3-3b): the private key goes in only; the owner reads the public half and pins a host key ──────────

/** Pastes a private key, or has the daemon make one. Nothing answers the private half. */
export async function putSshKey(
  client: AccountsClient,
  id: AccountId,
  body: PutSshKeyRequest,
): Promise<AccountSummary> {
  return await ask(client, 'POST /v1/accounts/:id/ssh-key', AccountSummarySchema, {
    params: { id },
    body: PutSshKeyRequestSchema.parse(body),
  });
}

/** `user@host[:port]`: the server is added with no host key pinned. */
export async function addSshServer(client: AccountsClient, id: AccountId, target: string): Promise<AccountSummary> {
  return await ask(client, 'POST /v1/accounts/:id/ssh-servers', AccountSummarySchema, {
    params: { id },
    body: AddSshServerRequestSchema.parse({ target }),
  });
}

export async function removeSshServer(client: AccountsClient, id: AccountId, server: string): Promise<AccountSummary> {
  return await ask(client, 'DELETE /v1/accounts/:id/ssh-servers/:server', AccountSummarySchema, {
    params: { id, server },
  });
}

/** The host keys the server shows now, to compare. Pins nothing. */
export async function lookAtHostKeys(client: AccountsClient, id: AccountId, server: string): Promise<SshHostKeysSeen> {
  return await ask(client, 'GET /v1/accounts/:id/ssh-servers/:server/host-key', SshHostKeysSeenSchema, {
    params: { id, server },
  });
}

/** The owner pins the host key whose fingerprint they confirmed. */
export async function pinHostKey(
  client: AccountsClient,
  id: AccountId,
  server: string,
  fingerprint: string,
): Promise<AccountSummary> {
  return await ask(client, 'PUT /v1/accounts/:id/ssh-servers/:server/pin', AccountSummarySchema, {
    params: { id, server },
    body: PinHostKeyRequestSchema.parse({ fingerprint }),
  });
}

/** The open requests of ferrets that want to use an SSH key (Ask first), and the owner's answer to one. */
export async function listSshGrants(client: AccountsClient, mode: ReadMode = {}): Promise<SshGrantList> {
  return await ask(client, 'GET /v1/ssh-grants', SshGrantListSchema, quietInit(mode));
}

export async function answerSshGrant(
  client: AccountsClient,
  body: { readonly ask: string; readonly revision: number; readonly yes: boolean },
): Promise<SshGrantAnswerView> {
  const request = AnswerSshGrantRequestSchema.parse(body);
  return await ask(client, 'POST /v1/ssh-grants/:ask/answer', SshGrantAnswerSchema, {
    params: { ask: request.ask },
    body: request,
  });
}
