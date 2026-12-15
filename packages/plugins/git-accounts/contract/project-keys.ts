/**
 * A project's own SSH key (P7). Ferretry makes one ed25519 key for each (project, account) pair the project uses, registers
 * its PUBLIC half on that account at the host (as an authentication key and, unless the account signs with GPG, as a
 * signing key), and removes it again when the project, or the link to that account, goes.
 *
 * NOTHING HERE CAN CARRY A KEY'S PRIVATE HALF. The private half is sealed in `keys.json` under `<project id>:<account id>`
 * and leaves it only on `ssh-add -`'s stdin. Every field below is a public fact: ids, names, a public key line, a fingerprint.
 */
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { GitAccountIdSchema, GitKeyKindSchema, SshFingerprintSchema, SshPublicKeySchema } from './wire.ts';

/** A project's id as Projects writes it (a UUID). Text here: this contract does not import Projects'. */
export const GitProjectIdSchema = z.uuid();

/** The host's id of one registration, as text. */
const HostKeyIdSchema = z.string().regex(/^[0-9]{1,20}$/u);

/** One key Ferretry made for a project on an account. */
export const GitProjectKeySchema = z.strictObject({
  projectId: GitProjectIdSchema,
  /** The project's name when the key was made (the host's key list shows it in the title; a rename does not rewrite it). */
  projectName: z.string().min(1).max(200),
  accountId: GitAccountIdSchema,
  /** The title the host lists the key under: `Ferretry <machine> · <project name>`. */
  title: z.string().min(1).max(200),
  publicKey: SshPublicKeySchema,
  fingerprint: SshFingerprintSchema,
  /** The host's ids of the registrations. `auth` is always one; `signing` is absent when the account signs with GPG. */
  authKeyId: HostKeyIdSchema.optional(),
  signingKeyId: HostKeyIdSchema.optional(),
  /** False until every registration the key needs is on the account: a record that stays false is repaired or replaced. */
  complete: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type GitProjectKey = z.infer<typeof GitProjectKeySchema>;

/**
 * A registration that could not be deleted at the host when its project (or account link) went: offline, signed out, a
 * refusal. Written before local destruction, it keeps the project, account, public fingerprint and optional host id.
 * An unknown id is found by the public key after an uncertain POST. It survives disconnect and is retried on reconnect;
 * no private material is retained. The account screen says it is waiting.
 */
export const GitPendingKeyDeleteSchema = z.strictObject({
  projectId: GitProjectIdSchema,
  accountId: GitAccountIdSchema,
  kind: GitKeyKindSchema,
  hostKeyId: HostKeyIdSchema.optional(),
  publicKey: SshPublicKeySchema,
  fingerprint: SshFingerprintSchema,
  /** Durable barrier: no replacement until the agent, sealed half and public file are gone. */
  localClosed: z.boolean(),
  title: z.string().min(1).max(200),
  projectName: z.string().min(1).max(200),
  since: z.iso.datetime(),
});
export type GitPendingKeyDelete = z.infer<typeof GitPendingKeyDeleteSchema>;

export const MAX_PROJECT_KEYS = 256;

/** `state/git-accounts/project-keys.json`: public facts only. */
export const GitProjectKeysFileSchema = z.strictObject({
  format: z.literal(1),
  keys: z.array(GitProjectKeySchema).max(MAX_PROJECT_KEYS),
  pending: z.array(GitPendingKeyDeleteSchema).max(MAX_PROJECT_KEYS * 2),
});
export type GitProjectKeysFile = z.infer<typeof GitProjectKeysFileSchema>;

export const GitProjectKeysState = defineState({
  name: 'project-keys',
  path: 'project-keys.json',
  store: 'json',
  format: 1,
  schema: GitProjectKeysFileSchema,
  // 256 keys and 512 waiting deletions of a few hundred bytes each, with room.
  maxBytes: 1024 * 1024,
});

/** A key that should exist and does not yet, and the one sentence why (never an error's text). */
export const GitProjectKeyProblemSchema = z.strictObject({
  projectId: GitProjectIdSchema,
  accountId: GitAccountIdSchema,
  message: z.string().min(1).max(300),
});
export type GitProjectKeyProblem = z.infer<typeof GitProjectKeyProblemSchema>;

/** `GET /v1/git-accounts/project-keys`: what the screens draw. Public facts only. */
export const GitProjectKeysAnswerSchema = z.strictObject({
  keys: z.array(GitProjectKeySchema).max(MAX_PROJECT_KEYS),
  pending: z.array(GitPendingKeyDeleteSchema).max(MAX_PROJECT_KEYS * 2),
  problems: z.array(GitProjectKeyProblemSchema).max(MAX_PROJECT_KEYS),
});
export type GitProjectKeysAnswer = z.infer<typeof GitProjectKeysAnswerSchema>;

/** Where a person authorises a key for a SAML-SSO organisation: the one manual step Ferretry cannot do for them. */
export const GITHUB_KEYS_URL = 'https://github.com/settings/keys';

/** The sealed entry of a (project, account) key in `keys.json`. A GPG key is `<account id>:gpg`; an account id never looks like a UUID. */
export const projectKeyName = (projectId: string, accountId: string): string => `${projectId}:${accountId}`;
