import type { FerretId } from '@ferretry/kernel/contract';
import { type Brand, InstantSchema, KEBAB_NAME } from '@ferretry/std';
import { z } from 'zod';
import { HarnessKeySchema } from './harness-key.ts';
export { HarnessKeySchema, HarnessPluginKeySchema, AcpHarnessKeySchema } from './harness-key.ts';
import {
  FerretProjectIdSchema,
  SessionProvenanceSchema,
  SessionTransferEdgeSchema,
  TranscriptProvenanceSchema,
  TranscriptViewSchema,
} from './records.ts';
import { SessionOutdatedSchema } from './view/ferret-view.ts';
import { LinkChipSchema, TailHostIdSchema } from './tail/link.ts';

/**
 * Ferret identity (§2.2): ids, names, parent/child, packs, the state machine. `FerretId` is the kernel's (it only
 * carries it); Ferrets mints it. Today's session id shape, unchanged.
 */
export type { FerretId };

export const FerretIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u, 'a ferret id is letters, digits, - and _')
  .transform(value => value as FerretId);

/**
 * What the model check kept about a start that went past the advice with `--bypass "<reason>"`: the model it asked for, the one the
 * rule recommended, the reason in the caller's own words, and when. One quiet line on the ferret's page and in the pack view reads it
 * ("Opus 5.6 instead of Sonnet 5.5: <reason>"); the words are never judged.
 */
export const ModelCheckNoteSchema = z.strictObject({
  /** The model the start named (absent: it named none). */
  asked: z.string().min(1).max(200).optional(),
  /** The model the routing rule recommended at that moment (absent: nothing named was ready). */
  recommended: z.string().min(1).max(200).optional(),
  reason: z.string().min(1).max(2_000),
  at: InstantSchema,
});
export type ModelCheckNote = z.infer<typeof ModelCheckNoteSchema>;

/** A ferret's name as the owner reads it (`:name` references it). */
export const FerretNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/u, 'a ferret name is letters, digits, spaces, . - and _');

export type PackId = Brand<string, 'PackId'>;
export const PackIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u)
  .transform(value => value as PackId);

/**
 * The harnesses this build ships (`claude-code`, `codex`). A type-level convenience only: it is NOT the list of
 * harnesses a machine has. That list is the registry the harness plugins declare (the `Harness` providers under
 * `harnesses`, asked through `FerretsApi.harnessKeys()`); a third plugin adds a key without editing this file.
 */
export const KNOWN_HARNESS_KEYS = ['claude-code', 'codex'] as const;
export type KnownHarnessKey = (typeof KNOWN_HARNESS_KEYS)[number];

/**
 * The plugins allowed to provide a harness under `harnesses` (the hook's `takers`, a security-path allowlist): the ids of
 * the harness plugins this build ships. A third harness plugin is added HERE, beside the keys it declares, and nowhere else.
 */
export const HARNESS_PLUGIN_IDS: readonly string[] = [
  ...KNOWN_HARNESS_KEYS,
  'opencode',
  'antigravity',
  'copilot',
  'kiro',
  'dsh',
  'ferretry-harness',
];

/**
 * The closed spelling of those two keys, for a consumer that has not been opened yet (runtimes plan U4b opens each plugin
 * in its own step): its wire keeps rejecting any other key at its own boundary, exactly as before, and its code keeps
 * the two-literal type. A consumer that has been opened uses {@link HarnessKeySchema} and `harnessFacts` instead.
 */
export const KnownHarnessKeySchema = z.enum(KNOWN_HARNESS_KEYS);
/** Whether `key` is one of the two this build ships: the entry check where an open key meets a not-yet-opened consumer. */
export const isKnownHarnessKey = (key: string): key is KnownHarnessKey =>
  (KNOWN_HARNESS_KEYS as readonly string[]).includes(key);

/**
 * A harness key under `harnesses`: the harness plugin's id. Open: `KnownHarnessKey` keeps its literals (so `=== 'codex'`
 * and autocompletion still work) and any other well-shaped string is a key too. Whether a key names a harness this
 * machine has is decided by the registry, never by this type.
 */
export type HarnessKey = KnownHarnessKey | (string & {});

/** A runner key under `runners`: `tmux` (a pane) or `acp` (an agent spoken to over stdio JSON-RPC, no pane). */
export const RUNNER_KEYS = ['tmux', 'acp'] as const;
export const RunnerKeySchema = z.enum(RUNNER_KEYS);
export type RunnerKey = z.infer<typeof RunnerKeySchema>;

/** A login kind key under `logins` (§4.4). */
export const LOGIN_KIND_KEYS = ['anthropic', 'openai', 'api-key', 'proxy', 'endpoint', 'chatgpt'] as const;
export const LoginKindKeySchema = z.enum(LOGIN_KIND_KEYS);
export type LoginKindKey = z.infer<typeof LoginKindKeySchema>;

/** A configured login's name (`config/logins/<name>.yaml`); Logins owns the files, this is only the name. */
export const LoginNameSchema = z.string().regex(KEBAB_NAME).max(40);
/** A runtime's name (`config/runtimes/<name>.yaml`). */
export const RuntimeNameSchema = z.string().regex(KEBAB_NAME).max(40);

/** The four states (§1 word table): starting, working, idle, stopped. A stopped ferret can resume. */
export const FERRET_STATES = ['starting', 'working', 'idle', 'stopped'] as const;
export const FerretStateSchema = z.enum(FERRET_STATES);
export type FerretState = z.infer<typeof FerretStateSchema>;

/** A lead started it, or its parent did (a helper); the owner's ferrets have no parent. */
export const FerretRoleSchema = z.enum(['lead', 'helper']);
export type FerretRole = z.infer<typeof FerretRoleSchema>;

/** The longest harness sentence a `start_failed` cause keeps (`explained`). */
export const START_EXPLAINED_MAX = 300;

/**
 * Why a ferret ended, in today's words (the Warden's `ReviveCause` and `ReviveLeaveReason` names, unchanged). The
 * first four are an END NOBODY CHOSE (the terminal vanished, a signal killed the agent, it exited non-zero); the rest
 * are an end somebody decided or a launch that never ran: `stopped` (anyone stopped it), `completed` (it said
 * `signal done`), `start_failed` (it never started, or a launch failed) and `clean_exit` (exit 0).
 *
 * `start_failed.explained` is the harness's own fixed sentence for a start that failed at its first turn
 * (`Harness.startFailure`), kept so a plugin that hears the ferret stop can say why. Only that sentence is ever kept,
 * never what the pane showed, and only when it fits {@link START_EXPLAINED_MAX}.
 *
 * `terminal_gone.explained` is the runner's own sentence for a turn it PROVED a daemon restart cut off (`Runner.interruption`):
 * the ferret's state, its readout and the journal all say that turn was not finished, instead of an unexplained exit.
 *
 * `login_ended`: the agent died on a login Logins had said ended (its sign-in expired or was revoked). It is nobody's choice and
 * not a crash: it is never revived in place and never read as failed; the exit's own status or signal stays in the
 * journal's reason. Only Ferrets writes it, from `endOfExit`.
 */
export const FerretEndCauseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tmux_crashed') }),
  z.strictObject({
    kind: z.literal('terminal_gone'),
    explained: z.string().min(1).max(START_EXPLAINED_MAX).optional(),
  }),
  z.strictObject({ kind: z.literal('signal'), signal: z.number().int().positive() }),
  z.strictObject({ kind: z.literal('agent_crashed'), exitCode: z.number().int() }),
  z.strictObject({ kind: z.literal('stopped') }),
  z.strictObject({ kind: z.literal('completed') }),
  z.strictObject({ kind: z.literal('start_failed'), explained: z.string().min(1).max(START_EXPLAINED_MAX).optional() }),
  z.strictObject({ kind: z.literal('clean_exit') }),
  z.strictObject({ kind: z.literal('login_ended') }),
]);
export type FerretEndCause = z.infer<typeof FerretEndCauseSchema>;

/** Who first started a ferret: the kind of the launch origin it was born under (`LaunchOrigin.kind`). */
export const FerretBirthSchema = z.enum(['person', 'daemon', 'agent']);
export type FerretBirth = z.infer<typeof FerretBirthSchema>;

/** `state/ferrets/<ferret>/ferret.json`: who a ferret is. Turn, usage and transcript facts are other owners'. */
export const FerretRecordSchema = z.strictObject({
  format: z.literal(1),
  id: FerretIdSchema,
  name: FerretNameSchema,
  parent: FerretIdSchema.optional(),
  pack: PackIdSchema.optional(),
  role: FerretRoleSchema,
  /** Whether this ferret works autonomously or is the person's interactive terminal. */
  mode: z.enum(['auto', 'interactive']).optional(),
  harness: HarnessKeySchema,
  runner: RunnerKeySchema,
  runtime: RuntimeNameSchema.optional(),
  login: LoginNameSchema.optional(),
  /**
   * The linked Tail host this ferret lives on, by the host id its KEY proved (Gate's), never a name a host sent. Absent: this
   * machine. A record written before the field existed reads unchanged, as a ferret on this machine.
   */
  machine: TailHostIdSchema.optional(),
  /**
   * The folder it was started in: the one `WorkFolders` lets it work in. Absent exactly when `machine` is set: a ferret
   * on another machine has NO folder here, so nothing on this machine may read one.
   */
  folder: z.string().min(1).max(4_096).optional(),
  /** On a linked machine: the NAME its owner allowed the folder under. Never a path. */
  machineFolder: z.string().min(1).max(64).optional(),
  /** On a linked machine: which launch ledger there was asked to start it. Another ledger cannot say that it ended. */
  machineLedger: z.string().min(1).max(64).optional(),
  state: FerretStateSchema,
  /** The harness's own conversation id, for `resume`. */
  harnessConversation: z.string().min(1).max(256).optional(),
  /** The daemon's fork receipt, bound to its conversation. Never accepted from a start request or a transcript record. */
  spendFrom: z
    .strictObject({ conversation: z.string().min(1).max(256), offset: z.number().int().nonnegative() })
    .optional(),
  /** The runner's handle while it runs (Terminals: the tmux pane id), for `attach` (spine D15). */
  handle: z.string().min(1).max(256).optional(),
  createdAt: InstantSchema,
  stateAt: InstantSchema,
  /** Why it ended; present only while `state` is `stopped` (a start or resume clears it). */
  cause: FerretEndCauseSchema.optional(),
  /**
   * WHO FIRST STARTED this ferret (`person`, `daemon` or `agent`), stamped once when the record is born and carried
   * unchanged by every later launch (resume, restart, move, revive, boot recovery). A ferret first started by an agent
   * is fenced out of the state home on every relaunch, whoever triggers it; a record with NO birth is fenced too.
   */
  birth: FerretBirthSchema.optional(),
  /** Who caused it to exist and whether it descends from a warden (today's `SessionConfig.provenance`). */
  provenance: SessionProvenanceSchema.optional(),
  /** Target-only lineage back to the transfer decision that created this fresh ferret (today's `transferredFrom`). */
  transferredFrom: SessionTransferEdgeSchema.optional(),
  /** The board it works on, resolved once at start (today's `projectId`). */
  projectId: FerretProjectIdSchema.optional(),
  /** Where its harness transcript lives: the agent home a resume needs, and the file (today's `transcript`). */
  transcript: TranscriptProvenanceSchema.optional(),
  /**
   * What each launch that says something left behind (when, the login it ran on, whether it opened a NEW conversation),
   * written by the SAME write that publishes the launch. Values-free; the newest 200 are kept. The spend meter reads it.
   */
  launches: z
    .array(z.strictObject({ at: InstantSchema, login: z.string().min(1).max(256).optional(), fresh: z.boolean() }))
    .max(200)
    .optional(),
  /**
   * STICKY: the launches have named more than one conversation (a new one after another launch, or a first launch that only
   * continued one). Set once and never cleared, so trimming `launches` cannot erase it.
   */
  earlierConversation: z.literal(true).optional(),
  /**
   * How many launches have succeeded (start, resume, restart, move, revive: EVERY one, a same-login resume included), advanced
   * by the same write that publishes each. `launches` keeps only the launches that say something; this counts them all, so a
   * reader that cached something about the ferret can tell that it was launched again.
   */
  launchCount: z.number().int().nonnegative().optional(),
});
export type FerretRecord = z.infer<typeof FerretRecordSchema>;

/**
 * A board task's id (`F21`, `B3`), copied from today's `protocol/src/lib/board-refs.ts` (`BOARD_TASK_ID_PATTERN`).
 * Ferrets is core and cannot import the Board's contract, so the shape is kept here: a start names the EXISTING task
 * the ferret works on, and the summary shows it.
 */
export const FERRET_TASK_ID_PATTERN = /^[BFIC][1-9][0-9]{0,8}$/u;
export const FerretCardIdSchema = z.string().regex(FERRET_TASK_ID_PATTERN);

/**
 * A ferret's task title (today's `start --name <title>`, `new --name <title>`, `rename --title`): free-form, kept
 * verbatim. Bounded as today's `PackNewRequestSchema.name` was (120 characters).
 */
export const FerretTitleSchema = z.string().trim().min(1).max(120);

/**
 * Who chose a ferret's title. `owner`: a person (`--name`, `rename --title`, the header's Rename) — nothing replaces it.
 * `auto`: a reader offered one made from the conversation's first exchange (`adoptTitle`) and a later, better one may
 * replace it.
 */
export const FerretTitleSourceSchema = z.enum(['owner', 'auto']);

/**
 * What a ferret is FOR, said when it is started: the small fixed list Usage groups spend by. Unset is a fact too — a ferret
 * started before the field, or by someone who named none — and is read as "Unlabelled", never guessed from a transcript.
 */
export const FERRET_PURPOSES = ['comms', 'review', 'planning', 'implementation', 'other'] as const;
export const FerretPurposeSchema = z.enum(FERRET_PURPOSES);
export type FerretPurpose = z.infer<typeof FerretPurposeSchema>;

// ─── quota (today's `protocol/src/lib/session.ts` QuotaSchema, unchanged) ──────────────────────────────────────────

const NonNegativeFiniteSchema = z.number().finite().nonnegative();
const AccountAvailabilitySchema = z.enum(['available', 'unavailable']);
const AccountUnavailableReasonSchema = z.enum(['cooldown', 'spend_limit', 'auth', 'provider', 'no_credentials']);

/**
 * The account headroom a ferret's summary shows (today's `SessionView.quota`). Ferrets keeps no source for it: the
 * login and usage owners do, so a core summary leaves it out until a provider fills it.
 */
export const FerretQuotaSchema = z.object({
  usageBased: z.boolean().optional(),
  availability: AccountAvailabilitySchema.optional(),
  unavailable: z.boolean().optional(),
  unavailableReason: AccountUnavailableReasonSchema.optional(),
  retryAt: NonNegativeFiniteSchema.optional(),
  atLimit: z.boolean().optional(),
  authOk: z.boolean().optional(),
  provider: z.string().optional(),
  fiveHourPercent: z.number().finite().min(0).max(100).optional(),
  weeklyPercent: z.number().finite().min(0).max(100).optional(),
  fiveHourResetAt: NonNegativeFiniteSchema.optional(),
  weeklyResetAt: NonNegativeFiniteSchema.optional(),
  resetAt: NonNegativeFiniteSchema.optional(),
  /** The harness's own words for the limit Ferretry read this session as `rate_limited` on (a pane dialog or a
   *  transcript record) — present exactly while that reading holds. */
  limitNotice: z.string().min(1).optional(),
});
export type FerretQuota = z.infer<typeof FerretQuotaSchema>;

/**
 * A wait a ferret declared with `signal waiting` (today's `SessionState.waiting`, field for field): it is parked on an
 * outside condition or on a peer's reply, not stuck, and the daemon holds it to the deadline. `peer` is always a
 * resolved ferret id, never the reference the ferret gave.
 */
export const FerretWaitingSchema = z.strictObject({
  since: InstantSchema,
  until: InstantSchema.optional(),
  condition: z.string().min(1).optional(),
  peer: FerretIdSchema.optional(),
  peerName: z.string().min(1).optional(),
});
export type FerretWaiting = z.infer<typeof FerretWaitingSchema>;

/**
 * Long work a ferret declared with `signal working --for <duration>`: it is NOT parked (it keeps working and keeps its
 * turn), but it said it will be quiet until `until`, so the Warden holds its nudge and frozen reflex back until then.
 * `since` is when it said so; `why` is its own short reason, shown beside the summary.
 */
export const FerretWorkingSchema = z.strictObject({
  since: InstantSchema,
  until: InstantSchema,
  why: z.string().min(1).max(280).optional(),
});
export type FerretWorking = z.infer<typeof FerretWorkingSchema>;

/** A ferret on THIS machine has a folder; one on a linked machine has none, and nothing here may read or guess one. */
export const hasLocalFolder = <T extends { readonly folder?: string | undefined }>(
  ferret: T,
): ferret is T & { readonly folder: string } => ferret.folder !== undefined;

/**
 * What other subsystems and the app read about a ferret: its record without the format stamp and runner handle, and
 * today's view fields Ferrets keeps beside it — the model and task it was started with and its task title (from its
 * `details.json`), the instant the owner pinned it, and its quota (no core source; see {@link FerretQuotaSchema}).
 * Provenance, transfer lineage, project and transcript show as today's session view showed them: the transcript
 * without its launch-time `baseline`.
 */
export const FerretSummarySchema = FerretRecordSchema.omit({ format: true, handle: true }).extend({
  /**
   * Present (`true`) only when no callsign and no title could be made into a name, so `name` is the ferret's own id (cut to
   * the 64 characters a name may hold). A reader that speaks of the ferret to a person says it has no name, never that id or
   * a piece of it; comparing `name` with `id` cannot tell, because a long id is cut.
   */
  unnamed: z.literal(true).optional(),
  /** Permanent read-only source stub, derived from a separate fence; the original record is kept untouched. */
  movedTo: z
    .strictObject({ daemonId: z.string().min(1), ferretId: z.string().min(1), machine: z.string().min(1) })
    .optional(),
  /**
   * Present only while a ferret on another machine cannot be reached: since when, and how many sends wait. Derived when the
   * list or the view is read (`link-mark.ts`), never stored; a ferret on this machine, or on a reachable one, has none.
   */
  link: LinkChipSchema.optional(),
  /** The latest launch's advisory sentence, recorded with its effective options. */
  notice: z.string().min(1).max(4096).optional(),
  /** The ownership label given to start, independent of pack membership. */
  label: z.string().min(1).optional(),
  /** What it was started for (`fy new --purpose`); absent when none was named. */
  purpose: FerretPurposeSchema.optional(),
  transcript: TranscriptViewSchema.optional(),
  model: z.string().min(1).optional(),
  /**
   * The model the harness last REPORTED running (its own transcript), as `GET /v1/ferrets/:ferretId` reads it from the
   * state document: present for an unpinned ferret too, where `model` is absent, and after a switch inside the pane.
   * Never on the list, which does not open the document.
   */
  observedModel: z.string().min(1).optional(),
  /**
   * When the harness last NAMED a model (the same one again included), as the same read serves it: the marker that proves a
   * model report is newer than a choice. Not `observedModelAt`, which also moves for an effort or fast-mode record.
   */
  observedModelEvidenceAt: InstantSchema.optional(),
  /** The startup reasoning choice it was launched with (opaque: the runtime validated it). */
  effort: z.string().min(1).optional(),
  /** Whether it was launched in the harness's fast mode. */
  fast: z.boolean().optional(),
  /** Whether it was started in secure browser mode: a fresh throwaway profile for every page it opens. */
  secureBrowser: z.boolean().optional(),
  /** The task it works on, from the stored start option `task`. */
  task: FerretCardIdSchema.optional(),
  title: FerretTitleSchema.optional(),
  /** Who chose `title`; present exactly when `title` is. */
  titleSource: FerretTitleSourceSchema.optional(),
  /** Present when this ferret was started past the model advice with `--bypass "<reason>"` (read from its own small file, never the record). */
  modelCheck: ModelCheckNoteSchema.optional(),
  pinnedAt: InstantSchema.optional(),
  quota: FerretQuotaSchema.optional(),
  /** Present exactly while the ferret has a declared wait (`signal waiting`); `signal working` clears it. */
  waiting: FerretWaitingSchema.optional(),
  /** Present while the ferret has declared long work (`signal working --for`); the Warden holds its reflex until `until`. */
  working: FerretWorkingSchema.optional(),
  /**
   * When the ferret said `signal done`, present only while it is stopped on that word: a stopped ferret that did not
   * say it (the owner stopped it, a launch failed) has none, and a resumed one is no longer finished.
   */
  finishedAt: InstantSchema.optional(),
  /**
   * The supervision times it was started with (today's `SessionConfig` fields): nudge a ferret that has been quiet
   * this long, kill one that has been stalled this long. Absent means the machine's default; `0` turns the reflex off.
   */
  nudgeAfterSeconds: z.number().int().nonnegative().optional(),
  killAfterSeconds: z.number().int().nonnegative().optional(),
  /**
   * Present only while a RUNNING ferret carries instructions a launch now would word differently (`fy restart
   * --outdated`): the same `{ sections }` today's session view carries (`SessionView.outdated`). Derived when the list
   * or the view is read (kept for a few seconds), never stored; a ferret nothing proves outdated has none.
   */
  outdated: SessionOutdatedSchema.optional(),
});
export type FerretSummary = z.infer<typeof FerretSummarySchema>;
