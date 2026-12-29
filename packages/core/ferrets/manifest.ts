import { AgendaContext, AsksPortV2 } from '@ferretry/core-asks/contract/v2';
import { Bearers, GatePort, HostRevoked } from '@ferretry/core-gate/contract';
import { SecretScopes, VaultPort } from '@ferretry/core-vault/contract';
import { type ConfigDef, FILE_GIT_READS, SyncObjects, WORKTREE_GIT_READS } from '@ferretry/kernel/contract';
import { definePlugin, panel, renderer, screen, settingsTab } from '@ferretry/kernel/manifest';
import {
  ArchiveKeeps,
  AutoResumeDecide,
  CompactionHistoryHook,
  ReplyDraftsHook,
  FerretChanged,
  FerretStopIntent,
  FerretStopping,
  FerretStarted,
  FerretDone,
  FerretSignal,
  FerretWake,
  FerretWorkRules,
  FerretsChanged,
  FerretsPort,
  FERRETS_STATE,
  Harnesses,
  AcpHarnesses,
  LaunchParts,
  LaunchRoots,
  OpeningAttachments,
  ConversationStage,
  QuestionOpen,
  LimitsConfigFile,
  Logins,
  MachineCredentials,
  Runners,
  RuntimeStart,
  SitrepLines,
  JobKeeper,
  TerminalRoots,
  StartChoose,
  StartDecide,
  WorkFoldersPort,
  AgentControlPort,
  FERRET_MENU_SLOT,
} from './contract/index.ts';
import actions from './manifest/generated/actions.ts';

/**
 * Ferrets (§2.2): who each ferret is, its name, parent, pack, token and state. Starting and stopping are done by a
 * harness plugin through a runner. Core. Its routes (ferret list, start, stop, resume, fork, sitrep) are added by the
 * Ferrets port with today's descriptors; the day-1 spine declares the contract surface only.
 */
export default definePlugin({
  id: 'ferrets',
  title: 'Ferrets',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: ['instruction'],
  words: [
    {
      word: 'sitrep',
      means: "a ferret's whole status: what it is doing across its tasks, its turn, its blockers",
      insteadOf: ['status'],
    },
    { word: 'start', means: 'bring a ferret up', insteadOf: ['spawn', 'launch'] },
    { word: 'stop', means: "end a ferret's process; it can resume", insteadOf: ['kill'] },
    { word: 'state', means: 'starting, working, idle, stopped' },
  ],
  needs: { gate: GatePort, vault: VaultPort, asks: AsksPortV2 },
  doctor: ['own-kill'],
  provides: { ferrets: FerretsPort, workFolders: WorkFoldersPort, agentControl: AgentControlPort },
  /** The Tail host's program (`fyd tails`): the kernel starts and supervises it; it asks the daemon to mask (`redaction.mask`) and nothing else. */
  tail: { entry: 'tail/hosted.ts', hosts: 'tails', hostMethods: ['redaction.mask'] },
  actions,
  // The ferret's own pages and header (today's packages/pwa new-session page, migrate sheet, session top bar, Actions ▾,
  // Info and file browser). `new-ferret` and `move` OFFER the two account slots (contract/slots.ts) that Runtimes
  // contributes its runtime picker to; neither half imports the other. The header is panels on `ferret.toolbar`, the
  // file browser a panel on `ferret.side`; the screen that hosts them (Conversation's chat) mounts the slots.
  ui: {
    // The list on the notice "N ferrets are due to be deleted", with a Keep press each (Agenda mounts it).
    renderers: [renderer('ask', { source: 'due-ferrets' })],
    // The same list for every archived ferret, the next to go first: a later one can be kept too.
    settings: [settingsTab('old-ferrets', { icon: 'archive', group: 'machine', label: 'Old ferrets', order: 63 })],
    screens: [
      screen('ferrets', { path: 'ferrets', nav: { label: 'Ferrets', icon: 'list', order: 5 } }),
      screen('new-ferret', { path: 'new', title: 'New ferret' }),
      screen('move', { path: 'ferrets/:ferret/move' }),
    ],
    panels: [
      panel('ferret.toolbar', { id: 'name', order: 10 }),
      panel('ferret.toolbar', { id: 'status', order: 20 }),
      // Everything else about a ferret is one click behind the header's one menu (Conversation's Modes button).
      panel(FERRET_MENU_SLOT, { id: 'info', order: 10 }),
      panel(FERRET_MENU_SLOT, { id: 'actions', order: 20 }),
      panel('ferret.side', { id: 'files', order: 40 }),
      // Setup › Info and Setup › Runtime: what the Info panel over the page used to say, now two tabs of the side column.
      panel('ferret.side', { id: 'ferret-info', order: 42 }),
      panel('ferret.side', { id: 'ferret-runtime', order: 43 }),
      // Settings › This device (S4): "Group Needs you at the top", before the conversation width.
      panel('device.settings', { id: 'needs-you', order: 15 }),
      panel('ferret.side', { id: 'instructions', order: 41 }),
      // A computer's first page (`docs/home-page.md`): who works, who needs the person, who rests and who stopped.
      panel('home.ferrets', { id: 'home-ferrets', order: 10 }),
      // A ferret parked on the person that nobody else names gets a line in "Needs you", after the asks (order 10).
      panel('home.needs', { id: 'home-parked', order: 12 }),
    ],
  },

  /** Never reached by a ferret, through any root: the digests of every ferret token (`PrivacyDecl`). */
  privacy: {
    // `sessions/*/environment.json` is each ferret's plaintext `fys_` credential (the kernel's own `sessions` root).
    private: ['tokens.json', 'sessions/*/environment.json'],
  },
  workers: ['reservations', 'lineage', 'tail-rows'],
  data: {
    // Generated from contract/state/*.state.ts: a state file is a new file there, never a line here.
    state: [...FERRETS_STATE],
    // Cast: see packages/core/gate/manifest.ts (leaf `ConfigDef<unknown>` variance; reported to the lead).
    // biome-ignore lint/suspicious/noExplicitAny: the leaf cast named above
    config: [LimitsConfigFile as ConfigDef<any>],
    publishes: [FerretsChanged],
    // A linked Tail host Gate revoked: the ferrets recorded on it are not reachable again (FT-24).
    subscribes: [HostRevoked],
  },
  hooks: {
    offers: [
      { hook: Harnesses },
      { hook: AcpHarnesses },
      { hook: Runners },
      { hook: Logins },
      { hook: MachineCredentials },
      { hook: LaunchParts },
      { hook: OpeningAttachments },
      { hook: ConversationStage },
      { hook: QuestionOpen },
      { hook: LaunchRoots },
      { hook: CompactionHistoryHook },
      { hook: ReplyDraftsHook },
      { hook: RuntimeStart },
      { hook: StartChoose },
      { hook: StartDecide },
      { hook: ArchiveKeeps },
      { hook: AutoResumeDecide },
      { hook: SitrepLines },
      { hook: JobKeeper },
      { hook: TerminalRoots },
      { hook: FerretChanged },
      { hook: FerretStopping },
      { hook: FerretStopIntent },
      { hook: FerretStarted },
      { hook: FerretSignal },
      { hook: FerretWorkRules },
      { hook: FerretDone },
      { hook: FerretWake },
    ],
    takes: [
      { hook: Bearers, key: 'ferret' },
      { hook: AgendaContext, key: 'ferrets' },
      // The Vault asks which project a ferret was started in, to resolve project secrets for it (`SecretScopes`).
      { hook: SecretScopes, key: 'ferrets' },
      { hook: SyncObjects },
    ],
  },
  /** A ferret may change its own model and effort (docs/launch-settings.md): every ferret, lead or helper, either harness. */
  instructions: [{ id: 'ferret-settings', text: 'instructions/ferret-settings.md', when: { role: 'any' } }],
  // Moves and forks (copying today's reach): a harness home is read through the read-only `harness-history` root, a
  // pane's process tree through `ps` and procfs (tmux joins when the pane preflight is bound, through Terminals' runner).
  // `git`: the file browser's status, listing and diff, and the managed worktrees (today's Git runner).
  // `imports` (read-only): the repository worktree list of a REGISTERED project reads the folders that project's own record names,
  // and a person reads one file of such a folder (FILE_GIT_READS: is it ignored).
  permissions: {
    roots: ['worktrees', 'scratch', 'work', 'harness-history', 'sessions', 'imports', 'agent-homes'],
    spawn: ['git', 'ps', 'sysctl'],
    readOnlySpawn: [...WORKTREE_GIT_READS, ...FILE_GIT_READS],
    // `fy history claim` names the runtime it is claiming for in the refusal another claimant reads (FY_RUNTIME).
    cliEnvReads: ['FY_RUNTIME'],
    // Which package manager is there, by name (nothing is run): a git-less `fy worktree fork` says the line that gets git.
    which: true,
    hostFacts: true,
    checkDirectory: true,
  },
});
