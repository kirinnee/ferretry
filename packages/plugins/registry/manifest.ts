import { ACTIONS_ROW_SLOT, FerretsPort } from '@ferretry/core-ferrets/contract';
import { GITHUB_HOSTS } from './contract/github.ts';
import { githubRoutesDeclaration } from './manifest/github.ts';
import { publicInstallRoutesDeclaration } from './manifest/public-install.ts';
import { siteRoutesDeclaration } from './manifest/sites.ts';
import { linkOpenRoutesDeclaration } from './manifest/link-open.ts';
import { pullsRoutesDeclaration } from './manifest/pulls.ts';
import { Credentials, GatePort } from '@ferretry/core-gate/contract';
import { VaultPort, SealedDocumentsPort } from '@ferretry/core-vault/contract';
import {
  RegistryLinkKeys,
  RegistryInstallPrefs,
  RegistryFirstSeen,
  RegistryFindIndexState,
  RegistryPulls,
  RegistrySites,
} from './contract/storage.ts';
import { RegistryConfigFile } from './contract/config.ts';
import { defineState, SessionModes } from '@ferretry/kernel/contract';
import { definePlugin, memberRoute, panel, route, screen, verb } from '@ferretry/kernel/manifest';
import { AccessPort } from '@ferretry/plugin-access/contract';
import { ConnectionsPort } from '@ferretry/plugin-connections/contract';
import { MCP_INSTALL_SLOT, MCP_ROW_SLOT, McpPort } from '@ferretry/plugin-mcp/contract';
import { ProjectsPort } from '@ferretry/plugin-projects/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { SKILLS_ADD_SLOT, SKILLS_ROW_SLOT, SkillsPort } from '@ferretry/plugin-skills/contract';
import {
  AUDIT,
  REGISTRIES_WORDS,
  RegistryChanged,
  RegistryPort,
  ShareWindowPort,
  RegistryItems,
  RegistryParts,
  RegistryFindSources,
  CONFIGURE,
  GUARD_NONE,
  NARROW,
  SKIP_READ,
  SKIP_UNRECORDED,
  USE,
} from './contract/index.ts';
// Package-internal wire: the bodies each member route parses and answers, which the member-surface hash covers (§9.6).
import {
  SharedRegistryItemSchema,
  SharedContractSchema,
  SharedMeSchema,
  SharedRedeemRequestSchema,
  SharedRedeemResponseSchema,
  SignedRegistryItemVersionsSchema,
  SignedRegistryManifestSchema,
} from './contract/wire/index.ts';
import {
  PasskeyOptionsRequestSchema,
  PasskeyRegistrationOptionsSchema,
  PasskeyRegistrationSchema,
  PasskeyViewSchema,
  StepUpAssertionSchema,
  StepUpOptionsSchema,
  UnlockGrantedSchema,
} from './contract/wire/member-passkeys.ts';

/**
 * Registries (§2.3): share your setup — MCP servers, skills, shells, recipes, layouts — with other daemons and people.
 * Off: nothing is shared; your items still work.
 *
 * Routes copied from today's `runtime/mounts/{shared-registries,registry-members,registry-links,registry-installs}.ts`;
 * member routes from `registry-members/shared-routes.ts`. `/v1/projects` and `/v1/skills*` (mounted from `registries.ts`
 * today) are Projects' and Skills', not declared here — see the slice report.
 * Every registry is signed by the publisher's daemon identity; installing shows every file and command in full and
 * asks your yes for anything that runs one; a pin never auto-updates.
 */
export default definePlugin({
  id: 'registry',
  title: 'Registry',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['session-mode', 'credential-provider', 'item', 'command', 'view'],
  words: REGISTRIES_WORDS,

  needs: { access: AccessPort, gate: GatePort, vault: VaultPort, sealed: SealedDocumentsPort },
  /** Projects is optional: off, an install can only target the project folders the item providers name. */
  // Skills: the app half reads the skills.add slot's props shape (add-skills page) and Skills' machine inventory (`GET /v1/skills`).
  // Ferrets: the app half contributes the "Add skills…" row to its `ferrets.actions-row` slot; off, the menu has no such row.
  uses: {
    connections: ConnectionsPort,
    ferrets: FerretsPort,
    projects: ProjectsPort,
    skills: SkillsPort,
    runtimes: RuntimesPort,
    // MCP: the app half contributes to the `mcp.row` and `mcp.install` slots and reads their props shape; off, the tab has no such controls.
    mcp: McpPort,
  },
  provides: { registries: RegistryPort, shareWindow: ShareWindowPort },

  // The install mapping offers the person the NAMES of their secrets for a `${secret:NAME}` placeholder (never a value),
  // behind the secrets-use grant. Registries mints no Vault secret and writes none: its link keys are its own sealed documents.
  // `network`: the link store's hosts, answered by the daemon half's `link-store` resolver (configured store, directory origin, remembered link stores).
  permissions: { secretNamePicker: true, network: [{ resolver: 'link-store' }, ...GITHUB_HOSTS], publicWeb: true },

  actions: {
    routes: [
      route('PUT /v1/registries/:id/visibility', {
        naturallyIdempotent: 'sets visibility to the requested state; repeating it leaves the same public access',
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryPublicChanged },
        guard: GUARD_NONE,
      }),
      route('GET /v1/registries/:id/public-link', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      ...githubRoutesDeclaration,
      ...publicInstallRoutesDeclaration,
      ...siteRoutesDeclaration,
      ...linkOpenRoutesDeclaration,
      ...pullsRoutesDeclaration,
      route('POST /v1/registry-installs/machine/preview', {
        naturallyIdempotent: 'only holds a bounded, expiring review for its caller; it never applies any part',
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-installs/machine', {
        naturallyIdempotent: 'a successful apply consumes its caller-bound preview; repeating it cannot install twice',
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.fleetConfigured },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-installs/machine/:installId', {
        naturallyIdempotent: 'removing an install that is gone answers 404; no part is removed twice',
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.fleetConfigured },
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registry-installs/machine/:installId', {
        naturallyIdempotent: 'sets stay or skip for one install; repeating the same choice leaves the same preference',
        minimum: 'operator',
        caller: 'person',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-find', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-find/:id', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-installs', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-installs/targets', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-installs/project', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.filesystem,
        noStore: true,
        audit: { record: AUDIT.fleetConfigured },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-installs/project/:installId', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.filesystem,
        noStore: true,
        audit: { record: AUDIT.fleetConfigured },
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registry-installs/project/:installId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.filesystem,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-installs/project/preview', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.filesystem,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-installs/runtime', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.fleetConfigured },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-installs/runtime/:installId', {
        minimum: 'operator',
        caller: 'person',
        capability: CONFIGURE.fleet,
        noStore: true,
        audit: { record: AUDIT.fleetConfigured },
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registry-installs/runtime/:installId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-installs/runtime/preview', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.fleet,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-items', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-items/:itemId', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-items/:itemId/changes', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PUT /v1/registry-items/:itemId/current', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-items/:itemId/versions', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-items/:itemId/versions/:version', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registry-items/:itemId/versions/:version', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-items/:itemId/versions/preview', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-items/quick-add', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-items/quick-add/undo', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-links', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-links', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryLinkMinted },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-links/:linkId', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.sharing,
        noStore: true,
        audit: { record: AUDIT.registryLinkEnded },
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-links/:linkId', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registry-links/:linkId', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.sharing,
        noStore: true,
        audit: { record: AUDIT.registryLinkChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-links/:linkId/copy', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.sharing,
        noStore: true,
        audit: { record: AUDIT.registryLinkCopied },
        guard: GUARD_NONE,
      }),
      route('PUT /v1/registry-links/:linkId/version', {
        minimum: 'operator',
        caller: 'person',
        capability: NARROW.sharing,
        noStore: true,
        audit: { record: AUDIT.registryLinkMoved },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-links/preview', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-links/store', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-members', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-members/:memberId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryMemberRevoked },
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registry-members/:memberId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryMemberRenamed },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-members/:memberId/registries/:registryId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryMemberRegistryRemoved },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-members/:memberId/keys/:keyId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryMemberKeyRemoved },
        guard: GUARD_NONE,
      }),
      route('GET /v1/registry-shares', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registry-shares', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryShareMinted },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-shares/:shareId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryShareEnded },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-shares/:shareId/members', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        naturallyIdempotent:
          'removes the identities the code made; a repeat finds none left (or finishes the ones that failed) and changes nothing else',
        audit: { record: AUDIT.registryMemberRevoked },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registry-shares/:shareId/new-passkey', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryShareNewPasskeyCleared },
        guard: GUARD_NONE,
      }),
      route('PUT /v1/registry-shares/:shareId/new-passkey', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryShareNewPasskeyMarked },
        guard: GUARD_NONE,
      }),
      route('GET /v1/registries', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      route('POST /v1/registries', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registries/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('PATCH /v1/registries/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registries/:id/export', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryExported },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registries/:id/items', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('DELETE /v1/registries/:id/items/:itemId', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registries/:id/items/:itemId/versions', {
        minimum: 'operator',
        caller: 'person',
        capability: USE.sharing,
        noStore: true,
        audit: { record: AUDIT.registryChanged },
        guard: GUARD_NONE,
      }),
      route('POST /v1/registries/:id/items/preview', {
        minimum: 'operator',
        caller: 'any',
        capability: USE.sharing,
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
    ],
    memberRoutes: [
      memberRoute('GET /v1/shared/public/:registryId/manifest', {
        response: SignedRegistryManifestSchema,
        member: 'guest',
        registry: 'path',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/public/:registryId/items/:itemId/versions', {
        response: SignedRegistryItemVersionsSchema,
        member: 'guest',
        registry: 'path',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/public/:registryId/items/:itemId/:version', {
        response: SharedRegistryItemSchema,
        member: 'guest',
        registry: 'path',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/registries/:registryId/items/:itemId/:version', {
        response: SharedRegistryItemSchema,
        member: 'unlocked',
        registry: 'path',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/registries/:registryId/items/:itemId/versions', {
        response: SignedRegistryItemVersionsSchema,
        member: 'unlocked',
        registry: 'path',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/registries/:registryId/manifest', {
        response: SignedRegistryManifestSchema,
        member: 'unlocked',
        registry: 'path',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/contract', {
        response: SharedContractSchema,
        member: 'unlocked',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('GET /v1/shared/me', {
        response: SharedMeSchema,
        member: 'unlocked',
        noStore: true,
        audit: SKIP_READ,
        guard: GUARD_NONE,
      }),
      memberRoute('DELETE /v1/shared/me/keys/self', {
        member: 'unlocked',
        noStore: true,
        audit: { record: AUDIT.registryMemberKeyRemoved },
        guard: GUARD_NONE,
      }),
      memberRoute('POST /v1/shared/passkeys', {
        request: PasskeyRegistrationSchema.omit({ confirmation: true }),
        response: PasskeyViewSchema,
        member: 'key',
        noStore: true,
        audit: { record: AUDIT.registryMemberPasskeyAdded },
        guard: GUARD_NONE,
      }),
      memberRoute('POST /v1/shared/passkeys/options', {
        request: PasskeyOptionsRequestSchema,
        response: PasskeyRegistrationOptionsSchema,
        member: 'key',
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
      memberRoute('POST /v1/shared/redeem', {
        request: SharedRedeemRequestSchema,
        response: SharedRedeemResponseSchema,
        member: 'unlocked',
        noStore: true,
        audit: { record: AUDIT.registryMemberJoined },
        guard: GUARD_NONE,
      }),
      memberRoute('POST /v1/shared/unlock', {
        request: StepUpAssertionSchema.omit({ rotation: true }),
        response: UnlockGrantedSchema,
        member: 'key',
        noStore: true,
        audit: { record: AUDIT.registryMemberUnlocked },
        guard: GUARD_NONE,
      }),
      memberRoute('POST /v1/shared/unlock/options', {
        request: PasskeyOptionsRequestSchema,
        response: StepUpOptionsSchema,
        member: 'key',
        noStore: true,
        audit: SKIP_UNRECORDED,
        guard: GUARD_NONE,
      }),
    ],
    cli: [
      verb('item ls', {
        summary: 'search every list, one page at a time: the same rows as the Find screen',
        args: [],
        options: [
          { flag: '--type <kind>', help: 'only mcp, skill, tool or plugin' },
          { flag: '--search <text>', help: 'exact name first, then starts-with, then text matches' },
          { flag: '--list <id>', help: 'only one list' },
          { flag: '--downloaded', help: 'only what is already downloaded here' },
          { flag: '--limit <n>', help: 'rows in a page (1 to 200, default 50)' },
          { flag: '--cursor <cursor>', help: 'the cursor a page gave for the next one' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('item show', {
        summary: 'one item: what it is, which list it is from, signed or not, and whether it can be reviewed',
        args: [{ name: 'id', help: 'an item id from "item ls"' }],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('item get', {
        summary: 'say where to review and download an item; nothing is installed from here',
        args: [{ name: 'id', help: 'an item id from "item ls"' }],
      }),
      verb('registry install', {
        summary: 'install one skill or MCP setup from a signed registry file, after you review all of it',
        args: [{ name: 'file', help: 'a registry file' }],
        options: [
          { flag: '--machine', help: 'install all package parts for this whole machine' },
          { flag: '--item <name>', help: 'which item to install (needed when the file carries several)' },
          { flag: '--project <root>', help: 'install into this project folder' },
          { flag: '--harness <harness>', help: 'claude or codex: which agent CLI the project is for' },
          { flag: '--runtime <name>', help: 'install into this runtime' },
          { flag: '--profile <name>', help: 'the runtime profile that gets it' },
          {
            flag: '--bind <placeholder=secret>',
            help: 'fill a placeholder with one of YOUR secrets (repeatable) (default: [])',
          },
          { flag: '--unbound <placeholder>', help: 'leave a placeholder unfilled (repeatable) (default: [])' },
          { flag: '--older', help: 'allow installing an older version than the one installed' },
          { flag: '-y, --yes', help: 'do not ask before installing' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry installs', {
        summary: 'list what is installed from registries, and where',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry uninstall', {
        summary: 'remove one install, and only the files it wrote',
        args: [{ name: 'installId', help: 'an install id from "registry installs"' }],
        options: [
          { flag: '-y, --yes', help: 'do not ask before removing' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry public', {
        summary:
          'stop public sharing ("off"); making a registry public ("on") needs a passkey, so it is done from the app',
        args: [
          { name: 'registry', help: 'the registry id or name' },
          { name: 'state', help: 'off stops public sharing; on only says to use the app, where the passkey is asked' },
        ],
        options: [{ flag: '--json', help: 'print the response as JSON' }],
      }),
      verb('registry link', {
        summary: 'copy the public link for a public registry',
        args: [{ name: 'registry', help: 'the registry id or name' }],
        options: [{ flag: '--json', help: 'print the response as JSON' }],
      }),
      verb('registry ls', {
        default: true,
        summary: 'every registry on this machine, with its items',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry create', {
        summary: 'make an empty registry',
        args: [{ name: 'name', help: 'what people will see it called' }],
        options: [
          { flag: '--description <text>', help: 'a line about what it is for' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry rename', {
        summary: "change a registry's name",
        args: [
          { name: 'registry', help: 'the registry id or name' },
          { name: 'name', help: 'the new name' },
        ],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry describe', {
        summary: "change a registry's description",
        args: [
          { name: 'registry', help: 'the registry id or name' },
          { name: 'description', help: 'the new description' },
        ],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry default', {
        summary: 'make this the default registry, where one tap adds',
        args: [{ name: 'registry', help: 'the registry id or name' }],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry rm', {
        summary: 'delete a registry and every version in it',
        args: [{ name: 'registry', help: 'the registry id or name' }],
        options: [
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry add', {
        summary:
          'freeze a skill or an MCP setup into a registry, or list an item you already keep, after showing you all of it',
        args: [{ name: 'registry', help: 'the registry id or name' }],
        options: [
          {
            flag: '--item <item>',
            help: 'an item this machine already keeps (id or name), listed here too at its current version',
          },
          { flag: '--tool <source.json>', help: 'a portable tool bundle source file, read in full before publishing' },
          {
            flag: '--plugin <id>',
            help: 'a locally added plugin, read from its approved copy; never from a downloaded plugin',
          },
          { flag: '--skill <source>', help: 'a SKILL.md path from the skills inventory, or a skill name' },
          { flag: '--mcp <source>', help: 'an MCP inventory server id, or a server name' },
          { flag: '--summary <text>', help: "your own words for what it does, instead of the skill's description" },
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry publish', {
        summary: "freeze the item's source as its next version, after showing you all of it",
        args: [
          { name: 'registry', help: 'the registry id or name' },
          { name: 'item', help: 'the item id or name' },
        ],
        options: [
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry versions', {
        summary: 'list every version of an item in a registry; the current one is marked',
        args: [
          { name: 'registry', help: 'the registry id or name' },
          { name: 'item', help: 'the item id or name' },
        ],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry withdraw', {
        summary: 'take an item out of the registry; installers are told it is gone',
        args: [
          { name: 'registry', help: 'the registry id or name' },
          { name: 'item', help: 'the item id or name' },
        ],
        options: [
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry site', {
        summary:
          "write this registry's MCP servers as a static site in the standard MCP registry format, plus the signed file",
        args: [{ name: 'registry', help: 'the registry id or name' }],
        options: [
          {
            flag: '--namespace <ns>',
            help: 'your reverse-DNS name, such as io.github.<your name>; every server is named <ns>/<name>',
          },
          {
            flag: '--out <folder>',
            help: 'the folder to write into: empty, or one this wrote before and nobody changed',
          },
          {
            flag: '-y, --yes',
            help: 'write without asking; every file is still printed. Required when not on a terminal',
          },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry export', {
        summary: 'write the registry as a signed file',
        args: [{ name: 'registry', help: 'the registry id or name' }],
        options: [
          {
            flag: '--item <item>',
            help: 'carry only this item in the file (repeat for more). The signed list still names every live item, and the ask above shows them',
          },
          {
            flag: '--out <file>',
            help: 'where to write it; <registry-name>.registry.json in this directory otherwise',
          },
          { flag: '--force', help: 'replace the file if it is already there' },
          {
            flag: '-y, --yes',
            help: 'sign without asking; the list of what is signed is still printed. Required when not on a terminal',
          },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry share', {
        summary: 'make a link that lets a person read one or more registries; shown once',
        args: [{ name: 'registry', help: 'the registry ids or names to share', variadic: true }],
        options: [
          { flag: '--member <name>', help: 'a new person, named by you' },
          { flag: '--to <person>', help: 'a person who has already joined: id or name' },
          { flag: '--expires <time>', help: 'how long the link lives: 15m, 1h, 3h, 8h or 1d' },
          { flag: '--multi', help: 'let several browsers use the link (it makes its own person; needs --member)' },
          { flag: '--cap <count>', help: 'with --multi, the most browsers that may join (2 to 200)' },
          { flag: '-y, --yes', help: 'with --to, skip the y/N warning; required when not on a terminal' },
          { flag: '--large', help: 'draw the QR at full size, for a camera that will not focus on the compact one' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('registry shares', {
        summary: 'every share and how it stands; a code is never shown',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('registry unshare', {
        summary: 'end a share so its code stops working',
        args: [{ name: 'share', help: 'the share id' }],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('member ls', {
        default: true,
        summary: 'everyone who has joined, with their registries and browsers',
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('member rename', {
        summary: "change a person's name",
        args: [
          { name: 'member', help: 'the person id or name' },
          { name: 'name', help: 'the new name' },
        ],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('member revoke', {
        summary: 'remove a person: their browsers are signed out and their shares end',
        args: [{ name: 'member', help: 'the person id or name' }],
        options: [
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('member forget-key', {
        summary: "remove one of a person's browsers; their others keep working",
        args: [
          { name: 'member', help: 'the person id or name' },
          { name: 'key', help: 'the browser id (mk_…) or the name it gave itself' },
        ],
        options: [
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
      verb('member take', {
        summary: 'stop a person reading one registry',
        args: [
          { name: 'member', help: 'the person id or name' },
          { name: 'registry', help: 'the registry id or name' },
        ],
        options: [
          { flag: '-y, --yes', help: 'skip the y/N question; required when not on a terminal' },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
    ],
  },

  ui: {
    // "+ Add skills" in a ferret's Skills tab: Skills offers the slot, Registries contributes the way in. The same way in is
    // a row in Ferrets' Actions ▾ menu ("Add skills…").
    panels: [
      panel(SKILLS_ADD_SLOT, { id: 'add-skills', order: 10 }),
      panel(ACTIONS_ROW_SLOT, { id: 'add-skills-row', order: 20 }),
      // Publish, Uninstall and "installed from" on each skill's row: Skills offers `skills.row`, Registries draws into it.
      panel(SKILLS_ROW_SLOT, { id: 'skills-row', order: 10 }),
      // The same on each MCP server's row and in the MCP tab's header ("Install from a file…"): MCP offers, Registries draws.
      panel(MCP_ROW_SLOT, { id: 'mcp-row', order: 10 }),
      panel('plugin-host.row', { id: 'plugin-row', order: 10 }),
      panel(MCP_INSTALL_SLOT, { id: 'mcp-install', order: 10 }),
    ],
    screens: [
      screen('sharing', { path: 'sharing/:tab?', nav: { label: 'Sharing', icon: 'share-2', order: 20 } }),
      // One search over every list; a row's Download opens the existing review sheet.
      screen('find', { path: 'find', nav: { label: 'Find', icon: 'search', order: 21 } }),
      // Reached from Skills' `skills.add` slot (the panel above); the ferret's place rides in the query.
      screen('add-skills', { path: 'ferrets/:ferret/add-skills' }),
      // Daemon-less on purpose: a share link lands here, and what is shared with this browser spans daemons.
      screen('registry', { path: '/registry', daemonless: true }),
      screen('join', { path: '/join', daemonless: true }),
      screen('shared', { path: '/shared', daemonless: true }),
      screen('get', { path: '/get', daemonless: true }),
    ],
  },

  // Find's search index runs on this thread, off the daemon's main one: `fyd --check` starts and stops it.
  workers: ['find-index'],

  /** Never reached by a ferret, through any root: link keys, member passkeys and member unlocks (`PrivacyDecl`). */
  privacy: {
    private: ['link-keys.json', 'member-passkeys.json', 'member-unlocks.json'],
  },
  data: {
    config: [RegistryConfigFile],
    state: [
      defineState({ name: 'registries', path: 'registries.json', store: 'json', format: 1 }),
      /** Frozen item versions by digest: content-addressed, re-checked against the signed document on read. */
      defineState({
        name: 'blobs',
        path: 'blobs/*',
        store: 'opaque',
        format: 1,
        onDamaged: { narrower: 'that version is refused; the registry lists it as missing' },
      }),
      defineState({ name: 'links', path: 'links.json', store: 'json', format: 1 }),
      RegistryLinkKeys.state,
      RegistrySites,
      defineState({ name: 'members', path: 'members.json', store: 'json', format: 1 }),
      /** Shares keep a hash of their code, never the code. */
      defineState({ name: 'shares', path: 'shares.json', store: 'json', format: 1 }),
      defineState({ name: 'member-passkeys', path: 'member-passkeys.json', store: 'json', format: 1 }),
      defineState({ name: 'member-unlocks', path: 'member-unlocks.json', store: 'json', format: 1 }),
      defineState({ name: 'installs', path: 'installs.json', store: 'json', format: 1 }),
      RegistryInstallPrefs,
      RegistryFirstSeen,
      RegistryPulls,
      RegistryFindIndexState,
    ],
    readModels: ['installs'],
    publishes: [RegistryChanged],
  },

  hooks: {
    offers: [{ hook: RegistryItems }, { hook: RegistryParts }, { hook: RegistryFindSources }],
    takes: [
      { hook: Credentials, key: 'member' },
      { hook: SessionModes, key: 'member' },
      { hook: SessionModes, key: 'guest' },
    ],
  },
});
