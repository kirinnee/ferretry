import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';
import {
  BACKUP_MAX_PROJECTS,
  BackupRestoreAnswerSchema,
  BackupRestoreOfferSchema,
  BackupRestoreRequestSchema,
  BackupStatusSchema,
  BackupSwitchAnswerSchema,
  BackupSwitchRequestSchema,
} from './backup.ts';
import { GhLeavesSchema } from './gh-ask.ts';
import { GhActSaveAnswerSchema, GhActSaveSchema, GhActsViewSchema } from './gh-page.ts';
import { GhProgramSchema } from './gh-program.ts';
import { GhRunAnswerSchema, GhRunRequestSchema, MAX_GH_REQUEST_BYTES } from './gh.ts';
import { MergeConsentStatusSchema, MergeGrantsAnswerSchema } from './merge.ts';
import {
  GitSshAnswerSchema,
  GitSshAskAnswerSchema,
  GitSshAskRequestSchema,
  GitSshPushedAnswerSchema,
  GitSshLetAnswerSchema,
  GitSshLetRequestSchema,
  GitSshRequestSchema,
} from './ssh.ts';
import { GitTokenConnectedSchema, GitTokenRequestSchema } from './token.ts';
import {
  GitAccountListSchema,
  GitAccountRemovedSchema,
  GitConnectRequestSchema,
  GitDeviceFlowSchema,
  GitDeviceFlowStatusSchema,
  GitGpgKeyResultSchema,
  GitKeyRemovedSchema,
  GitKeyRequestSchema,
  GPG_KEY_BLOCK_MAX,
} from './wire.ts';
import { GitProjectKeysAnswerSchema } from './project-keys.ts';

/** What a path parameter is called in the sentence that refuses it. */
const account = { id: 'account id' };

/** Connecting, listing and removing a Git account. A typed token is a page of text at most; anything longer is not one. */
export const GitAccountEndpoints = endpoints({
  startFlow: endpoint('POST /v1/git-accounts/:provider/device', {
    request: GitConnectRequestSchema,
    maxBytes: 1024,
    response: GitDeviceFlowSchema,
  }),
  pollFlow: endpoint('GET /v1/git-accounts/:provider/device/:flowId', { response: GitDeviceFlowStatusSchema }),
  /** The token is in this one body and nowhere else: the answer names the account and its scopes, never the token. */
  connectToken: endpoint('POST /v1/git-accounts/:provider/token', {
    request: GitTokenRequestSchema,
    maxBytes: 2048,
    response: GitTokenConnectedSchema,
  }),
  list: endpoint('GET /v1/git-accounts', { response: GitAccountListSchema }),
  remove: endpoint('DELETE /v1/git-accounts/:id', { response: GitAccountRemovedSchema, names: account }),
});

/** The page "GitHub": what ferrets may do on GitHub, read as it stands and saved one row at a time (a person's own act). */
export const GhActsEndpoints = endpoints({
  read: endpoint('GET /v1/git-accounts/gh-acts', { response: GhActsViewSchema }),
  save: endpoint('PATCH /v1/git-accounts/gh-acts', {
    request: GhActSaveSchema,
    maxBytes: 1024,
    response: GhActSaveAnswerSchema,
  }),
});

/** What stands allowed for a while ("For 1 hour", "For today"), and "Take back". */
export const GhLeaveEndpoints = endpoints({
  leaves: endpoint('GET /v1/git-accounts/gh-leaves', { response: GhLeavesSchema }),
  takeBack: endpoint('DELETE /v1/git-accounts/gh-leaves/:ask', { response: GhLeavesSchema }),
});

/** An account's GPG signing key, and the keys Ferretry made for projects (public facts only). */
export const GitKeyEndpoints = endpoints({
  projectKeys: endpoint('GET /v1/git-accounts/project-keys', { response: GitProjectKeysAnswerSchema }),
  /** A purpose, a format and, at most, one armored secret key to keep. */
  createKey: endpoint('POST /v1/git-accounts/:id/keys', {
    request: GitKeyRequestSchema,
    maxBytes: GPG_KEY_BLOCK_MAX + 1024,
    response: GitGpgKeyResultSchema,
    names: account,
  }),
  removeKey: endpoint('DELETE /v1/git-accounts/:id/keys/:purpose', { response: GitKeyRemovedSchema, names: account }),
});

/** The optional backup of project settings. */
export const GitBackupEndpoints = endpoints({
  status: endpoint('GET /v1/git-accounts/:id/backup', { response: BackupStatusSchema, names: account }),
  setEnabled: endpoint('PUT /v1/git-accounts/:id/backup/:owner', {
    request: BackupSwitchRequestSchema,
    maxBytes: 16 * 1024,
    response: BackupSwitchAnswerSchema,
    names: account,
  }),
  offers: endpoint('GET /v1/git-accounts/:id/backup/restore', { response: BackupRestoreOfferSchema, names: account }),
  restore: endpoint('POST /v1/git-accounts/:id/backup/restore', {
    request: BackupRestoreRequestSchema,
    maxBytes: BACKUP_MAX_PROJECTS * 64 + 1024,
    response: BackupRestoreAnswerSchema,
    names: account,
  }),
});

/** Whether ferrets may merge a project's pull requests, and where that was written. A read; raises nothing. */
export const GitMergeConsentEndpoints = endpoints({
  consent: endpoint('GET /v1/git-accounts/merge-consent/:project', { response: MergeConsentStatusSchema }),
});

/** The old per-session merge grants: the owner reads and deletes the records written before; a grant can no longer be given. */
export const GitMergeGrantEndpoints = endpoints({
  grants: endpoint('GET /v1/git-accounts/merge-grants', { response: MergeGrantsAnswerSchema }),
  /** Answers 410 with what replaced it, and never a 200. */
  grant: endpoint('PUT /v1/git-accounts/merge-grants/:ferret', { response: z.never() }),
  revoke: endpoint('DELETE /v1/git-accounts/merge-grants/:ferret', { response: MergeGrantsAnswerSchema }),
});

/** Ferretry's `gh`: every argument at its longest, plus the folder and an account name. */
export const GitGhEndpoints = endpoints({
  run: endpoint('POST /v1/git-accounts/gh/run', {
    request: GhRunRequestSchema,
    maxBytes: MAX_GH_REQUEST_BYTES,
    response: GhRunAnswerSchema,
  }),
  let: endpoint('POST /v1/git-accounts/gh/let', {
    request: GhRunRequestSchema,
    maxBytes: MAX_GH_REQUEST_BYTES,
    response: GhRunAnswerSchema,
  }),
});

/** The `gh` Ferretry runs on this computer, and the person's "Try again" when Ferretry could not fetch its own. */
export const GhProgramEndpoints = endpoints({
  program: endpoint('GET /v1/git-accounts/gh-program', { response: GhProgramSchema }),
  again: endpoint('POST /v1/git-accounts/gh-program', { response: GhProgramSchema }),
});

/** The SSH helper's three questions, and the person's yes to one push. An argv is at most 32 words of 4096 characters. */
export const GitSshEndpoints = endpoints({
  pushed: endpoint('POST /v1/git-accounts/ssh/pushed', {
    request: GitSshRequestSchema,
    maxBytes: 140_000,
    response: GitSshPushedAnswerSchema,
  }),
  check: endpoint('POST /v1/git-accounts/ssh/check', {
    request: GitSshRequestSchema,
    maxBytes: 140_000,
    response: GitSshAnswerSchema,
  }),
  ask: endpoint('POST /v1/git-accounts/ssh/ask', {
    request: GitSshAskRequestSchema,
    maxBytes: 140_000,
    response: GitSshAskAnswerSchema,
  }),
  let: endpoint('POST /v1/git-accounts/ssh/let', {
    request: GitSshLetRequestSchema,
    maxBytes: 140_000,
    response: GitSshLetAnswerSchema,
  }),
});
