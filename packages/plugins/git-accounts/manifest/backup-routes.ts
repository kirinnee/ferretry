/**
 * The four routes of the optional project-settings backup (owner Q6), declared here so the manifest stays small. A person's
 * switch is `fleet.configure` (the passkey step-up from a paired device); the two reads are `secrets.use`. A restore
 * registers projects and links accounts, so it holds the SAME grant as the projects routes that do that
 * (`filesystem.configure`, here as the route's demand) AND `fleet.configure` (asked by the handler).
 */
import { filesystemConfigure } from '@ferretry/plugin-projects/contract';
import { route } from '@ferretry/kernel/manifest';
import { GIT_ACCOUNT_AUDIT_SKIP, GIT_ACCOUNT_CAPS, GIT_ACCOUNT_GUARD } from '../contract/policy.ts';

export const BACKUP_ROUTES = [
  route('GET /v1/git-accounts/:id/backup', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.backupRead,
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('PUT /v1/git-accounts/:id/backup/:owner', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.backup,
    noStore: true,
    naturallyIdempotent:
      'a switch sets the owner’s backup to on or off, so a repeat after a lost answer leaves it the same',
    audit: { skip: 'the route records git-account.backup-on or -off itself, with the owner' },
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('GET /v1/git-accounts/:id/backup/restore', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.backupRead,
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('POST /v1/git-accounts/:id/backup/restore', {
    minimum: 'operator',
    caller: 'person',
    capability: filesystemConfigure,
    noStore: true,
    naturallyIdempotent: 'a project already on this machine is left as it is, so a repeat registers nothing twice',
    audit: {
      skip: 'the route records project.registered and project.accounts-changed per project, as the projects routes do, and git-account.backup-restored with the owner and how many',
    },
    guard: GIT_ACCOUNT_GUARD,
  }),
] as const;
