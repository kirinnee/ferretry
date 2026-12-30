import {
  FerretsChanged,
  FerretsPort,
  FerretStarted,
  LaunchParts,
  LaunchRoots,
  StartDecide,
  NEW_FERRET_PROJECT_SLOT,
} from '@ferretry/core-ferrets/contract';
import { appAction, definePlugin, panel, route, screen, verb } from '@ferretry/kernel/manifest';
import { LoginsPort } from './contract/logins-stand-in.ts';
import {
  filesystemConfigure,
  filesystemUse,
  PROJECT_ACCOUNTS_AUDIT,
  PROJECT_ARCHIVED_AUDIT,
  PROJECT_UNARCHIVED_AUDIT,
  PROJECT_EXTRA_REPO_ADDED_AUDIT,
  PROJECT_EXTRA_REPO_REMOVED_AUDIT,
  PROJECT_FOLDER_CREATED_AUDIT,
  PROJECT_MOVED_AUDIT,
  PROJECT_REGISTERED_AUDIT,
  PROJECT_REPO_ORDER_AUDIT,
  PROJECT_SETTINGS_PROPOSAL_CLEARED_AUDIT,
  PROJECT_SETTINGS_PROPOSED_AUDIT,
  PROJECT_REPO_CLONED_AUDIT,
  PROJECT_REMOVED_AUDIT,
  PROJECT_RENAMED_AUDIT,
  ProjectRegistered,
  ProjectRemoved,
  ProjectAccountsChanged,
  ProjectChanged,
  PROJECTS_STATE,
  PROJECT_SETTINGS_CONFIG,
  ProjectsPort,
  SETTINGS_PROPOSALS_STATE,
  SUGGESTIONS_STATE,
} from './contract/index.ts';
import { CONFIG_ASK_ITEMS, ConfigAskTitles, TREE_GIT_READS } from '@ferretry/kernel/contract';
import { GatePort } from '@ferretry/core-gate/contract';
import { ConversationPort, ReferenceCatalog } from '@ferretry/plugin-conversation/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';

/**
 * Projects (§2.3): the repositories Ferretry knows by name. A list of folders, kept by a small code plugin. It grants
 * nothing: which folder a ferret may open is checked by the core (`WorkFolders`).
 */
export default definePlugin({
  id: 'projects',
  title: 'Projects',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],
  words: [{ word: 'project', means: 'a repository Ferretry knows by name', insteadOf: ['repo'] }],

  provides: { projects: ProjectsPort },

  // `launch.roots`: which folders are known projects decides whether a governed device's start is an ordinary act or
  // terminal access. `ferret.started`: a ferret started in an unregistered repository gets that folder suggested (never registered). Neither grants anything.
  hooks: {
    takes: [
      { hook: LaunchRoots, key: 'projects' },
      // One instruction for a ferret in a project folder with no repository of its own, or in a linked worktree.
      { hook: LaunchParts },
      { hook: FerretStarted },
      { hook: StartDecide },
      // The `+` menu of a ferret's composer: the machine's projects, by handle (Conversation reads it back through its one references route).
      { hook: ReferenceCatalog, key: '+' },
      // A ferret's settings ask about a project's file shows the project by its name and handle, never by its number.
      { hook: ConfigAskTitles, key: CONFIG_ASK_ITEMS },
    ],
  },

  /**
   * How a ferret makes a worktree (docs/project-worktrees.md): every ferret, lead or helper, Claude or Codex, so the
   * checkout lands in the project's worktree root. `role: 'any'`, no `harness`.
   */
  instructions: [{ id: 'worktrees', text: 'instructions/worktrees.md', when: { role: 'any' } }],

  actions: {
    routes: [
      // Today's `catalogs` mount (`GET|POST /v1/projects`), descriptors copied. Paths are private daemon state: operator.
      route('GET /v1/projects', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of the project list' },
        guard: { none: 'folder names and paths only; no pane, page or vault text' },
      }),
      route('POST /v1/projects', {
        minimum: 'operator',
        caller: 'any',
        capability: filesystemConfigure,
        noStore: true,
        audit: { record: PROJECT_REGISTERED_AUDIT },
        guard: { none: 'answers the registered record; no pane, page or vault text' },
      }),
      // NEW in P3: folders worth making projects of (a repository, or a folder holding some), found by a bounded scan of the home
      // and by where ferrets were started. A suggestion is never registered by itself. A person's read (names only).
      route('GET /v1/projects/suggestions', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of folder names under the home that could be projects' },
        guard: {
          none: 'folder names, repository folder names and counts only; no file content, no pane, page or vault text',
        },
      }),
      route('POST /v1/projects/suggestions/scan', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        naturallyIdempotent:
          'a scan only reads the home folder and replaces the held result with what it finds again, so a repeat is the same scan',
        audit: {
          skip: 'starts the same read of folder names the suggestions route answers from; changes nothing on the host',
        },
        guard: { none: 'answers the held suggestions and that a scan is running; folder names only' },
      }),
      route('POST /v1/projects/suggestions/dismiss', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        naturallyIdempotent:
          'putting a folder off adds it to a set, so a repeat after a lost answer leaves the same set',
        audit: { skip: 'remembers that a folder name is not wanted as a suggestion; registers and changes nothing' },
        guard: { none: 'answers the held suggestions; folder names only' },
      }),
      // NEW in B5-19 S3, S4: where a clone or a repo scan stands (phase, git's own percent or the scan's own counts, and the
      // project or the repositories when done).
      route('GET /v1/projects/jobs/:id', {
        minimum: 'operator',
        caller: 'any',
        noStore: true,
        audit: { skip: 'a read of how far a clone or a scan has got' },
        guard: {
          none: "a phase, a percent, counts and the registered record or the repositories found (folder names and remote addresses, never with a password); the job id is the caller's own unguessable handle",
        },
      }),
      // NEW in B5-19 S11: rename a project (its name only; the id, board and history stay). A person's act, never a ferret's.
      route('PATCH /v1/projects/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent:
          'a rename sets the name to the one asked for, so a repeat after a lost answer leaves the same record',
        audit: { record: PROJECT_RENAMED_AUDIT },
        guard: { none: 'answers the project record: its id, name and folder; no pane, page or vault text' },
      }),
      // NEW in P2 (Projects design, "Folder moved"): the project’s folder was moved on disk; its id, name, board and settings stay.
      route('POST /v1/projects/:id/move', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent:
          'a move sets the folder to the one asked for, so a repeat after a lost answer leaves the same record',
        audit: { record: PROJECT_MOVED_AUDIT },
        guard: { none: 'answers the project record: its id, name and folder; no pane, page or vault text' },
      }),
      // NEW in P3 (Projects design, "Archived"): hide a project (no new ferret, board read-only) or put it back. Nothing is deleted.
      route('POST /v1/projects/:id/archive', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent:
          'archiving an archived project answers the same record, so a repeat after a lost answer is harmless',
        audit: { record: PROJECT_ARCHIVED_AUDIT },
        guard: { none: 'answers the project record: its id, name and folder; no pane, page or vault text' },
      }),
      route('POST /v1/projects/:id/unarchive', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent: 'unarchiving a project that is not archived answers the same record',
        audit: { record: PROJECT_UNARCHIVED_AUDIT },
        guard: { none: 'answers the project record: its id, name and folder; no pane, page or vault text' },
      }),
      route('GET /v1/projects/:id/folder', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of whether one registered folder still exists' },
        guard: { none: 'one yes or no; no folder name, no pane, page or vault text' },
      }),
      // NEW in 5.0 (`fy project remove`, §2.3): a person's act, never a ferret's.
      route('DELETE /v1/projects/:id', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        audit: { record: PROJECT_REMOVED_AUDIT },
        guard: {
          none: 'answers the removed record, the worktree folders removed and the ones left; no pane, page or vault text',
        },
      }),
      // NEW in P9: what deleting a project would do to its worktrees (unpushed commits, uncommitted files, live ferrets), read before it is asked.
      route('GET /v1/projects/:id/removal', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of worktree folder names, branch names and counts for a project' },
        guard: {
          none: 'worktree folder and branch names, commit and file kinds, ferret names; no file content, no pane, page or vault text',
        },
      }),
      // NEW in r9 (B6): the folder explorer behind the project picker. Names anywhere the skip list allows, never a private
      // folder (`daemon/features/folders/fence.ts`); a person's act, never a ferret's. The home is `filesystem.use`; a place
      // outside it is `filesystem.configure` (passkey step-up for a remote device), asked by the handler.
      route('GET /v1/projects/folders', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of folder names; outside the home folder it also needs filesystem.configure' },
        guard: { none: 'folder names, kinds and times only; no file content, no pane, page or vault text' },
      }),
      route('POST /v1/projects/folders', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        audit: { record: PROJECT_FOLDER_CREATED_AUDIT },
        guard: { none: 'answers the new folder path; no pane, page or vault text' },
      }),
      // NEW in r9 (B5): which git accounts a project uses, and the repositories found inside its folder. A person's act.
      route('PUT /v1/projects/:id/accounts', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        audit: { record: PROJECT_ACCOUNTS_AUDIT },
        guard: { none: 'answers the project record: account ids and repository names; no pane, page or vault text' },
      }),
      // NEW in P5 (multi-repo cards): the order a card's pull requests merge in. A person's act; it only narrows what may merge now.
      route('PUT /v1/projects/:id/repo-order', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent: 'saving the same order again answers the same order',
        audit: { record: PROJECT_REPO_ORDER_AUDIT },
        guard: { none: 'answers repository addresses (owner/name); no pane, page or vault text' },
      }),
      route('GET /v1/projects/:id/repos', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of repository folder names and remote addresses inside a registered project' },
        guard: {
          none: 'folder names and remote addresses (never with a password); no file content, no pane, page or vault text',
        },
      }),
      // NEW in P6 (owner Q1): a git repository from elsewhere added to a project, or taken off it. A person's act.
      route('POST /v1/projects/:id/repos/extra', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent: 'adding a repository the project already holds answers the same record',
        audit: { record: PROJECT_EXTRA_REPO_ADDED_AUDIT },
        guard: { none: 'answers the project record: folder names; no pane, page or vault text' },
      }),
      route('DELETE /v1/projects/:id/repos/extra', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent: 'taking off a repository the project does not hold answers the same record',
        audit: { record: PROJECT_EXTRA_REPO_REMOVED_AUDIT },
        guard: { none: 'answers the project record: folder names; no pane, page or vault text' },
      }),
      // NEW in B5-19 S4: the same scan as the route above, run as a job so the wizard can show live counts; the answer is the job.
      route('POST /v1/projects/:id/repos/scan', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        naturallyIdempotent:
          'a scan only reads the folder and replaces what it found with what it finds again, so a repeat after a lost answer is another job with the same result',
        audit: {
          skip: 'starts the same read of repository folder names and remote addresses the plain scan route does',
        },
        guard: {
          none: 'a job in its first phase; folder names and remote addresses (never with a password) arrive through the job read',
        },
      }),
      // NEW in F-101: clone another repository into a project that already exists. A person's act that writes the disk.
      route('POST /v1/projects/:id/repos', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        audit: { record: PROJECT_REPO_CLONED_AUDIT },
        guard: {
          none: 'answers repository folder names and remote addresses (never with a password); no pane, page or vault text',
        },
      }),
      // NEW in P8 ("Copy settings to…"): another machine's settings for this project, HELD for the owner. Nothing is applied here:
      // the owner applies through the ordinary config-file write, where a loosening is held as ever. Person only, behind the unlock.
      route('GET /v1/projects/:id/settings-proposal', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        audit: { skip: 'a read of the settings another machine proposed (a file never holds a secret value)' },
        guard: {
          none: 'the held settings files, secret-free by the check made when they were received; no pane, page or vault text',
        },
      }),
      route('PUT /v1/projects/:id/settings-proposal', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent: 'a proposal replaces the one held for the project, so a repeat leaves the same proposal',
        audit: { record: PROJECT_SETTINGS_PROPOSED_AUDIT },
        guard: { none: 'answers the held proposal: settings files with no secret value; no pane, page or vault text' },
      }),
      route('DELETE /v1/projects/:id/settings-proposal', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemConfigure,
        noStore: true,
        naturallyIdempotent: 'discarding a proposal that is not held answers the same empty answer',
        audit: { record: PROJECT_SETTINGS_PROPOSAL_CLEARED_AUDIT },
        guard: { none: 'answers that nothing is held; no pane, page or vault text' },
      }),
      // NEW in &F6061 U5: the project's file finder, names only. A person's read of a registered folder, like the repos scan:
      // `filesystem.use` (a rescan reads and changes nothing on the host, so it is `use` too).
      route('GET /v1/projects/:id/files', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of file names inside a registered project folder' },
        guard: 'secrets',
      }),
      // The project's file reader: ONE file's content below a registered folder, a person's masked read done by Ferrets
      // (the same service as `fs/file`). `filesystem.use` as that read; a ferret or the Warden's token is refused.
      route('GET /v1/projects/:id/files/content', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a file read records nothing, as fs/file does not' },
        guard: 'secrets',
      }),
      route('GET /v1/projects/:id/files/status', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'a read of counts and folder names about a project file index' },
        guard: 'secrets',
      }),
      route('POST /v1/projects/:id/files/rescan', {
        minimum: 'operator',
        caller: 'person',
        capability: filesystemUse,
        noStore: true,
        audit: { skip: 'starts a rebuild of an in-memory index; reads the folder, writes nothing on the host' },
        guard: 'secrets',
      }),
    ],
    cli: [
      verb('project add', {
        summary: 'register a folder as a project; a folder already registered prints the one it is',
        args: [{ name: 'path', help: 'the folder, such as `.`' }],
        options: [
          { flag: '--name <name>', help: "the project's name; default: the folder's name" },
          { flag: '--bring-back', help: 'the folder was a deleted project’s: bring its board back' },
          { flag: '--fresh', help: 'the folder was a deleted project’s: start a new project instead' },
          { flag: '--json', help: 'print the project as JSON, with whether it was created' },
        ],
      }),
      verb('project show', {
        summary:
          'one project: its name, handle, id and folder, the runtime and the Git accounts it links (a message’s `+ferretry` is `project show +ferretry`)',
        args: [{ name: 'project', help: 'the project’s `+handle`, name, id or folder' }],
        options: [{ flag: '--json', help: 'print the project as JSON' }],
      }),
      verb('project link', {
        summary:
          'link a project to an AI login (runtime) and Git accounts; in a ferret’s pane it asks, and a person decides',
        args: [{ name: 'project', help: 'the project’s +handle, name, id or folder' }],
        options: [
          { flag: '--runtime <name>', help: 'the runtime its ferrets start on when a start names nothing' },
          { flag: '--git <account>', help: 'a Git account it uses (repeat for several; the first is the default)' },
          {
            flag: '--why <reason>',
            help: 'in a ferret’s pane: why, in plain words the owner reads (at most 280 characters)',
          },
          { flag: '--json', help: 'print what was changed or asked as JSON' },
        ],
      }),
      verb('project list', {
        summary: 'every registered project: name, handle, id and folder',
        args: [],
        options: [{ flag: '--json', help: 'print the registry as JSON' }],
      }),
      verb('project move', {
        summary: 'point a project at the folder you moved it to; it keeps its id, name, board and settings',
        args: [
          { name: 'project', help: 'the project’s +handle, name, id or old folder' },
          { name: 'folder', help: 'the folder it is in now, such as `.`' },
        ],
        options: [
          { flag: '--confirm-home', help: 'say yes to making your whole home folder the project' },
          {
            flag: '--confirm-different',
            help: 'say yes when the folder holds a different repository than the project was set up with',
          },
          { flag: '--json', help: 'print the project as JSON' },
        ],
      }),
      verb('project archive', {
        summary: 'hide a project: no new ferret starts in it and its board is read-only; nothing is deleted',
        args: [{ name: 'project', help: 'the project’s +handle, name, id or folder' }],
        options: [{ flag: '--json', help: 'print the project as JSON' }],
      }),
      verb('project unarchive', {
        summary: 'put an archived project back in the list',
        args: [{ name: 'project', help: 'the project’s +handle, name, id or folder' }],
        options: [{ flag: '--json', help: 'print the project as JSON' }],
      }),
      verb('project remove', {
        summary: 'forget a registered project, showing its worktrees first; the folder itself is left alone',
        args: [{ name: 'project', help: 'the project’s +handle, name, id or folder' }],
        options: [
          {
            flag: '--remove-worktrees',
            help: 'delete the project’s worktrees with it (needs the accept flags for any that would lose work)',
          },
          { flag: '--keep-worktrees', help: 'forget the project and leave its worktrees where they are' },
          {
            flag: '--accept-unpushed <folder>',
            help: 'agree to lose the unpushed commits of this worktree (repeatable) (default: [])',
          },
          {
            flag: '--accept-dirty <folder>',
            help: 'agree to lose the uncommitted files of this worktree (repeatable) (default: [])',
          },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
    ],
    app: [appAction('project.remove', { on: 'project', label: 'Remove', calls: 'DELETE /v1/projects/:id' })],
  },

  ui: {
    screens: [
      screen('projects', { path: 'projects', nav: { label: 'Projects', icon: 'folder', order: 35 } }),
      screen('project', { path: 'projects/:id' }),
      screen('project-settings', { path: 'projects/:id/settings' }),
    ],
    // The registered-projects picker Ferrets' New ferret page offers as a slot above its Folder box: Projects contributes,
    // Ferrets imports nothing of it.
    panels: [
      panel(NEW_FERRET_PROJECT_SLOT, { id: 'new-ferret-projects', order: 10 }),
      // The setup flow's last page: the first ferret (what it should do, where, and Start ferret).
      panel('onboarding.step', { id: 'onboarding-step', order: 90 }),
      // The page BEFORE it: connect GitHub accounts (Git accounts' own card, mounted through `projects.connect-account`).
      panel('onboarding.step', { id: 'github-step', order: 89 }),
    ],
  },

  // The setup flow ends in the first ferret: a device page (so it is the LAST page, after the machine's and this device's own),
  // with its own bar segment. "Connect GitHub" comes BEFORE it, in the
  // same segment: a device step and an offer (`OFFERS` in Onboarding), so it never counts toward the machine's `complete` and cannot reopen a finished setup.
  onboarding: [
    { id: 'first-ferret', title: 'Your first ferret', order: 90, side: 'client', group: 'Projects', stepHost: true },
    {
      id: 'github',
      title: 'Connect GitHub',
      order: 89,
      side: 'client',
      group: 'Projects',
      stepHost: true,
    },
  ],

  data: {
    state: [PROJECTS_STATE, SUGGESTIONS_STATE, SETTINGS_PROPOSALS_STATE],
    // `config/projects/<project-id>.yaml`: a project's own settings (B5-19 S5). Removed with the project.
    config: [PROJECT_SETTINGS_CONFIG],
    readModels: ['projects'],
    publishes: [ProjectRegistered, ProjectRemoved, ProjectAccountsChanged, ProjectChanged],
    // The file finder's index is refreshed when a ferret stops working in a project, or a project is registered or removed.
    subscribes: [FerretsChanged, ProjectRegistered, ProjectRemoved],
  },

  // Which folder a ferret works in, to tell which project a turn end touched. Soft: with no Ferrets, nothing refreshes early.
  // The first ferret's step (onboarding O7) reads the runtimes catalog and the setup scan to say which tools are ready and
  // which folders a tool already knows; with no Runtimes it offers a new empty project and says no tool is ready.
  // Conversation is optional, as for every other reference.catalog provider (Skills' lead ruling, 2026-11-07): with it off, Projects
  // boots and nothing asks it for a `+` menu.
  // Logins names each runtime in that step (the app half reads `GET /v1/logins`); off = each runtime is named from itself.
  uses: {
    ferrets: FerretsPort,
    runtimes: RuntimesPort,
    gate: GatePort,
    conversation: ConversationPort,
    logins: LoginsPort,
  },

  // The list program (`fyd work`): a large project's files are listed and searched beside the daemon, never in it.
  tail: { entry: 'tail/hosted.ts', hosts: 'work' },

  // Registering touches only the folder the owner named, once (`imports` root, §7.7); `git` clones and initialises. `ssh` is
  // only ever `ssh -G <nickname>` (prints the resolved ssh config, connects to nothing): it tells a GitHub nickname from a host.
  permissions: {
    roots: ['imports'],
    spawn: ['git', 'mkdir', 'rmdir', 'ssh'],
    readOnlySpawn: TREE_GIT_READS,
    writePins: [{ root: 'imports', capability: filesystemConfigure.capability }],
  },
});
