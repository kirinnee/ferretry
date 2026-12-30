import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { CAPABILITIES, GatePort, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { accountSwitchDifferences } from './contract/account-switch.ts';
import { dockerSignInDifferences } from './contract/docker-sign-in.ts';
import { accountDefaultsDifferences } from './contract/defaults-differences.ts';
import { signInApprovalDifferences } from './contract/sign-in-strength.ts';
import { AccessPort, DevicesChanged, StepUpStages } from '@ferretry/plugin-access/contract';
import { BrowsersPort } from '@ferretry/plugin-browsers/contract';
import { FerretsChanged, FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { BoardPort } from '@ferretry/plugin-board/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import {
  INPUT_CARD_CODES_SLOT,
  INPUT_SETTLED_SLOT,
  InputPhoneApprovals,
  InputSavedLogins,
  InputSecureCopies,
  RedactionSources,
  SealedDocumentsPort,
  SecretCloneParts,
  VaultPort,
} from '@ferretry/core-vault/contract';
import { LOGIN_SECRETS } from './contract/routes/sealed.ts';
import { AgentControlPort, type ConfigDef, defineConfig, defineState } from '@ferretry/kernel/contract';
import { definePlugin, panel, renderer, route, settingsTab, tool, verb } from '@ferretry/kernel/manifest';
import {
  ACCOUNTS_WORDS,
  AccountsConfigSchema,
  AccountsGitView,
  ACCESS_DEVICE_NOTE_SLOT,
  BROWSER_IDENTITY_ACCOUNTS_SLOT,
  AccountsPort,
  AUDIT,
  CONFIGURE,
  CONFIGURE_PROMPTS_AS_USE,
  GUARD_NONE,
  NARROW,
  NARROW_CONFIGURE,
  SignInsChanged,
  SshAgentsPort,
  SKIP_BY_SERVICE,
  SKIP_READ,
  SKIP_UNRECORDED,
  USE,
} from './contract/index.ts';

/** The repeat rules several Accounts routes share. */
const GONE = 'deleting a named thing leaves it gone; a repeat finds it gone and changes nothing';
const SET = 'sets the named parts to the given values; repeating leaves the same state';
const SPENT = 'a stage is spent by its first commit; a repeat finds it gone and changes nothing';

/** Every Accounts tool is a ferret's call, kept as one `agent.tool` entry; none answers a value. */
const TOOL = { minimum: 'authenticated', caller: 'any', audit: { record: AUDIT.agentTool } } as const;
const NO_VALUE = { none: 'ids, places and item state only; a saved value never leaves the Vault' } as const;

/**
 * Accounts (§2.3): your website accounts — saved sign-ins, one-tap fill, 2FA codes, the account switch, sudo/su/doas rules and login recipes.
 * Off: every sign-in asks you to type; saved values stay sealed in the Vault and stay masked.
 *
 * Routes copied from today's `runtime/mounts/secrets.ts` (the `/v1/accounts` half; the `/v1/secrets/logins` routes
 * and the `secret entry` verbs are removed by S84), `sign-in-rules.ts`, `secure-copy.ts` and the
 * phone-approval routes of `input-requests.ts`.
 */
export default definePlugin({
  id: 'accounts',
  title: 'Accounts',
  version: '5.0.0',
  api: 5,
  core: false,
  chatSet: true,
  kinds: ['command', 'view', 'item'],
  words: ACCOUNTS_WORDS,

  /** `sealed`: the passwords and 2FA seeds, in Accounts' own sealed document (`login-secrets.json`). */
  needs: { vault: VaultPort, asks: AsksPortV2, sealed: SealedDocumentsPort, gate: GatePort },
  /** Optional: a revoked or expired device's standing sign-in rules are suspended (P124, S119). */
  /**
   * `browsers`: the address of a page a ferret names (`account_hint` by page). `ferrets`: where a ferret works, which
   * orders its sign-in cards (I184); its project is the Board's (`projectOf`), named by Projects. All optional: without them,
   * today's behaviour without the read.
   */
  uses: {
    access: AccessPort,
    browsers: BrowsersPort,
    ferrets: FerretsPort,
    board: BoardPort,
    projects: ProjectsPort,
    /** "What agents may control": a command copy needs the Terminals switch, as any terminal act does. */
    agentControl: AgentControlPort,
  },
  /** `sshAgents`: the one `ssh-agent` supervisor of the machine; Git accounts keeps its project keys in agents it makes (W3-3b). */
  provides: { accounts: AccountsPort, sshAgents: SshAgentsPort },

  actions: {
    routes: [
      route('POST /v1/accounts/export', {
        minimum: 'operator',
        caller: 'person',
        capability: { capability: CAPABILITIES.fleet, axis: 'configure', boundProof: true },
        noStore: true,
        audit: { skip: 'the owner-value service records selected account names, included parts and outcome' },
        guard: { none: 'only the governed paired owner receives CSV after the exact selection passkey' },
        naturallyIdempotent: 'a single-use export proof admits one response; no response or receipt is retained',
      }),
      route('POST /v1/accounts/:id/reveal', {
        minimum: 'operator',
        caller: 'person',
        capability: { capability: CAPABILITIES.fleet, axis: 'configure', boundProof: true },
        noStore: true,
        audit: { skip: 'the reveal service records names and outcome only' },
        guard: {
          none: 'the governed owner receives one value after its subject-bound passkey; every other caller is refused',
        },
        naturallyIdempotent: 'every reveal requires a fresh one-use passkey; no response or receipt is retained',
      }),
      route('GET /v1/accounts', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/accounts/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('PUT /v1/accounts/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('POST /v1/accounts/:id/apart', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'records that two accounts are kept apart; recording it again changes nothing',
      }),
      route('POST /v1/accounts/:id/factors', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'a 2FA key label is unique per account; a repeat is refused as a duplicate label and adds nothing',
      }),
      route('DELETE /v1/accounts/:id/factors/:factor', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('PATCH /v1/accounts/:id/factors/:factor', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('POST /v1/accounts/:id/factors/seed', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/accounts/:id/factors/seed/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('GET /v1/accounts/:id/factors/seed/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/accounts/:id/factors/seed/:stage/commit', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SPENT,
      }),
      route('POST /v1/accounts/:id/factors/seed/:stage/confirm-in-app', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'a stage already on the agenda answers its same agenda item; a repeat raises no second one',
      }),
      route('POST /v1/accounts/:id/merge', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'the merged-away account is gone after the first call; a repeat finds it missing, is refused and changes nothing',
      }),
      route('POST /v1/accounts/:id/password/generate', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE_PROMPTS_AS_USE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'not repeatable: each call makes a new password and keeps the old one, so a repeat is a second change the owner asked for',
      }),
      route('GET /v1/accounts/:id/history', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      // Archive and unarchive only ever NARROW what ferrets may do (an archived account reads as Never; unarchive returns to
      // Ask first), so neither takes a passkey; both are the owner's own acts.
      route('POST /v1/accounts/:id/archive', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'archiving an archived account changes nothing',
      }),
      route('POST /v1/accounts/:id/unarchive', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'unarchiving an account that is not archived changes nothing',
      }),
      // SSH KEY ACCOUNTS (W3-3b): every write is the owner's; a host key is pinned only by the owner confirming its fingerprint.
      route('POST /v1/accounts/:id/ssh-key', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'not repeatable: pasting the same key again changes nothing, and Make one makes a new key each time the owner asks',
      }),
      route('POST /v1/accounts/:id/ssh-servers', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'a server is added once; a repeat is refused as already there and adds nothing',
      }),
      route('DELETE /v1/accounts/:id/ssh-servers/:server', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('GET /v1/accounts/:id/ssh-servers/:server/host-key', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PUT /v1/accounts/:id/ssh-servers/:server/pin', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('GET /v1/ssh-grants', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/ssh-grants/:ask/answer', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'an answered request is closed: a repeat finds it gone and grants nothing; a yes never extends an earlier one',
      }),
      // A plan is only a plan: the grant agent records its load and teardown separately, never an SSH-success claim.
      route('POST /v1/ssh-plan', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.secrets,
        noStore: true,
        audit: {
          skip: 'the service records accounts.ssh-plan-issued; the agent records started/ended and signature count',
        },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'a repeated plan reads the current accounts and answers the same command; a second ask finds the standing request',
      }),
      route('POST /v1/accounts/:id/rename', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'renames to the given handle; a repeat finds the old handle gone, is refused and changes nothing',
      }),
      route('POST /v1/accounts/:id/sign-in-rules/revoke', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: 'revokes every rule of the account; a repeat finds none and changes nothing',
      }),
      route('POST /v1/accounts/:id/sign-ins', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'an account signs in at a place once; a repeat is refused as already there and adds nothing',
      }),
      route('POST /v1/accounts/imports', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/imports', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/accounts/imports/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('POST /v1/accounts/imports/:id/commit', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SPENT,
      }),
      route('PUT /v1/accounts/defaults', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW_CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('GET /v1/accounts/switches', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/docker-sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      // Off is written at once; on is a loosening, so the handler asks a paired device for its passkey first (a grant alone admits it).
      route('PUT /v1/accounts/docker-sign-in', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW_CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('PUT /v1/accounts/:id/switch', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW_CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('GET /v1/accounts/hint', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/identity-links', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/sign-in-trees', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/sign-in-ways', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/accounts/sign-in-ways', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'forgets the steps of one address; forgetting it again changes nothing',
      }),
      route('DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'forgets one link; forgetting it again changes nothing',
      }),
      route('POST /v1/accounts/sign-ins/:signIn/identity-links/:identity/link-again', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'links a forgotten edge back; a repeat finds it no longer forgotten, is refused as stale and changes nothing',
      }),
      route('GET /v1/accounts/health', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      // The Git accounts Ferretry holds (token status, project keys, signing key): public facts read from Git accounts through
      // `accounts.git-view`, never a token or a private key. The owner's view, like the list it joins.
      route('GET /v1/accounts/git-accounts', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/look-alike', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/accounts/seed-stages/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/accounts/sign-ins/:signIn', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('PUT /v1/accounts/sign-ins/:signIn', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('POST /v1/accounts/sign-ins/:signIn/recipe/proposals/:proposalId', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'answers a proposal once; a repeat finds it answered, is refused and changes nothing',
      }),
      route('GET /v1/copy-rules', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/copy-rules', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
        naturallyIdempotent: 'never makes a rule: every call is refused with the passkey-needed answer',
      }),
      route('DELETE /v1/copy-rules/:ruleId', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.terminal,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('GET /v1/copy-rules/settings', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PUT /v1/copy-rules/settings', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('POST /v1/copy-rules/settings/stages', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('POST /v1/copy-rules/settings/stages/:stage/commit', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.terminal,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SPENT,
      }),
      route('GET /v1/copy-rules/stages', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/copy-rules/stages', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/copy-rules/stages/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('GET /v1/copy-rules/stages/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/copy-rules/stages/:stage/bind', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
        naturallyIdempotent: 'binds the stage to this device; binding it again to the same device changes nothing',
      }),
      route('POST /v1/copy-rules/stages/:stage/commit', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.terminal,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SPENT,
      }),
      route('GET /v1/phone-approvals', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      // DEVICE CODES (W3-2): the owner's card reads the request (the code lives nowhere else) and says "Not me".
      route('GET /v1/device-codes', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/copy-saves', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/copy-saves/:saveId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/copy-saves/:saveId/save', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'a save is spent by its first answer; a repeat finds it answered and writes nothing',
      }),
      route('POST /v1/copy-saves/:saveId/decline', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
        naturallyIdempotent: 'a declined save stays declined; a repeat answers the same final save',
      }),
      route('POST /v1/ferrets/:ferretId/device-codes/:requestId/dismiss', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
        naturallyIdempotent: 'a dismissed request stays dismissed; a repeat answers the same final request',
      }),
      // The just-in-time grant (W1-9): the cards the Requests modal draws, and the owner's yes or no to one. A card names
      // accounts, so both need the secrets permission; a yes at strength `passkey` also claims a fresh `approve-sign-in-grant` proof.
      route('GET /v1/sign-in-grants', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      // Constrained npm uses return only Vault-masked output; Docker is refused until its helper channel is attested.
      route('POST /v1/account-run', {
        minimum: 'operator',
        caller: 'any',
        consultsGrants: true,
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
      }),
      route('POST /v1/sign-in-grants/:ask/answer', {
        minimum: 'operator',
        caller: 'person',
        capability: { ...USE.secrets, act: STEP_UP_ACTS.approveSignInGrant },
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'an answered request is closed: a repeat finds it gone and grants nothing; a yes never extends an earlier one',
      }),
      // A stopped sign-in (W1-17): the cards the Requests modal draws (each with the machine's masked picture), and the owner's choice
      // for one. A card names an account and shows a window, so both need the secrets permission. The choice is never a value.
      route('GET /v1/sign-in-stops', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/sign-in-stops/:id/answer', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'an answered request is closed: a repeat finds it gone and does nothing',
      }),
      // CHANGE A PASSWORD (W4-1b): the Requests modal's cards and the owner's ONE yes; the owner's own ask (their passkeyed call IS the
      // yes); the owner's call on a new password that was typed but never proven; where a site changes a password. Never a value.
      route('GET /v1/password-changes', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/password-changes/:id/answer', {
        minimum: 'operator',
        caller: 'person',
        capability: { ...USE.secrets, act: STEP_UP_ACTS.approveSignInGrant },
        noStore: true,
        audit: { record: AUDIT.securityChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'an answered request is closed: a repeat finds it gone and changes nothing',
      }),
      route('POST /v1/accounts/:id/password/change', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent:
          'a change of this account that is already running answers busy; a repeat starts no second one',
      }),
      route('POST /v1/accounts/:id/password/pending/promote', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'after the first call there is no pending password: a repeat changes nothing',
      }),
      route('POST /v1/accounts/:id/password/pending/discard', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: 'after the first call there is no pending password: a repeat changes nothing',
      }),
      route('PUT /v1/accounts/:id/change-url', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: { record: AUDIT.secretsChanged },
        guard: GUARD_NONE,
        naturallyIdempotent: SET,
      }),
      route('GET /v1/ferrets/:ferretId/copies', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/ferrets/:ferretId/phone-approvals/:approvalId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/ferrets/:ferretId/phone-approvals/:approvalId/refuse', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.terminal,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
        naturallyIdempotent: 'a refused approval stays refused; a repeat answers the same final approval',
      }),
      route('GET /v1/sign-in-rules', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/sign-in-rules/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('POST /v1/sign-in-rules/:id/narrow', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent:
          'refused unless strictly narrower; a repeat is no longer narrower, is refused and changes nothing',
      }),
      route('GET /v1/sign-in-rules/eligibility', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/sign-in-rules/stages', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent:
          'one stage per sign-in: a newer stage replaces the waiting one, so a repeat leaves one waiting stage of the same rule',
      }),
      route('DELETE /v1/sign-in-rules/stages/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('GET /v1/sign-in-rules/stages/:stage', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.secrets,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/accounts/:id/switch/stage', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent:
          'one stage per sign-in: a newer stage replaces the waiting one, so a repeat leaves one waiting stage of the same rule',
      }),
      route('DELETE /v1/accounts/:id/switch/codes', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: GONE,
      }),
      route('POST /v1/sign-in-rules/stages/:stage/bind', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: 'binds the stage to this device; a stage already bound to it answers itself again',
      }),
      route('POST /v1/sign-in-rules/stages/:stage/commit', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: SPENT,
      }),
      route('POST /v1/sign-in-rules/stages/:stage/confirm-in-app', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.secrets,
        noStore: true,
        audit: SKIP_BY_SERVICE,
        guard: GUARD_NONE,
        naturallyIdempotent: 'puts the stage in the app once; a repeat keeps the first asked-at time',
      }),
    ],
    agentTools: [
      tool('account_hint', {
        ...TOOL,
        capability: USE.secrets,
        guard: NO_VALUE,
        summary: 'list the saved sign-ins for a place',
      }),
      // SECURE COPY (docs/secure-copy.md): a value moves page/command → secure clipboard → terminal / page field / named
      // secret without entering the agent's context. Each tool parses its own call (the strict schemas are the contract's
      // `CopyCaptureSchema`, `SecurePasteInputSchema`, …) and answers a handle, a name, an origin, a length and a state.
      // SIGN IN (W1-13): the ferret names a site or a tool and maybe a word like "work"; the machine decides which account and
      // whether to ask. The answer holds a label, a profile, a request id or a reason: never a username or a value.
      tool('sign_in', {
        ...TOOL,
        capability: USE.secrets,
        guard: NO_VALUE,
        summary: 'sign in to a site or tool by name; you never name or see a username or password',
      }),
      // CHANGE A PASSWORD (W4-1b): the ferret names an account; the machine raises the owner's ONE request and changes nothing until
      // the owner says yes. The answer is a request id, "changed" or a stop: never a username or a value.
      tool('change_password', {
        ...TOOL,
        capability: USE.secrets,
        guard: NO_VALUE,
        summary: "ask the owner to change an account's password (one yes); you never see the old or the new one",
      }),
      tool('secure_copy', {
        ...TOOL,
        capability: USE.terminal,
        guard: NO_VALUE,
        summary: "seal a command's stdout or a page element as sealed:<name>; you see its length, never the value",
      }),
      tool('secure_list', {
        ...TOOL,
        capability: USE.terminal,
        guard: NO_VALUE,
        summary: 'list the copies this session holds',
      }),
      tool('secure_discard', { ...TOOL, capability: USE.terminal, guard: NO_VALUE, summary: 'let go of a copy now' }),
      tool('secure_paste', {
        ...TOOL,
        capability: USE.terminal,
        guard: NO_VALUE,
        summary: 'ask the owner to paste sealed:<name> into a terminal, a page field, a saved secret or an account',
      }),
      // ASKING TOOL: raises one card for the owner and changes nothing the owner has not allowed. A ferret's own call
      // only (a person's route has no agenda to raise on); it parses its own call (the contract's
      // `AccountProposeCallSchema`).
      tool('account_propose', {
        ...TOOL,
        capability: USE.secrets,
        guard: NO_VALUE,
        summary: "propose a sign-in's recipe and/or the browser identity it lives in; the owner decides",
      }),
    ],
    cli: [
      verb('copy ls', {
        summary: 'list the secure copies a session holds',
        args: [],
        options: [
          { flag: '-s, --session <id>', help: 'the session' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('copy rules ls', {
        summary: 'list the rules',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('copy rules add', {
        summary: 'make a paste rule: approve a route in advance',
        args: [],
        options: [
          { flag: '--from <source>', help: 'command:<program>, browser:<origin> or clipboard:<origin>' },
          { flag: '--to <destination>', help: 'terminal:<program>, browser:<origin> or secret:<NAME>' },
          { flag: '-s, --session <id>', help: 'only this session (default: any)' },
          { flag: '--count <n>', help: 'how many pastes it allows (default: no count)' },
          { flag: '--expires <time>', help: 'how long it lasts, like 30m, 2h or 7d (default: no expiry)' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('copy rules profile', {
        summary: 'let paste rules match programs in your own profile (on), or only ones the system installed (off)',
        args: [
          {
            name: 'state',
            help: 'on: a program from ~/.nix-profile, which any ferret can change, may match; off (the default)',
          },
        ],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('copy rules rm', {
        summary: 'end a paste rule',
        args: [{ name: 'id', help: 'the rule, by the start of its id' }],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('rules ls', {
        summary: 'list the sudo, su and doas rules, the account switches and the ones waiting for a passkey',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('rules add', {
        summary:
          'stage a sudo, su or doas rule; you approve it with your passkey in the app (a website sign-in uses the account switch)',
        args: [{ name: 'sign-in', help: 'the sign-in, as si_… (see `fy account site ls`)' }],
        options: [
          { flag: '--username', help: 'also type the username (default: the password only)' },
          { flag: '--totp', help: 'also let Ferretry type the 2FA code (needs --i-understand-one-factor)' },
          {
            flag: '--i-understand-one-factor',
            help: 'say "I understand this makes the sign-in one factor, with no one to approve a code."',
          },
          { flag: '--scope <scope>', help: 'any ferret (default), project:<uuid> or session:<id>' },
          {
            flag: '--expires <time>',
            help: 'how long it lasts, like 12h or 7d (default: 1 day; at most 7 days)',
          },
          { flag: '--uses <n>', help: 'at most this many fills (at least 1)' },
          { flag: '--open', help: "open the rule's page in this machine's browser to confirm with your passkey" },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('rules resume', {
        summary: 'approve a suspended rule again, with a new passkey',
        args: [{ name: 'rule', help: 'the rule, by the start of its id' }],
        options: [
          { flag: '--totp', help: 'also let Ferretry type the 2FA code (needs --i-understand-one-factor)' },
          {
            flag: '--i-understand-one-factor',
            help: 'say "I understand this makes the sign-in one factor, with no one to approve a code."',
          },
          { flag: '--open', help: "open the rule's page in this machine's browser to confirm with your passkey" },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('rules renew', {
        summary: 'approve a rule again for a new period, with a new passkey',
        args: [{ name: 'rule', help: 'the rule, by the start of its id' }],
        options: [
          { flag: '--totp', help: 'also let Ferretry type the 2FA code (needs --i-understand-one-factor)' },
          {
            flag: '--i-understand-one-factor',
            help: 'say "I understand this makes the sign-in one factor, with no one to approve a code."',
          },
          {
            flag: '--expires <time>',
            help: 'how long it lasts, like 12h or 7d (default: 1 day; at most 7 days)',
          },
          { flag: '--uses <n>', help: 'at most this many fills (at least 1)' },
          { flag: '--open', help: "open the rule's page in this machine's browser to confirm with your passkey" },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('rules widen', {
        summary: 'give a rule more (the username, the 2FA code, who, time or uses), with a new passkey',
        args: [{ name: 'rule', help: 'the rule, by the start of its id' }],
        options: [
          { flag: '--username', help: 'also type the username' },
          { flag: '--totp', help: 'also let Ferretry type the 2FA code (needs --i-understand-one-factor)' },
          {
            flag: '--i-understand-one-factor',
            help: 'say "I understand this makes the sign-in one factor, with no one to approve a code."',
          },
          { flag: '--scope <scope>', help: 'who may use it: any, project:<uuid> or session:<id>' },
          { flag: '--expires <time>', help: 'how long it lasts from now, like 7d (default: it ends when it did)' },
          { flag: '--uses <n>', help: 'at most this many fills (at least 1) (default: the uses it has left)' },
          { flag: '--open', help: "open the rule's page in this machine's browser to confirm with your passkey" },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('rules narrow', {
        summary: 'take something away from a rule: the 2FA code, time or uses; no passkey',
        args: [{ name: 'rule', help: 'the rule, by the start of its id' }],
        options: [
          { flag: '--drop-totp', help: 'stop typing the 2FA code' },
          { flag: '--expires <time>', help: 'end it this long from now, like 2h' },
          { flag: '--uses <n>', help: 'lower the cap on fills' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('rules rm', {
        summary: 'revoke a rule now, or every rule of an account; no passkey',
        args: [{ name: 'rule', help: 'the rule, by the start of its id', optional: true }],
        options: [
          { flag: '--account <account>', help: 'revoke every standing rule of this account instead' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('account run', {
        summary:
          'use an API-key account for npm queries, npm publish of /absolute/prepared.tgz, or docker push and pull',
        args: [
          { name: 'tool', help: 'npm or docker' },
          { name: 'args', help: "the program's own arguments, after --", variadic: true },
        ],
        options: [
          {
            flag: '--registry <host>',
            help: "the registry host, one of the account's sites (default: the tool's own)",
          },
        ],
      }),
      verb('account ls', {
        default: true,
        summary: 'list the accounts, with their 2FA keys and sign-ins',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol document instead of the human listing' }],
      }),
      verb('account add', {
        summary: 'save a new account; type the password with echo off',
        args: [{ name: 'id', help: 'the account’s id: a short name you choose' }],
        options: [
          { flag: '--label <text>', help: 'the name you read it by, e.g. "sudo on studio-box"' },
          { flag: '--username <text>', help: 'the username (plain text, shown on items)' },
          { flag: '--no-password', help: 'save it without a password for now' },
          { flag: '--domain <host>', help: 'where the sign-in happens, e.g. accounts.google.com (repeatable)' },
          { flag: '--for <host>', help: 'what it is for, e.g. app.vercel.com (repeatable)' },
          { flag: '--tool <program>', help: 'terminal: the program asking, e.g. sudo, ssh' },
          { flag: '--host <machine>', help: 'terminal: the machine it runs on' },
          { flag: '--dest <machine>', help: 'terminal: where ssh, scp or sftp go' },
          { flag: '--method <kind>', help: 'how it signs in: password, google, github, microsoft, apple, sso' },
          { flag: '--sso-name <text>', help: 'with --method sso: the provider as its button says it, e.g. Okta' },
          { flag: '--via <id>', help: "with a provider method: the provider's account, e.g. GOOGLE_SAM" },
        ],
      }),
      verb('account import', {
        summary:
          'read logins from a 1Password, Bitwarden, Chrome, Apple or KeePass CSV export and list them; you save them in the app',
        args: [{ name: 'file', help: 'the CSV export; read on this machine' }],
      }),
      verb('account edit', {
        summary: 'change the fields named; the rest are kept',
        args: [{ name: 'id', help: 'the account to change' }],
        options: [
          { flag: '--label <text>', help: 'a new label' },
          { flag: '--username <text>', help: 'a new username' },
          { flag: '--no-username', help: 'remove the username' },
          { flag: '--password', help: 'replace the password (typed at a hidden prompt)' },
          { flag: '--totp', help: '(moved) a 2FA seed is saved with `account factor add <id> --totp`' },
        ],
      }),
      verb('account password generate', {
        summary: 'make a new password inside the daemon and keep it as the current one (the old one is kept)',
        args: [{ name: 'id', help: 'the account' }],
        options: [
          { flag: '--words', help: 'four words with a separator instead of 24 characters' },
          { flag: '--pin', help: '8 digits' },
          { flag: '--length <n>', help: 'characters, words or digits' },
          { flag: '--separator <s>', help: 'between words: - . _ a space, or empty' },
          { flag: '--maxlength <n>', help: 'the field limit of the site' },
          { flag: '--rules <text>', help: 'the passwordrules text of the site' },
          { flag: '-y, --yes', help: 'do not ask before replacing the current password' },
        ],
      }),
      verb('account password change', {
        summary:
          "change an account's password on its site: the machine types a new one it makes, the old stays current until a sign-in with the new works",
        args: [{ name: 'id', help: 'the account' }],
        options: [
          { flag: '--ferret <name>', help: "the ferret whose browser session the machine\'s window belongs to" },
          { flag: '--site <host>', help: 'the site, when the account signs in at several' },
          { flag: '-y, --yes', help: 'do not ask first' },
        ],
      }),
      verb('account password change-url', {
        summary: 'record where a site changes a password, for a site with no /.well-known/change-password',
        args: [
          { name: 'id', help: 'the account' },
          { name: 'url', help: "an https address on the account's own site, or - to forget it" },
        ],
      }),
      verb('account password promote', {
        summary:
          'make a new password that was typed but never proven the current one (check the site accepts it first)',
        args: [{ name: 'id', help: 'the account' }],
        options: [{ flag: '-y, --yes', help: 'do not ask first' }],
      }),
      verb('account password discard', {
        summary: 'forget a new password that was typed but never proven; the current one is untouched',
        args: [{ name: 'id', help: 'the account' }],
        options: [{ flag: '-y, --yes', help: 'do not ask first' }],
      }),
      verb('account rename', {
        summary: 'change a handle; the values follow it',
        args: [
          { name: 'id', help: 'the account to rename' },
          { name: 'new-id', help: 'its new id' },
        ],
      }),
      verb('account rm', {
        summary: 'delete an account with its sign-ins and 2FA keys',
        args: [{ name: 'id', help: 'the account to remove' }],
        options: [{ flag: '-y, --yes', help: 'do not ask first' }],
      }),
      verb('account merge', {
        summary: 'fold the account FROM into KEEP: its sign-ins and 2FA keys move, then it is gone',
        args: [
          { name: 'keep', help: 'the account to keep' },
          { name: 'from', help: 'the account folded into it' },
        ],
        options: [{ flag: '-y, --yes', help: 'do not ask first' }],
      }),
      verb('account apart', {
        summary: 'say two accounts are different, so look-alike and merge hints stop pairing them',
        args: [
          { name: 'id', help: 'the account that holds the two looks-alike accounts' },
          { name: 'other', help: 'the account it is deliberately not the same as' },
        ],
      }),
      verb('account look-alike', {
        summary: 'groups of accounts with the same username and password (handles only), which may be one account',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol document instead' }],
      }),
      verb('account hint', {
        summary: 'what a ferret is told about signing in to a site: label, method, domains, username; never a value',
        args: [{ name: 'site', help: 'the website the sign-in is for' }],
        options: [{ flag: '--json', help: 'print the protocol document instead' }],
      }),
      verb('account ways ls', {
        default: true,
        summary: 'the sites Ferretry knows the steps of, the one that worked last first; never a name or a password',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol document instead' }],
      }),
      verb('account ways forget', {
        summary: 'forget the steps of ONE exact address (https://example.com); no account is touched',
        args: [{ name: 'address', help: 'the exact start address, scheme and host, nothing after it' }],
        options: [{ flag: '--json', help: 'print the protocol document instead' }],
      }),
      verb('account default set', {
        summary: 'use ACCOUNT for KEY: a site host, or --project / --folder',
        args: [
          { name: 'key', help: 'which default to set (a site or a kind of sign-in)' },
          { name: 'account', help: 'the account that becomes the default' },
        ],
        options: [
          { flag: '--project <name>', help: 'KEY is a board project' },
          { flag: '--folder <path>', help: 'KEY is a folder' },
        ],
      }),
      verb('account default rm', {
        summary: 'stop using a default for KEY',
        args: [{ name: 'key', help: 'which default to clear' }],
        options: [
          { flag: '--project <name>', help: 'KEY is a board project' },
          { flag: '--folder <path>', help: 'KEY is a folder' },
        ],
      }),
      verb('account site ls', {
        default: true,
        summary: 'list the sign-ins (one account, or all), each with its si_ id',
        args: [{ name: 'account', help: 'the account whose sign-in sites to list', optional: true }],
        options: [{ flag: '--json', help: 'print the sign-ins as JSON instead' }],
      }),
      verb('account site add', {
        summary: 'add a place this account signs in',
        args: [{ name: 'account', help: 'the account the sign-in site belongs to' }],
        options: [
          { flag: '--domain <host>', help: 'where the sign-in happens, e.g. accounts.google.com (repeatable)' },
          { flag: '--for <host>', help: 'what it is for, e.g. app.vercel.com (repeatable)' },
          { flag: '--tool <program>', help: 'terminal: the program asking, e.g. sudo, ssh' },
          { flag: '--host <machine>', help: 'terminal: the machine it runs on' },
          { flag: '--dest <machine>', help: 'terminal: where ssh, scp or sftp go' },
          { flag: '--method <kind>', help: 'how it signs in: password, google, github, microsoft, apple, sso' },
          { flag: '--sso-name <text>', help: 'with --method sso: the provider as its button says it, e.g. Okta' },
          { flag: '--via <id>', help: "with a provider method: the provider's account, e.g. GOOGLE_SAM" },
          {
            flag: '--auto-apply-recipe <on|off>',
            help: "let a ferret's recipe proposal for this sign-in apply without asking",
          },
        ],
      }),
      verb('account site edit', {
        summary: 'change the parts named; the rest are kept',
        args: [{ name: 'sign-in', help: 'the sign-in to change' }],
        options: [
          { flag: '--domain <host>', help: 'REPLACE where the sign-in happens, e.g. accounts.google.com (repeatable)' },
          { flag: '--for <host>', help: 'REPLACE what it is for, e.g. app.vercel.com (repeatable)' },
          { flag: '--tool <program>', help: 'terminal: REPLACE the program asking, e.g. sudo, ssh' },
          { flag: '--host <machine>', help: 'terminal: REPLACE the machine it runs on' },
          { flag: '--dest <machine>', help: 'terminal: REPLACE where ssh, scp or sftp go' },
          { flag: '--method <kind>', help: 'how it signs in: password, google, github, microsoft, apple, sso' },
          { flag: '--sso-name <text>', help: 'with --method sso: the provider as its button says it, e.g. Okta' },
          { flag: '--via <id>', help: "with a provider method: the provider's account, e.g. GOOGLE_SAM" },
          { flag: '--no-via', help: 'sign in via no account' },
          {
            flag: '--auto-apply-recipe <on|off>',
            help: "let a ferret's recipe proposal for this sign-in apply without asking",
          },
        ],
      }),
      verb('account site rm', {
        summary: 'remove a sign-in; the account stays',
        args: [{ name: 'sign-in', help: 'the sign-in to remove' }],
        options: [{ flag: '-y, --yes', help: 'do not ask first' }],
      }),
      verb('account site recipe show', {
        default: true,
        summary: 'the recipe, what was seen when it was typed, and each waiting proposal as a change',
        args: [{ name: 'sign-in', help: 'the sign-in whose recipe to show' }],
        options: [{ flag: '--json', help: 'print the sign-in as JSON instead' }],
      }),
      verb('account site recipe set', {
        summary: 'replace the recipe with Markdown from a file, or from standard input with --file -',
        args: [{ name: 'sign-in', help: 'the sign-in to give a recipe' }],
        options: [{ flag: '--file <path>', help: 'the Markdown file, or - for standard input' }],
      }),
      verb('account site recipe clear', {
        summary: 'remove the recipe',
        args: [{ name: 'sign-in', help: 'the sign-in whose recipe to clear' }],
      }),
      verb('account site recipe approve', {
        summary: "make a ferret's proposal the recipe",
        args: [
          { name: 'sign-in', help: 'the sign-in whose recipe to approve' },
          { name: 'proposal-id', help: 'the proposal to approve' },
        ],
      }),
      verb('account site recipe decline', {
        summary: "turn a ferret's proposal down; the recipe stays as it is",
        args: [
          { name: 'sign-in', help: 'the sign-in whose recipe to decline' },
          { name: 'proposal-id', help: 'the proposal to decline' },
        ],
      }),
      verb('account factor ls', {
        default: true,
        summary: 'list the 2FA keys (one account, or all), each with its tf_ id',
        args: [{ name: 'account', help: 'the account whose 2FA keys to list', optional: true }],
        options: [{ flag: '--json', help: 'print the keys as JSON instead' }],
      }),
      verb('account factor add', {
        summary: 'add a 2FA key: --totp saves a seed (confirmed with your passkey), the others hold no value',
        args: [{ name: 'account', help: 'the account the 2FA key belongs to' }],
        options: [
          {
            flag: '--totp',
            help: 'a TOTP key Ferretry makes codes from (typed at a hidden prompt, then confirmed in the app)',
          },
          { flag: '--authenticator', help: 'a TOTP app only you hold: Ferretry stores no seed, you type its codes' },
          { flag: '--sms', help: 'a code by text message' },
          { flag: '--ends-with <digits>', help: 'with --sms: the last 2 to 4 digits of the number' },
          { flag: '--email', help: 'a code by email' },
          { flag: '--to <address>', help: 'with --email: where it arrives, as it is shown' },
          { flag: '--push', help: 'an approval on your phone' },
          { flag: '--app <name>', help: 'with --push: okta-verify, microsoft-authenticator, google, duo, other' },
          { flag: '--security-key', help: 'a hardware key you tap' },
          { flag: '--label <text>', help: 'what you call it, e.g. "Authy backup" (required, except with --totp)' },
          {
            flag: '-s, --session <id>',
            help: "with --totp: the session whose item in the app's Inbox confirms it (defaults to the current session; at your own terminal, your most recently active one)",
          },
          { flag: '--i-understand-totp', help: 'with --totp: skip the typed "yes" after the 2FA warning' },
        ],
      }),
      verb('ssh-plan', {
        summary:
          "what Ferretry's ssh shim runs: asks the daemon about this ssh command and prints the program to run (the `ssh` on a ferret's PATH calls it)",
        args: [{ name: 'args', help: "ssh's own arguments, after --", variadic: true }],
        options: [],
      }),
      verb('account factor rm', {
        summary: 'remove a 2FA key; for one whose seed Ferretry holds, the seed goes with it',
        args: [
          { name: 'account', help: 'the account the 2FA key belongs to' },
          { name: 'factor', help: 'the 2FA key to remove' },
        ],
        options: [{ flag: '-y, --yes', help: 'do not ask first' }],
      }),
    ],
  },

  ui: {
    settings: [
      settingsTab('accounts', { icon: 'user-round', group: 'sites', label: 'Accounts', order: 40 }),
      settingsTab('secure-copy', { icon: 'copy', group: 'sites', label: 'Secure copy', order: 41 }),
    ],
    renderers: [renderer('ask', { source: 'sign-in-approval' })],
    // Access's Add device page offers this slot under each paired device's Revoke (its app half's device-note-slot.ts):
    // how many standing sign-in rules the device's passkey approved, because revoking it suspends them.
    // The Vault's input card offers `vault.input-settled` after a saved account settled it (its contract/input-slots.ts):
    // "Don't ask again" for the sign-in the tap used, the owner's own sheet, approved with the passkey.
    panels: [
      panel(ACCESS_DEVICE_NOTE_SLOT, { id: 'device-rule-note', order: 10 }),
      panel(INPUT_SETTLED_SLOT, { id: 'sign-in-rule-offer', order: 10 }),
      // "Always use for <project>" after a hand tap, under the same settled card (the owner's tap writes the default).
      panel(INPUT_SETTLED_SLOT, { id: 'always-use', order: 20 }),
      // "Set up automatic codes" under a card that asks for a code (`vault.input-card-codes`, its contract/input-card-slots.ts).
      panel(INPUT_CARD_CODES_SLOT, { id: 'input-codes', order: 10 }),
      // "Signed-in accounts" under each browser identity in Settings › Browser (Browsers' contract/slots.ts): the graph's edges.
      panel(BROWSER_IDENTITY_ACCOUNTS_SLOT, { id: 'identity-accounts', order: 10 }),
    ],
  },

  permissions: {
    // `downloads`: the SSH key agents' sockets, public keys and one pinned `known_hosts` per server. `agent-homes`: the exact scope of the `ssh` shim. `imports`: the fenced read-only root tarballs are snapshotted through for the npm phase.
    roots: ['downloads', 'agent-homes', 'imports'],
    setMode: true,
    // `ssh-agent` and `ssh-add` (the PRIVATE KEY on stdin), `ssh-keygen -y` (a pasted key's public half, on stdin), `ssh-keyscan` (the host keys a server shows, for the owner to confirm); `ps` lists processes once at boot (macOS). `npm` and `node`: only the constrained npm phase runs; : only the constrained push and pull.
    spawn: ['ssh-agent', 'ssh-add', 'ssh-keygen', 'ssh-keyscan', 'ps', 'npm', 'node', 'docker'],
    // docker's registry login is answered over a peer-attested socket the kernel checks (docs/secrets.md): Accounts alone may hold this.
    helperChannel: true,
    // The real programs are found outside the state home (never a shim of a ferret's).
    hostFacts: true,
    which: true,
    checkDirectory: true,
    cliEnvReads: ['PWD'],
  },

  /** Never reached by a ferret, through any root: the sealed login secrets and the account records (`PrivacyDecl`). */
  privacy: {
    private: ['login-secrets.json', 'accounts.json', 'identity-links.json', 'sign-in-ways.json'],
  },
  data: {
    state: [
      /** The index only: every value is sealed in the Vault under its sealed name. */
      defineState({ name: 'accounts', path: 'accounts.json', store: 'json', format: 1, mode: 0o600 }),
      /** The values themselves, sealed by the Vault (`LOGIN_SECRETS`). */
      LOGIN_SECRETS.state,
      /** The account → browser-identity graph (W-124): keys, ids and times, never a value. */
      defineState({ name: 'identity-links', path: 'identity-links.json', store: 'json', format: 1, mode: 0o600 }),
      /** The way of each site the owner signs in to: addresses and kinds and two dates, never a value (docs/input-requests.md). */
      // At most 200 ways of 12 steps; a step is an address of at most 300 characters and a kind, so the largest honest file is about
      // 1 MiB: the cap is twice that and stops anything else from growing the file.
      defineState({
        name: 'sign-in-ways',
        path: 'sign-in-ways.json',
        store: 'json',
        maxBytes: 2 * 1024 * 1024,
        format: 1,
        mode: 0o600,
      }),
      defineState({ name: 'sign-in-rules', path: 'sign-in-rules.json', store: 'json', format: 1 }),
      // At most 64 bounded rules with their kept passkey assertions; cap the physical document as well.
      defineState({
        name: 'project-sign-in-rules',
        path: 'project-sign-in-rules.json',
        store: 'json',
        maxBytes: 4 * 1024 * 1024,
        format: 1,
      }),
      defineState({ name: 'copy-rules', path: 'copy-rules.json', store: 'json', format: 1 }),
    ],
    config: [
      defineConfig({
        file: 'accounts.yaml',
        schema: AccountsConfigSchema,
        axis: 'configure',
        // Only an ADDED or CHANGED line is a lasting choice made in the owner's name; removing one never is.
        loosens: (before, after) => [
          ...accountDefaultsDifferences(before ?? {}, after, 'added-or-changed'),
          ...accountSwitchDifferences(before ?? {}, after),
          ...signInApprovalDifferences(before ?? {}, after),
          ...dockerSignInDifferences(before ?? {}, after),
        ],
      }) as ConfigDef,
    ],
    readModels: ['sign-ins'],
    publishes: [SignInsChanged],
    /** A revoked or idle-expired device's standing rules are suspended (P124); Access's event, read through its contract. */
    subscribes: [DevicesChanged, FerretsChanged],
  },

  hooks: {
    /** Git accounts answers what the list shows of a connected Git account: public facts only (W4-5). */
    offers: [{ hook: AccountsGitView }],
    takes: [
      { hook: RedactionSources, key: 'source' },
      /** The Vault's `push: true` raise and `input_wait` on a `pa_` id are answered here: an approval is a sign-in's. */
      { hook: InputPhoneApprovals, key: 'phone' },
      /** The Vault's paste draws on the copies, the owner's paste rules and the takeover check, all Accounts'. */
      { hook: InputSecureCopies, key: 'copy' },
      /** The Vault's input card offers saved logins, Save-as, the card order and sign-in facts from the account store. */
      { hook: InputSavedLogins, key: 'saved' },
      /** The Vault's copy to another machine carries the accounts part: Accounts opens, seals and files it (W4-4b). */
      { hook: SecretCloneParts, key: 'accounts' },
      /** Access issues a passkey challenge for a staged act only through the plugin that staged it (G83): each act is Accounts'. */
      { hook: StepUpStages, key: 'add-2fa-key' },
      { hook: StepUpStages, key: 'approve-sign-in-rule' },
      { hook: StepUpStages, key: 'approve-paste-rule' },
      /** Every ferret's PATH starts with Ferretry's `ssh` (W3-3b). */
      { hook: LaunchParts },
    ],
  },
});
