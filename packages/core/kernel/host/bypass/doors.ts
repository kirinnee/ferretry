/**
 * WHAT EVERY PERSON-ONLY DOOR IS TO A FERRET THAT ASKS FOR IT ("the way past a no", docs/bypass.md). Every route that is served to a person
 * alone stands in exactly one list here, by its declared key; a test over all manifests fails when one stands in none, or in two.
 *
 * `work` and `asked` can be asked for: the refusal carries the line. `asked` also says in one sentence what it is, for the card. The others can
 * not, because a yes on a card would give nothing: the refusal then says what to do instead.
 *
 * OPEN: the doors of `work` a ferret goes through by itself, with no question. Each of their handlers was read for who it thinks is asking: it
 * runs as the ferret and names the ferret. `LEADS` act on other ferrets or on a whole project: a lead goes through, a helper asks its lead.
 * The rest of `work` still asks, because its handler would take the ferret for the owner or turn it away itself.
 */
export type DoorKind = 'work' | 'asked' | 'shown' | 'answer' | 'value' | 'form' | 'screen';

export interface Door {
  readonly kind: DoorKind;
  /** What it is, in one sentence for the person who decides. */
  readonly words?: string;
  /** Who goes through without a question: every ferret, or only one that no other ferret started. */
  readonly open?: 'ferret' | 'lead';
}

const OPEN = `
GET /v1/accounts/:id/ssh-servers/:server/host-key
GET /v1/agenda/asks
GET /v1/agenda/asks/:ask
GET /v1/agenda/asks/:ask/:child
GET /v1/agenda/open
GET /v1/antigravity/usage
GET /v1/audit
GET /v1/browser/identities
GET /v1/browser/login
GET /v1/chatgpt-signin/logins/:login
GET /v1/config/asks
GET /v1/connector
GET /v1/daemon/update/copies
GET /v1/devices
GET /v1/dora/tasks/:taskId
GET /v1/dora/tasks/:taskId/weeks
GET /v1/ferrets/:ferretId/apps/:sha256
GET /v1/git-accounts/:id/backup
GET /v1/git-accounts/:id/backup/restore
GET /v1/git-accounts/:id/repositories
GET /v1/git-accounts/:id/repositories/copy-state/:project
GET /v1/git-accounts/gh-acts
GET /v1/git-accounts/gh-program
GET /v1/git-accounts/merge-consent/:project
GET /v1/grants/audit
GET /v1/hosts
GET /v1/mcp/screens/status
GET /v1/mcp/servers/adopt
GET /v1/mcp/stored
GET /v1/pair/devices
GET /v1/plugins/added/:id/logs
GET /v1/plugins/added/:id/review
GET /v1/projects/:id/files
GET /v1/projects/:id/files/status
GET /v1/projects/:id/folder
GET /v1/projects/:id/removal
GET /v1/projects/:id/settings-proposal
GET /v1/projects/folders
GET /v1/projects/suggestions
GET /v1/proxies
GET /v1/pulls/:project/:repo/:number
GET /v1/pulls/:project/:repo/:number/content
GET /v1/pulls/:project/:repo/:number/ferrets
GET /v1/pulls/:project/:repo/:number/files
GET /v1/pulls/:project/:repo/:number/merge-box
GET /v1/pulls/:project/:repo/:number/merge-state
GET /v1/pulls/:project/:repo/:number/poster
GET /v1/pulls/:project/:repo/issues/:number
GET /v1/pulls/:project/:repo/jobs/:jobId/log
GET /v1/pulls/:project/:repo/runs
GET /v1/pulls/:project/:repo/runs/:runId
GET /v1/pulls/:project/issues
GET /v1/pulls/names/:project
GET /v1/pulls/webhook
GET /v1/registry/links/ready
GET /v1/relocate/:ferretId/held
GET /v1/relocate/moved
GET /v1/relocate/offers/:offerId/outcome
GET /v1/remotes
GET /v1/retention/due
GET /v1/tools/needs
GET /v1/tools/update-offer
GET /v1/update-door
GET /v1/voice/reply-voice/elevenlabs/voices
GET /v1/warden/dialog/rules
GET /v1/worktrees/trash
PATCH /v1/layouts/current
PATCH /v1/lessons/config
PATCH /v1/pulls/watch/:project
POST /v1/devices/:worker/:phone/close
POST /v1/devices/:worker/:phone/open
POST /v1/git-accounts/:id/repositories/placement
POST /v1/git-accounts/:id/repositories/refresh
POST /v1/git-accounts/:id/repositories/search
POST /v1/git-accounts/gh-program
POST /v1/layouts
POST /v1/layouts/reset
POST /v1/mcp/auth/:component/refresh
POST /v1/mcp/servers/preview
POST /v1/mcp/trust/narrow
POST /v1/mcp/trust/revoke
POST /v1/plugins/added/:id/reject
POST /v1/projects/:id/files/rescan
POST /v1/projects/folders
POST /v1/projects/suggestions/dismiss
POST /v1/projects/suggestions/scan
POST /v1/registry-installs/machine/link-preview
POST /v1/registry-installs/project/link-preview
POST /v1/registry-installs/runtime/link-preview
POST /v1/registry-mcp/offers
POST /v1/shells
POST /v1/shells/:name/build
POST /v1/shells/:name/relock
POST /v1/shells/preview
POST /v1/usage/time-zone
POST /v1/voice/engine/cancel
POST /v1/voice/engine/install
POST /v1/voice/engine/stop-words
POST /v1/voice/reply-voice/cancel
POST /v1/voice/reply-voice/install
POST /v1/worktrees/restore
PUT /v1/layouts/current
PUT /v1/layouts/theme
PUT /v1/projects/:id/settings-proposal
PUT /v1/registry-mcp/added
`;

const LEADS = `
DELETE /v1/ferrets/:ferretId/first-message
DELETE /v1/projects/:id/repos/extra
DELETE /v1/proxies/workers/:worker
DELETE /v1/voice/engine
DELETE /v1/voice/reply-voice
GET /v1/projects/:id/repos
PATCH /v1/ferrets/:ferretId/pack
PATCH /v1/projects/:id
POST /v1/archived-ferrets/keep
POST /v1/ferrets/:ferretId/answer
POST /v1/ferrets/:ferretId/pin
POST /v1/ferrets/:ferretId/sends/:sendId/retry
POST /v1/ferrets/:ferretId/unpin
POST /v1/links/conversations/keep
POST /v1/mcp/screens/read
POST /v1/projects/:id/archive
POST /v1/projects/:id/move
POST /v1/projects/:id/repos
POST /v1/projects/:id/repos/extra
POST /v1/projects/:id/repos/scan
POST /v1/projects/:id/unarchive
POST /v1/tools/installs
POST /v1/tools/undo
POST /v1/tools/update
POST /v1/tools/use
PUT /v1/projects/:id/repo-order
PUT /v1/writing
`;

/** Part of the work. */
const WORK = `
DELETE /v1/accounts/imports/:id
DELETE /v1/config/file
DELETE /v1/copy-rules/:ruleId
DELETE /v1/ferrets/:ferretId/first-message
DELETE /v1/git-accounts/:id/repositories/copy/:job
DELETE /v1/git-accounts/gh-leaves/:ask
DELETE /v1/git-accounts/merge-grants/:ferret
DELETE /v1/layouts/:layoutId
DELETE /v1/projects/:id/repos/extra
DELETE /v1/proxies/workers/:worker
DELETE /v1/registry-installs/machine/:installId
DELETE /v1/registry-installs/project/:installId
DELETE /v1/registry-installs/runtime/:installId
DELETE /v1/secrets/:name/every-terminal
DELETE /v1/shells/:name
DELETE /v1/sign-in-rules/:id
DELETE /v1/tools/installs/:tool/:install
DELETE /v1/voice/engine
DELETE /v1/voice/reply-voice
GET /v1/:pluginId/*rest
GET /v1/accounts
GET /v1/accounts/:id/history
GET /v1/accounts/:id/ssh-servers/:server/host-key
GET /v1/accounts/docker-sign-in
GET /v1/accounts/git-accounts
GET /v1/accounts/health
GET /v1/accounts/identity-links
GET /v1/accounts/imports
GET /v1/accounts/look-alike
GET /v1/accounts/sign-in-trees
GET /v1/accounts/sign-in-ways
GET /v1/accounts/switches
GET /v1/agenda/asks
GET /v1/agenda/asks/:ask
GET /v1/agenda/asks/:ask/:child
GET /v1/agenda/open
GET /v1/agenda/waits
GET /v1/agenda/waits/:ask
GET /v1/antigravity/usage
GET /v1/audit
GET /v1/browser/identities
GET /v1/browser/login
GET /v1/chatgpt-signin/logins/:login
GET /v1/config/asks
GET /v1/connector
GET /v1/copy-rules
GET /v1/copy-rules/settings
GET /v1/daemon/update/copies
GET /v1/devices
GET /v1/devices/:worker/:phone/stream
GET /v1/devices/:worker/:phone/tree
GET /v1/dora/tasks/:taskId
GET /v1/dora/tasks/:taskId/weeks
GET /v1/ferrets/:ferretId/apps/:sha256
GET /v1/ferrets/:ferretId/input-requests
GET /v1/git-accounts/:id/backup
GET /v1/git-accounts/:id/backup/restore
GET /v1/git-accounts/:id/repositories
GET /v1/git-accounts/:id/repositories/copy-state/:project
GET /v1/git-accounts/gh-acts
GET /v1/git-accounts/gh-leaves
GET /v1/git-accounts/gh-program
GET /v1/git-accounts/merge-consent/:project
GET /v1/git-accounts/merge-grants
GET /v1/grants/audit
GET /v1/hosts
GET /v1/machine/agenda
GET /v1/machine/agenda/:id
GET /v1/mcp/screens/status
GET /v1/mcp/servers/adopt
GET /v1/mcp/stored
GET /v1/pair/devices
GET /v1/password-changes
GET /v1/plugins/added/:id/logs
GET /v1/plugins/added/:id/review
GET /v1/projects/:id/files
GET /v1/projects/:id/files/content
GET /v1/projects/:id/files/status
GET /v1/projects/:id/folder
GET /v1/projects/:id/removal
GET /v1/projects/:id/repos
GET /v1/projects/:id/settings-proposal
GET /v1/projects/folders
GET /v1/projects/suggestions
GET /v1/proxies
GET /v1/pulls/:project/:repo/:number
GET /v1/pulls/:project/:repo/:number/content
GET /v1/pulls/:project/:repo/:number/ferrets
GET /v1/pulls/:project/:repo/:number/files
GET /v1/pulls/:project/:repo/:number/merge-box
GET /v1/pulls/:project/:repo/:number/merge-state
GET /v1/pulls/:project/:repo/:number/poster
GET /v1/pulls/:project/:repo/issues/:number
GET /v1/pulls/:project/:repo/jobs/:jobId/log
GET /v1/pulls/:project/:repo/runs
GET /v1/pulls/:project/:repo/runs/:runId
GET /v1/pulls/:project/issues
GET /v1/pulls/names/:project
GET /v1/pulls/webhook
GET /v1/registries/:id/public-link
GET /v1/registry/links/ready
GET /v1/relocate/:ferretId/held
GET /v1/relocate/moved
GET /v1/relocate/offers/:offerId/outcome
GET /v1/remotes
GET /v1/retention/due
GET /v1/sign-in-grants
GET /v1/sign-in-rules
GET /v1/sign-in-rules/eligibility
GET /v1/tools/needs
GET /v1/tools/update-offer
GET /v1/update-door
GET /v1/usage/system
GET /v1/voice/reply-voice/elevenlabs/voices
GET /v1/warden/command-refusals
GET /v1/warden/dialog/rules
GET /v1/warden/setup-answer
GET /v1/warden/stops
GET /v1/worktrees/trash
PATCH /v1/daemon/update/settings
PATCH /v1/ferrets/:ferretId/pack
PATCH /v1/layouts/current
PATCH /v1/lessons/config
PATCH /v1/loop-settings/:scope
PATCH /v1/projects/:id
PATCH /v1/pulls/watch/:project
PATCH /v1/registry-installs/machine/:installId
PATCH /v1/registry-installs/project/:installId
PATCH /v1/registry-installs/runtime/:installId
PATCH /v1/warden/config
POST /v1/accounts/:id/apart
POST /v1/accounts/:id/archive
POST /v1/accounts/:id/rename
POST /v1/accounts/:id/sign-in-rules/revoke
POST /v1/accounts/:id/unarchive
POST /v1/agenda/clear-agents
POST /v1/agenda/notices
POST /v1/archived-ferrets/keep
POST /v1/board/cards/:cardId/start
POST /v1/board/tasks/:taskId/design/comments
POST /v1/board/tasks/:taskId/design/comments/:number/drop
POST /v1/board/tasks/:taskId/design/comments/:number/settle
POST /v1/board/tasks/:taskId/design/comments/:number/write
POST /v1/board/tasks/:taskId/design/comments/send
POST /v1/board/tasks/:taskId/hold
POST /v1/board/tasks/:taskId/start
POST /v1/browser/identities/:identity/stop
POST /v1/browser/proxy/test
POST /v1/claude-code/update
POST /v1/codex/update
POST /v1/config/discard
POST /v1/config/discard-set
POST /v1/devices/:worker/:phone/close
POST /v1/devices/:worker/:phone/control
POST /v1/devices/:worker/:phone/open
POST /v1/ferrets/:ferretId/answer
POST /v1/ferrets/:ferretId/dialog
POST /v1/ferrets/:ferretId/fork
POST /v1/ferrets/:ferretId/mcp/servers/switch
POST /v1/ferrets/:ferretId/permission
POST /v1/ferrets/:ferretId/pin
POST /v1/ferrets/:ferretId/sends/:sendId/retry
POST /v1/ferrets/:ferretId/unpin
POST /v1/git-accounts/:id/backup/restore
POST /v1/git-accounts/:id/repositories/copy
POST /v1/git-accounts/:id/repositories/placement
POST /v1/git-accounts/:id/repositories/refresh
POST /v1/git-accounts/:id/repositories/search
POST /v1/git-accounts/gh-program
POST /v1/layouts
POST /v1/layouts/reset
POST /v1/lessons/proposals/from-evidence
POST /v1/links/conversations/keep
POST /v1/loop-halt
POST /v1/loops/:loopId/resume
POST /v1/machine/agenda
POST /v1/mcp/auth/:component/refresh
POST /v1/mcp/screens/read
POST /v1/mcp/screens/switch
POST /v1/mcp/servers
POST /v1/mcp/servers/adopt
POST /v1/mcp/servers/preview
POST /v1/mcp/stored/:name/use
POST /v1/mcp/trust/narrow
POST /v1/mcp/trust/revoke
POST /v1/onboarding/tools/install
POST /v1/pack/routing/accept
POST /v1/pack/routing/clean-up
POST /v1/pack/routing/undo
POST /v1/plugins/added/:id/reject
POST /v1/projects/:id/archive
POST /v1/projects/:id/files/rescan
POST /v1/projects/:id/move
POST /v1/projects/:id/repos
POST /v1/projects/:id/repos/extra
POST /v1/projects/:id/repos/scan
POST /v1/projects/:id/unarchive
POST /v1/projects/folders
POST /v1/projects/suggestions/dismiss
POST /v1/projects/suggestions/scan
POST /v1/pulls/:project/:repo/:number/comment
POST /v1/pulls/:project/:repo/:number/enqueue
POST /v1/pulls/:project/:repo/:number/line-comment
POST /v1/pulls/:project/:repo/:number/merge
POST /v1/pulls/:project/:repo/:number/reply
POST /v1/pulls/:project/:repo/:number/resolve
POST /v1/pulls/:project/:repo/:number/review
POST /v1/pulls/:project/:repo/issues/:number/comment
POST /v1/pulls/:project/:repo/issues/:number/task
POST /v1/pulls/:project/:repo/runs/:runId/rerun
POST /v1/registry-installs/machine/link-preview
POST /v1/registry-installs/project/link-preview
POST /v1/registry-installs/runtime/link-preview
POST /v1/registry-items/quick-add/undo
POST /v1/registry-links/preview
POST /v1/registry-mcp/offers
POST /v1/registry-pulls/blocked
POST /v1/registry-pulls/withdrawn
POST /v1/registry-site/preview
POST /v1/relocate/:ferretId/preflight
POST /v1/relocate/exports/release
POST /v1/relocate/offers/:offerId/cancel
POST /v1/relocate/offers/:offerId/preflight
POST /v1/runtimes/machine/tools/install
POST /v1/secrets
POST /v1/shells
POST /v1/shells/:name/build
POST /v1/shells/:name/relock
POST /v1/shells/preview
POST /v1/tools/installs
POST /v1/tools/undo
POST /v1/tools/update
POST /v1/tools/use
POST /v1/usage/time-zone
POST /v1/voice/engine/cancel
POST /v1/voice/engine/install
POST /v1/voice/engine/stop-words
POST /v1/voice/reply-voice/cancel
POST /v1/voice/reply-voice/install
POST /v1/warden/investigate
POST /v1/warden/leave
POST /v1/web-search/test
POST /v1/worktrees/restore
PUT /v1/agenda/waits/:ask
PUT /v1/board/projects/:projectId/switch
PUT /v1/config/file
PUT /v1/ferrets/:ferretId/fs/file
PUT /v1/layouts/current
PUT /v1/layouts/theme
PUT /v1/projects/:id/repo-order
PUT /v1/projects/:id/settings-proposal
PUT /v1/pulls/webhook/:project/:repo
GET /v1/worker-access
GET /v1/worker-access/workers/:worker/commands
DELETE /v1/worker-access/grants/:worker/:ferret
PUT /v1/registry-mcp/added
PUT /v1/writing
`;

/** What a person usually starts: what it is, and its doors. */
const ASKED: readonly (readonly [words: string, doors: string])[] = [
  [
    'It goes to an added plugin, which is not part of Ferretry.',
    `
DELETE /v1/:pluginId/*rest
PATCH /v1/:pluginId/*rest
POST /v1/:pluginId/*rest
PUT /v1/:pluginId/*rest
`,
  ],
  [
    'It deletes an account or its second factor for good.',
    `
DELETE /v1/accounts/:id
DELETE /v1/accounts/:id/factors/:factor
DELETE /v1/accounts/:id/switch/codes
`,
  ],
  [
    'It changes or takes away a way into an account.',
    `
DELETE /v1/accounts/:id/ssh-servers/:server
DELETE /v1/accounts/sign-in-ways
DELETE /v1/accounts/sign-ins/:signIn
DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity
DELETE /v1/git-accounts/:id
DELETE /v1/git-accounts/:id/keys/:purpose
`,
  ],
  [
    'The link to another computer ends.',
    `
DELETE /v1/hosts/:id
`,
  ],
  [
    'An MCP server loses its sign-in, and you sign in again.',
    `
DELETE /v1/mcp/auth/:component
`,
  ],
  [
    'It changes which devices reach this computer, or what they may do.',
    `
DELETE /v1/pair/code/:pairingId
DELETE /v1/pair/devices/:deviceId
PATCH /v1/pair/devices/:deviceId/grants
PATCH /v1/pair/devices/:deviceId/unlock
`,
  ],
  [
    'An added plugin goes, with its data.',
    `
DELETE /v1/plugins/added/:id
`,
  ],
  [
    'It deletes a project from this computer for good.',
    `
DELETE /v1/projects/:id
`,
  ],
  [
    'It changes what is shared with other people.',
    `
DELETE /v1/registries/:id
DELETE /v1/registries/:id/items/:itemId
DELETE /v1/registry-links/:linkId
DELETE /v1/registry-members/:memberId
DELETE /v1/registry-members/:memberId/keys/:keyId
DELETE /v1/registry-members/:memberId/registries/:registryId
DELETE /v1/registry-shares/:shareId
DELETE /v1/registry-shares/:shareId/members
DELETE /v1/registry-shares/:shareId/new-passkey
DELETE /v1/registry-sites/:id
PATCH /v1/registries/:id
PATCH /v1/registry-items/:itemId/versions/:version
PATCH /v1/registry-links/:linkId
PATCH /v1/registry-members/:memberId
POST /v1/connector/grants/:id/revoke
POST /v1/registries
POST /v1/registries/:id/items
POST /v1/registries/:id/items/:itemId/versions
POST /v1/registry-items/:itemId/versions
POST /v1/registry-items/quick-add
POST /v1/registry-shares
POST /v1/registry-sites
POST /v1/registry-sites/offers
PUT /v1/connector
PUT /v1/registries/:id/visibility
PUT /v1/registry-items/:itemId/current
PUT /v1/registry-links/:linkId/version
`,
  ],
  [
    'A blocked publisher is let in again.',
    `
DELETE /v1/registry-pulls/blocked/:publisher
`,
  ],
  [
    'It deletes a secret for good.',
    `
DELETE /v1/secrets/:name
`,
  ],
  [
    'It changes the second factor of an account.',
    `
PATCH /v1/accounts/:id/factors/:factor
`,
  ],
  [
    'It changes what all ferrets on this computer may do.',
    `
PATCH /v1/ferrets/agent-control
PATCH /v1/git-accounts/gh-acts
PATCH /v1/grants
PATCH /v1/security
`,
  ],
  [
    'It changes a money limit.',
    `
PATCH /v1/usage/budget
`,
  ],
  [
    'It changes an account: its way in, password, key or rules.',
    `
POST /v1/accounts/:id/factors
POST /v1/accounts/:id/merge
POST /v1/accounts/:id/password/change
POST /v1/accounts/:id/password/generate
POST /v1/accounts/:id/password/pending/discard
POST /v1/accounts/:id/password/pending/promote
POST /v1/accounts/:id/sign-ins
POST /v1/accounts/:id/ssh-key
POST /v1/accounts/:id/ssh-servers
POST /v1/accounts/:id/switch/stage
POST /v1/accounts/sign-ins/:signIn/identity-links/:identity/link-again
POST /v1/accounts/sign-ins/:signIn/recipe/proposals/:proposalId
PUT /v1/accounts/:id
PUT /v1/accounts/:id/change-url
PUT /v1/accounts/:id/ssh-servers/:server/pin
PUT /v1/accounts/:id/switch
PUT /v1/accounts/defaults
PUT /v1/accounts/docker-sign-in
PUT /v1/accounts/sign-ins/:signIn
`,
  ],
  [
    'It links an account.',
    `
POST /v1/accounts/imports
POST /v1/accounts/imports/:id/commit
POST /v1/git-accounts/:provider/token
PUT /v1/projects/:id/accounts
`,
  ],
  [
    'It deletes old ferrets for good.',
    `
POST /v1/archived-ferrets/deleting
POST /v1/archived-ferrets/let-go
`,
  ],
  [
    'It opens a browser with your accounts.',
    `
POST /v1/browser/login
`,
  ],
  [
    'It starts or changes a sign-in.',
    `
POST /v1/chatgpt-signin/logins/:login/sign-out
POST /v1/chatgpt-signin/sign-in/:flowId
POST /v1/ferrets/:ferretId/mcp/login
POST /v1/logins/changes/:changeId/apply
POST /v1/logins/sign-in/:flowId
POST /v1/mcp/auth/flows/:flowId
PUT /v1/kiro/sign-in/use
`,
  ],
  [
    'It is a standing yes for secure copy.',
    `
POST /v1/copy-rules
PUT /v1/copy-rules/settings
`,
  ],
  [
    'It touches every ferret on this computer.',
    `
POST /v1/daemon/restart
POST /v1/daemon/update
POST /v1/update-door
`,
  ],
  [
    'It deletes something for good.',
    `
POST /v1/daemon/update/copies/delete
POST /v1/retention/purge
`,
  ],
  [
    'It lets the MCP servers of a repository start.',
    `
POST /v1/ferrets/:ferretId/mcp/repo-files/approve
POST /v1/ferrets/:ferretId/mcp/servers/approve
`,
  ],
  [
    "It takes a ferret's rights away.",
    `
POST /v1/ferrets/:ferretId/revoke-credential
`,
  ],
  [
    'It opens a screen of yours to a ferret.',
    `
POST /v1/ferrets/:ferretId/surfaces/browser/tools
POST /v1/ferrets/:ferretId/surfaces/terminals/tools
`,
  ],
  [
    'It puts a key on an account.',
    `
POST /v1/git-accounts/:id/keys
`,
  ],
  [
    'It writes a rule every ferret reads.',
    `
POST /v1/lessons/proposals/:id/apply
PUT /v1/lessons/global
`,
  ],
  [
    'It costs money.',
    `
POST /v1/lessons/scan
`,
  ],
  [
    'It lets a screen from an MCP server in.',
    `
POST /v1/mcp/screens/approve
`,
  ],
  [
    'It lets an added plugin run.',
    `
POST /v1/plugins/added/:id/approve
`,
  ],
  [
    'It turns a plugin on or off.',
    `
POST /v1/plugins/switch
`,
  ],
  [
    'It changes a way to the outside.',
    `
POST /v1/proxies/workers/approve
`,
  ],
  [
    'It installs something from a registry.',
    `
POST /v1/registry-installs/machine
POST /v1/registry-installs/project
POST /v1/registry-installs/runtime
`,
  ],
  [
    'It changes a login or its rights.',
    `
POST /v1/runtimes/clone/forget
POST /v1/runtimes/clone/keys
POST /v1/runtimes/clone/review
POST /v1/runtimes/proposals/:proposalId/apply
`,
  ],
  [
    'It changes secrets, or who may use them.',
    `
POST /v1/secrets/:name/keep
POST /v1/secrets/imports
POST /v1/secrets/imports/:importId
PUT /v1/secrets/:name/every-terminal
PUT /v1/secrets/:name/limits
`,
  ],
  [
    'It changes a standing yes for a sign-in.',
    `
POST /v1/sign-in-rules/:id/narrow
`,
  ],
  [
    'It overrules a command that was stopped.',
    `
POST /v1/warden/command-overrule
`,
  ],
  [
    'It is a standing answer to a dialog.',
    `
POST /v1/warden/dialog/learn
`,
  ],
  [
    'It sets a key, and can cost money.',
    `
POST /v1/warden/jev-key
PUT /v1/web-search/setup
`,
  ],
  [
    'A copy goes outside this computer.',
    `
PUT /v1/git-accounts/:id/backup/:owner
`,
  ],
  [
    'It opens this computer to the outside.',
    `
PUT /v1/tunnel
`,
  ],
];

/** What it gives (a code, a link, a file, the next step) is drawn on the person's own screen: asked for on a card it would be lost. */
const SHOWN = `
POST /v1/accounts/export
POST /v1/antigravity/sign-in
POST /v1/chatgpt-signin/sign-in
POST /v1/git-accounts/:provider/device
POST /v1/kiro/sign-in
POST /v1/logins/:loginId/token/code
POST /v1/logins/:loginId/token/start
POST /v1/logins/sign-in
POST /v1/mcp/auth/:component
POST /v1/pair/code
POST /v1/proxies/:name/sign-in
POST /v1/registries/:id/export
POST /v1/registry-links
POST /v1/registry-links/:linkId/copy
POST /v1/relocate/:ferretId/export
POST /v1/relocate/exports/:exportId/complete
POST /v1/relocate/imports/:ferretId/start
POST /v1/relocate/offers
POST /v1/relocate/offers/:offerId/begin
POST /v1/relocate/offers/:offerId/import
POST /v1/secrets/exports/:importId
`;

/** It IS the person's answer to something that already stands in their Requests, or a step of it. */
const ANSWER = `
DELETE /v1/logins/changes/:changeId
DELETE /v1/projects/:id/settings-proposal
GET /v1/pair/asks
GET /v1/pair/code/:pairingId
GET /v1/pair/identity
GET /v1/passkeys
GET /v1/sign-in-stops
GET /v1/ssh-grants
POST /v1/config/asks/answer
POST /v1/config/asks/undo
POST /v1/config/confirm
POST /v1/config/confirm-set
POST /v1/connector/requests/:id/approve
POST /v1/connector/requests/:id/deny
POST /v1/copy-rules/settings/stages
POST /v1/copy-rules/settings/stages/:stage/commit
POST /v1/copy-rules/stages
POST /v1/copy-rules/stages/:stage/bind
POST /v1/copy-rules/stages/:stage/commit
POST /v1/copy-saves/:saveId/decline
POST /v1/copy-saves/:saveId/save
POST /v1/ferrets/:ferretId/device-codes/:requestId/dismiss
POST /v1/ferrets/:ferretId/input-requests/:requestId/approve-form
POST /v1/ferrets/:ferretId/input-requests/:requestId/cancel
POST /v1/ferrets/:ferretId/input-requests/:requestId/deliver
POST /v1/ferrets/:ferretId/input-requests/:requestId/observe
POST /v1/ferrets/:ferretId/input-requests/:requestId/save
POST /v1/ferrets/:ferretId/phone-approvals/:approvalId/refuse
POST /v1/password-changes/:id/answer
POST /v1/sign-in-grants/:ask/answer
POST /v1/sign-in-rules/stages
POST /v1/sign-in-rules/stages/:stage/bind
POST /v1/sign-in-rules/stages/:stage/commit
POST /v1/sign-in-rules/stages/:stage/confirm-in-app
POST /v1/sign-in-stops/:id/answer
POST /v1/ssh-grants/:ask/answer
POST /v1/watches/:task/approve
POST /v1/worker-access/asks/:ask/answer
POST /v1/worker-access/asks/:ask/press
POST /v1/worker-access/workers/:worker/press
POST /v1/worker-access/workers/:worker/reaches
PUT /v1/git-accounts/merge-grants/:ferret
PUT /v1/warden/setup-answer
`;

/** It hands out the value of a secret. */
const VALUE = `
POST /v1/accounts/:id/reveal
POST /v1/secrets/reveal
`;

/** A form or a sign-in window the person has open. */
const FORM = `
DELETE /v1/accounts/:id/factors/seed/:stage
DELETE /v1/antigravity/sign-in
DELETE /v1/chatgpt-signin/sign-in/:flowId
DELETE /v1/copy-rules/stages/:stage
DELETE /v1/kiro/sign-in
DELETE /v1/logins/sign-in/:flowId
DELETE /v1/mcp/auth/flows/:flowId
DELETE /v1/sign-in-rules/stages/:stage
GET /v1/accounts/:id/factors/seed/:stage
GET /v1/accounts/seed-stages/:stage
GET /v1/antigravity/sign-in
GET /v1/chatgpt-signin/sign-in/:flowId
GET /v1/copy-rules/stages
GET /v1/copy-rules/stages/:stage
GET /v1/git-accounts/:provider/device/:flowId
GET /v1/kiro/sign-in
GET /v1/kiro/sign-in/look
GET /v1/logins/sign-in/:flowId
GET /v1/sign-in-rules/stages/:stage
POST /v1/accounts/:id/factors/seed
POST /v1/accounts/:id/factors/seed/:stage/commit
POST /v1/accounts/:id/factors/seed/:stage/confirm-in-app
POST /v1/antigravity/sign-in/code
`;

/** The person's own message box, screen, call or device, or a link between computers. */
const SCREEN = `
DELETE /v1/push/subscriptions/:pushId
GET /v1/copy-saves
GET /v1/copy-saves/:saveId
GET /v1/device-codes
GET /v1/ferrets/:ferretId/attach
GET /v1/ferrets/:ferretId/copies
GET /v1/ferrets/:ferretId/input-requests/:requestId/shot
GET /v1/ferrets/:ferretId/phone-approvals/:approvalId
GET /v1/ferrets/:ferretId/shared-draft
GET /v1/ferrets/:ferretId/shared-draft/stream
GET /v1/input-requests
GET /v1/phone-approvals
GET /v1/push/subscriptions
GET /v1/relocate/exports/:exportId/chunks/:index
GET /v1/relocate/offers/:offerId/chunks
GET /v1/remotes/link
GET /v1/voice/stream
POST /v1/board/tasks/:taskId/design/read
POST /v1/chatgpt-signin/logins/:login/welcome-seen
POST /v1/ferrets/:ferretId/apps/:sha256/call
POST /v1/ferrets/:ferretId/composer
POST /v1/ferrets/:ferretId/console/input
POST /v1/ferrets/:ferretId/shared-draft
POST /v1/ferrets/:ferretId/surfaces/browser/control
POST /v1/ferrets/:ferretId/surfaces/terminals/control
POST /v1/onboarding/reset
POST /v1/onboarding/steps/:plugin/:stepId
POST /v1/pair/asks/answer
POST /v1/pair/redirect
POST /v1/passkeys
POST /v1/passkeys/failure
POST /v1/passkeys/options
POST /v1/passkeys/registration-window
POST /v1/push/seen
POST /v1/push/subscriptions
POST /v1/registry/links/open
POST /v1/registry/links/resume
POST /v1/step-up
POST /v1/step-up/minute
POST /v1/step-up/options
POST /v1/stt/enhance
POST /v1/unlock
POST /v1/unlock/options
POST /v1/voice/kept/:turn/drop
POST /v1/voice/kept/:turn/send
POST /v1/voice/warm
POST /v1/workers/key
PUT /v1/registry-shares/:shareId/new-passkey
PUT /v1/relocate/offers/:offerId/chunks/:index
`;

const keysOf = (list: string): readonly string[] => list.trim().split('\n');

const OPENED: ReadonlyMap<string, 'ferret' | 'lead'> = new Map([
  ...keysOf(OPEN).map(key => [key, 'ferret'] as const),
  ...keysOf(LEADS).map(key => [key, 'lead'] as const),
]);

/** Every door with its kind, in the order of the lists (a test looks for one that stands twice). */
export const DOOR_ROWS: readonly (readonly [key: string, door: Door])[] = [
  ...keysOf(WORK).map(
    key => [key, { kind: 'work', ...(OPENED.has(key) ? { open: OPENED.get(key) as 'ferret' | 'lead' } : {}) }] as const,
  ),
  ...ASKED.flatMap(([words, list]) => keysOf(list).map(key => [key, { kind: 'asked', words }] as const)),
  ...keysOf(SHOWN).map(key => [key, { kind: 'shown' }] as const),
  ...keysOf(ANSWER).map(key => [key, { kind: 'answer' }] as const),
  ...keysOf(VALUE).map(key => [key, { kind: 'value' }] as const),
  ...keysOf(FORM).map(key => [key, { kind: 'form' }] as const),
  ...keysOf(SCREEN).map(key => [key, { kind: 'screen' }] as const),
];

const DOORS: ReadonlyMap<string, Door> = new Map(DOOR_ROWS);

/** The door of a route key (`'POST /v1/…'`); `undefined` for a route that is not a person's alone. */
export const doorOf = (key: string): Door | undefined => DOORS.get(key);
