import { audit } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';
import { filesystemConfigure } from '@ferretry/plugin-projects/contract';
import {
  GIT_ACCOUNT_AUDIT,
  GIT_ACCOUNT_AUDIT_SKIP,
  GIT_ACCOUNT_CAPS,
  GIT_ACCOUNT_GH_GUARD,
  GIT_ACCOUNT_GRANT_GUARD,
  GIT_ACCOUNT_GUARD,
  GIT_ACCOUNT_KEY_GUARD,
  GIT_ACCOUNT_LEAVE_GUARD,
  GIT_ACCOUNT_MERGE_GUARD,
  GIT_ACCOUNT_REPOSITORY_GUARD,
} from '../contract/index.ts';

/** The repeat rule of a delete of a named thing. */
const GONE = 'deleting a named thing leaves it gone; a repeat finds it gone and changes nothing';

/**
 * Every route of Git accounts, in the order the manifest first declared them (a list's order is part of the contract hash).
 * Moved out of `manifest.ts` so that file stays under its size cap; no route's policy lives anywhere but here.
 */
export const GIT_ACCOUNT_ROUTES = [
  // After a push the helper let through exits 0 it says so; the PR strip then looks at the repository now (P10 poke).
  route('POST /v1/git-accounts/ssh/pushed', {
    minimum: 'operator',
    naturallyIdempotent: 'a repeat only brings a PR look forward again; pokes are rate limited per repo',
    caller: 'any',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: { skip: 'a best-effort nudge to the PR look; nothing is changed or recorded' },
    guard: { none: 'a boolean: whether a look was brought forward; no key, token or path' },
  }),
  route('POST /v1/git-accounts/ssh/check', {
    minimum: 'operator',
    naturallyIdempotent: 'a repeated check reads the current project and returns SSH options; it never runs Git',
    caller: 'any',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: { skip: 'an SSH authorization check; no remote operation runs on the daemon' },
    guard: { none: 'public SSH paths and pinned options, or a refusal sentence; no key or token' },
  }),
  // The helper holds a push that would change the default branch and asks whether it may go (D18): the owner's yes to that
  // one push, spent by this answer.
  route('POST /v1/git-accounts/ssh/ask', {
    minimum: 'operator',
    naturallyIdempotent:
      'the same push asks the same question; a yes is spent once, so a repeat of an allowed ask is refused',
    caller: 'any',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.mergeIntent),
    guard: { none: 'allowed, or a refusal sentence; no key or token' },
  }),
  // The owner's yes to one refused push, given on the card a ferret asked for (docs/bypass.md): that push runs once in the ferret's own folder.
  route('POST /v1/git-accounts/ssh/let', {
    minimum: 'operator',
    naturallyIdempotent: 'the same push let through twice leaves one pass',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.mergeIntent),
    guard: { none: 'one fixed sentence; no key or token' },
  }),
  route('POST /v1/git-accounts/:provider/device', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.startFlow,
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('GET /v1/git-accounts/:provider/device/:flowId', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    // A poll is not an act. The connect is recorded once, by the service, with the account id (not the flow id).
    audit: GIT_ACCOUNT_AUDIT_SKIP.pollFlow,
    guard: GIT_ACCOUNT_GUARD,
  }),
  // Connect with a classic personal access token (P14): typed once on the person's own device, checked, then sealed like a sign-in's.
  route('POST /v1/git-accounts/:provider/token', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.token,
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('GET /v1/git-accounts', {
    minimum: 'operator',
    caller: 'any',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.list,
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('DELETE /v1/git-accounts/:id', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.removed),
    guard: GIT_ACCOUNT_GUARD,
    naturallyIdempotent: GONE,
  }),
  // The keys Ferretry made for projects, what waits to be deleted at the host, and what could not be made (public facts).
  route('GET /v1/git-accounts/project-keys', {
    minimum: 'operator',
    caller: 'any',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.list,
    guard: GIT_ACCOUNT_KEY_GUARD,
  }),
  // The repositories an account may see, to choose from instead of pasting an address: a PERSON's reads (never a ferret's), held in memory only.
  route('GET /v1/git-accounts/:id/repositories', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.repositories,
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
  }),
  route('POST /v1/git-accounts/:id/repositories/refresh', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.repositories,
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
    naturallyIdempotent:
      'it only reads: GitHub is asked again (at most every ten seconds) and nothing is changed anywhere',
  }),
  route('POST /v1/git-accounts/:id/repositories/search', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.repositories,
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
    naturallyIdempotent: 'it only reads: the same words ask the same question and nothing is changed anywhere',
  }),
  // Copy the ticked repositories into a project (A2): where they will lie, the press, what runs, and Cancel. A PERSON's routes.
  route('POST /v1/git-accounts/:id/repositories/placement', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.copyRead,
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
    naturallyIdempotent: 'it only reads: the same ids ask the same question and nothing is changed anywhere',
  }),
  route('POST /v1/git-accounts/:id/repositories/copy', {
    minimum: 'operator',
    caller: 'person',
    capability: filesystemConfigure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.repositoriesCopy),
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
    naturallyIdempotent:
      "a repeated press finds the first press's folders taken: the placement then differs and it is refused with 409, so nothing is copied twice",
  }),
  route('GET /v1/git-accounts/:id/repositories/copy-state/:project', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.copyRead,
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
  }),
  route('DELETE /v1/git-accounts/:id/repositories/copy/:job', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.repositoriesCopyCancelled),
    guard: GIT_ACCOUNT_REPOSITORY_GUARD,
    naturallyIdempotent: GONE,
  }),
  route('POST /v1/git-accounts/:id/keys', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.keyAdded),
    guard: GIT_ACCOUNT_KEY_GUARD,
    naturallyIdempotent:
      'an account holds one key per purpose; asking again finds it registered and changes nothing, and a different key is refused',
  }),
  route('DELETE /v1/git-accounts/:id/keys/:purpose', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.keyRemoved),
    guard: GIT_ACCOUNT_KEY_GUARD,
    naturallyIdempotent: GONE,
  }),
  // Whether ferrets may merge a project's pull requests, and where that was written (owner, Q4). A read; raises nothing.
  route('GET /v1/git-accounts/merge-consent/:project', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.list,
    guard: GIT_ACCOUNT_MERGE_GUARD,
  }),
  // The owner's per-session merge grants (point 21): who may merge is his to give and to take back. Person only; a write is
  // `secrets.configure` (the passkey step-up from a paired device), like the merge itself.
  route('GET /v1/git-accounts/merge-grants', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.list,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.list,
    guard: GIT_ACCOUNT_GRANT_GUARD,
  }),
  route('PUT /v1/git-accounts/merge-grants/:ferret', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.mergeGranted),
    guard: GIT_ACCOUNT_GRANT_GUARD,
    // One grant per request id (CORE-6b): a retry after a lost answer, or after a revoke, never grants again. A fresh id for
    // the grant already held changes nothing either: it keeps who gave it and when.
    idempotent: { via: 'kernel', reconcile: 'GET /v1/git-accounts/merge-grants' },
  }),
  route('DELETE /v1/git-accounts/merge-grants/:ferret', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: audit(GIT_ACCOUNT_AUDIT.mergeRevoked),
    guard: GIT_ACCOUNT_GRANT_GUARD,
    idempotent: { via: 'kernel', reconcile: 'GET /v1/git-accounts/merge-grants' },
  }),
  // The optional project-settings backup (owner Q6). A person's switch and restore are `fleet.configure` (the passkey
  // step-up from a paired device); the two reads are `secrets.use`.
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
    // A restore registers projects and links accounts, so it holds the SAME grant as the projects routes that do that
    // (`filesystem.configure`, here as the route's demand) AND `fleet.configure` (asked by the handler).
    capability: filesystemConfigure,
    noStore: true,
    naturallyIdempotent: 'a project already on this machine is left as it is, so a repeat registers nothing twice',
    audit: {
      skip: 'the route records project.registered and project.accounts-changed per project, as the projects routes do, and git-account.backup-restored with the owner and how many',
    },
    guard: GIT_ACCOUNT_GUARD,
  }),
  route('GET /v1/git-accounts/gh-acts', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.actsRead,
    noStore: true,
    audit: { skip: 'a read of the rows: their words and an etag; no value of the file and no secret' },
    guard: {
      none: 'row names and their words (Off, Ask me, On), an etag and sentences about what waits; never a token or a key',
    },
  }),
  route('GET /v1/git-accounts/gh-program', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.actsRead,
    noStore: true,
    audit: { skip: 'a read of whether one program is on this computer' },
    guard: { none: 'whether gh is on this computer, or how far its download is, or one sentence why it did not work' },
  }),
  // Ferretry fetches it by itself already; the press only ends the pause after a failure.
  route('POST /v1/git-accounts/gh-program', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.actsRead,
    noStore: true,
    audit: {
      skip: 'the one pinned release of gh is fetched now, not after the pause; nothing is chosen and nothing is granted',
    },
    guard: { none: 'the same facts as the read' },
    naturallyIdempotent: 'one download at a time: a press while one runs, or with gh in its place, starts nothing',
  }),
  route('GET /v1/git-accounts/gh-leaves', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.actsRead,
    noStore: true,
    audit: { skip: 'a read of what stands allowed for a while: a ferret, a row, a repository and a time; no command' },
    guard: GIT_ACCOUNT_LEAVE_GUARD,
  }),
  // It only takes away, so it asks for no more than the read and needs no passkey.
  route('DELETE /v1/git-accounts/gh-leaves/:ask', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.actsRead,
    noStore: true,
    naturallyIdempotent: 'what is taken back is gone; the same press again changes nothing and answers the list',
    audit: { skip: 'the service records git-account.gh.leave-taken-back itself, once, with the ferret and the row' },
    guard: GIT_ACCOUNT_LEAVE_GUARD,
  }),
  route('PATCH /v1/git-accounts/gh-acts', {
    minimum: 'operator',
    naturallyIdempotent:
      'it sets the named row to the word given, so the same press again leaves it as it is; a repeat that carries `from` is answered 409 the second time',
    // A person's: a ferret and a warden are refused `owner_only` before the body is read, and the writer holds what loosens.
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.acts,
    noStore: true,
    audit: audit('fleet.configured'),
    guard: { none: 'row names and their words, an etag and sentences about what waits; never a token or a key' },
  }),
  route('POST /v1/git-accounts/gh/run', {
    minimum: 'operator',
    // A ferret calls it on its own credential (that is the point); a paired device needs secrets.use. The route
    // refuses a ferret that names an account, and a folder that is not the ferret's own.
    caller: 'any',
    capability: GIT_ACCOUNT_CAPS.list,
    consultsGrants: true,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.ghRun,
    guard: GIT_ACCOUNT_GH_GUARD,
  }),
  // The owner's yes to one refused `gh` command, given on the card a ferret asked for (docs/bypass.md).
  route('POST /v1/git-accounts/gh/let', {
    minimum: 'operator',
    caller: 'person',
    capability: GIT_ACCOUNT_CAPS.configure,
    noStore: true,
    audit: GIT_ACCOUNT_AUDIT_SKIP.ghRun,
    guard: GIT_ACCOUNT_GH_GUARD,
  }),
];
