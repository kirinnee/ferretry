/**
 * Policy entries (docs/grants.md): no new capability. Connecting and removing an account is `secrets.configure`
 * (passkey step-up from a paired device); listing is `secrets.use`.
 */
import type { AuditDeclaration, CapabilityDemand, GuardDeclaration } from '@ferretry/kernel/contract';
import { cap } from '@ferretry/core-gate/contract';

export const GIT_ACCOUNT_CAPS = {
  list: cap('secrets', 'use'),
  configure: cap('secrets', 'configure'),
  /** The same right, asked of the person who lets a ferret's gh or git command through: a refusal names what they pressed for. */
  letThrough: { ...cap('secrets', 'configure'), noun: 'Git accounts' },
  /** Turning the project-settings backup on or off, and restoring from it: a person's act on the machine's fleet. */
  backup: cap('fleet', 'configure'),
  /** The page "GitHub": reading what ferrets may do on GitHub, and a person's own press on one row (the same grant `PUT /v1/config/file` asks of this file). */
  actsRead: cap('fleet', 'use'),
  acts: cap('fleet', 'configure'),
} as const satisfies Readonly<Record<string, CapabilityDemand>>;

/** Ids only: the account id, never a login's token or a code. */
export const GIT_ACCOUNT_AUDIT = {
  added: 'git-account.added',
  removed: 'git-account.removed',
  keyAdded: 'git-account.key-added',
  keyRemoved: 'git-account.key-removed',
  /** Ferretry made a key for a project on an account (P7): the account id and the project id. Never the key. */
  projectKeyMade: 'git-account.project-key-made',
  /** A project's key was taken off the account, or could not be and is waiting to be (P7). */
  projectKeyRemoved: 'git-account.project-key-removed',
  /** Ferretry's gh ran (or was refused) as an account (B9): the account id, the command and repository, the exit code. No other argument, no body. */
  ghRun: 'git-account.gh.run',
  /** A person allowed a ferret's commands of one row for an hour or a day, or it was taken back: the ferret, the row, the repository, the question. */
  leaveGiven: 'git-account.gh.leave-given',
  leaveTakenBack: 'git-account.gh.leave-taken-back',
  mergeIntent: 'git-account.merge.intent',
  /** The old per-session grant routes (ended by D18): a refused grant and a deleted record, ferret ids only. */
  mergeGranted: 'git-account.merge.granted',
  mergeRevoked: 'git-account.merge.revoked',
  /** The project-settings backup was turned on or off for an owner (the account id and the owner). */
  backupOn: 'git-account.backup-on',
  backupOff: 'git-account.backup-off',
  /** Projects were brought back from a backup (the account id, the owner, how many). */
  backupRestored: 'git-account.backup-restored',
  /** A person pressed "copy these repositories" into a project (the account id, the project id, how many). Never a repository name. */
  repositoriesCopy: 'git-account.repositories-copy',
  repositoriesCopyCancelled: 'git-account.repositories-copy-cancelled',
} as const;

export const GIT_ACCOUNT_AUDIT_SKIP = {
  startFlow: { skip: 'starting a flow files nothing; the account is recorded when it is added' },
  pollFlow: {
    skip: 'a poll; the service records git-account.added once, with the account id, when the flow connects it',
  },
  list: { skip: 'a read of logins and key titles; no token' },
  token: {
    skip: 'the route records git-account.added itself, once, with the account id after the token is stored; a refusal files nothing',
  },
  backupRead: { skip: 'a read of owner names, switches and project names; no token, no file content' },
  copyRead: {
    skip: 'a read of folder names in a project and of where a copy would lie; nothing is written; a repository name is only in the answer',
  },
  repositories: {
    skip: "a read of the repositories an account may see: names, owners and flags in the answer only, no token; a private repository's name is never written to a record",
  },
  ghRun: {
    skip: 'the service records git-account.gh.run itself, once per run, with the exit code the route cannot know first',
  },
} as const satisfies Readonly<Record<string, AuditDeclaration>>;

/** A key route answers a public key and its fingerprint; the private half is never in a body, a header or a log. */
export const GIT_ACCOUNT_KEY_GUARD = {
  none: 'a public key line, its fingerprint and which registrations exist; never the private half of a key',
} as const satisfies GuardDeclaration;

/** The repository list answers names, owners, flags, sizes and sentences; never a token, and nothing is kept past ten minutes of memory. */
export const GIT_ACCOUNT_REPOSITORY_GUARD = {
  none: 'repository names, owners, flags and sizes of one account for a person; never a token, a key or a file; held in memory only',
} as const satisfies GuardDeclaration;

export const GIT_ACCOUNT_GUARD = {
  none: 'a user code, a verification address, a login and key titles; never a token, a device code or key material',
} as const satisfies GuardDeclaration;

/** What stands allowed for a while. */
export const GIT_ACCOUNT_LEAVE_GUARD = {
  none: 'a ferret id and callsign, a row, a repository name, a time and a question number; never a command or a token',
} as const satisfies GuardDeclaration;

/** Ferretry's `gh` answers a child's masked output and a sentence; never a token, an environment or a config file. */
export const GIT_ACCOUNT_GH_GUARD = {
  none: "a gh child's own output with the account's token replaced; a refusal sentence; never a token or an environment",
} as const satisfies GuardDeclaration;

/** The merge-consent read answers the setting, a repository name, and a line of the repository's own CLAUDE.md with its commit. */
export const GIT_ACCOUNT_MERGE_GUARD = {
  none: 'a merge setting, repository names and the one CLAUDE.md or AGENTS.md line that gives ferrets leave, with its commit; never a token',
} as const satisfies GuardDeclaration;

/** A merge grant names a ferret id, a project id and who gave it: ids only. */
export const GIT_ACCOUNT_GRANT_GUARD = {
  none: 'ferret ids, project ids, who gave a grant and when; never a token or a ferret’s text',
} as const satisfies GuardDeclaration;
